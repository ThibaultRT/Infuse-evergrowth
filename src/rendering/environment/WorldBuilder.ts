import * as THREE from 'three';
import { WORLD_PROP_CATALOG, worldPropAssetKeys, type WorldPropDefinition } from '../../data/world/WorldPropCatalog';
import { expandWorldScatter, type AnyWorldLayout, type TransitionWorldLayout, type WorldPropPlacement } from '../../data/world/WorldLayout';
import { WorldAssetLibrary } from './WorldAssetLibrary';
import { createWorldRoad, createWorldSurface, createWorldTerrain, worldTerrainHeight } from './WorldGeometry';
import type { WorldMaterialSet } from './WorldMaterials';
import { compileWorldCollision } from '../../domain/world/WorldCollisionCompiler';
import { walkSurfaceHeight } from '../../domain/world/WorldWalkSurface';
import { createWalkSurfaceView } from './WorldWalkSurfaceView';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { BlockoutMaterial, WorldBlockoutPart } from '../../data/world/area4';
import { createArea4GroundBudgeted, createLavaBasin, createArea4LavaLake, createRiftBanks, type Area4LavaLakeTiming } from './Area4TerrainView';
import { disposeClonedSkeletons } from '../RenderingResourceDisposal';
import type { WorldAssetKey } from '../../data/world/WorldAssetKeys';
import { batchWorldDressing } from './WorldDressingInstances';
import { fitHighwoodBankMaterial } from './HighwoodTerrainView';
import type { DevPerformanceStats, WorldBuildBatchTiming, WorldBuildPhase, WorldBuildPlacementPhase, WorldBuildPlacementTiming, WorldBuildTiming } from '../DevPerformanceStats';
import type { PerformanceRecorder } from '../PerformanceRecorder';
import { VISUAL_STREAMING } from '../../config';
import { nextFrame, throwIfBuildCancelled } from './WorldBuildScheduling';

export { nextFrame, throwIfBuildCancelled } from './WorldBuildScheduling';

export type WorldBuildMode = 'runtime' | 'inspection';
export type WorldBuildOptions = {
  readonly signal?: AbortSignal;
  readonly frameBudgetMs?: number;
  readonly batchCap?: number;
  readonly area4TerrainRowBatchCap?: number;
  readonly now?: () => number;
  readonly nextFrame?: () => Promise<void>;
};

type WorldBuildPlacementTimingContext = {
  readonly now: () => number;
  readonly onArea4LavaLake: (placementName: string, timing: Area4LavaLakeTiming) => void;
};

export class WorldChunkView {
  readonly root = new THREE.Group();
  private readonly lockedGateVisuals: THREE.Object3D[] = [];
  private readonly gateLeaves: { object: THREE.Object3D; closed: THREE.Quaternion; openAngle: number }[] = [];
  private disposed = false;

  constructor(readonly layout: AnyWorldLayout, private readonly releaseAssets: () => void = () => {}) {
    this.root.name = layout.id.replace(':', '_');
    this.root.position.set(...layout.origin);
    this.root.userData = { chunkId: layout.id, chunkKind: layout.kind, editable: true, units: 'meters' };
  }

  addLockedGateVisual(object: THREE.Object3D): void {
    this.lockedGateVisuals.push(object);
    this.root.add(object);
  }

  setOpen(open: boolean): void {
    for (const object of this.lockedGateVisuals) object.visible = !open;
    for (const leaf of this.gateLeaves) {
      leaf.object.quaternion.copy(leaf.closed);
      if (open) leaf.object.rotateY(leaf.openAngle);
    }
  }

  addGateLeaf(object: THREE.Object3D, openAngle: number): void {
    this.gateLeaves.push({ object, closed: object.quaternion.clone(), openAngle });
  }

  update(_dt: number): void {}

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    disposeClonedSkeletons(this.root);
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    this.root.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      if (object instanceof THREE.InstancedMesh) object.dispose();
      if (object.userData.worldOwnedGeometry) geometries.add(object.geometry);
      if (object.userData.worldOwnedMaterial) for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
    });
    geometries.forEach((geometry) => geometry.dispose());
    materials.forEach((material) => material.dispose());
    this.root.clear();
    this.releaseAssets();
  }
}

export class WorldBuilder {
  constructor(
    private readonly assets: WorldAssetLibrary,
    private readonly materials: WorldMaterialSet,
    private readonly devStats?: DevPerformanceStats,
    private readonly performanceRecorder?: PerformanceRecorder,
  ) {}

  private assetKeys(layout: AnyWorldLayout): WorldAssetKey[] {
    const placements = [...layout.props, ...layout.scatters.flatMap(expandWorldScatter)];
    return placements.flatMap((placement) => worldPropAssetKeys(placement.prop));
  }

  retain(layout: AnyWorldLayout): () => void { return this.assets.retain(this.assetKeys(layout)); }
  trim(): void { this.assets.trim(); }

  async prefetch(layout: AnyWorldLayout): Promise<void> {
    await this.assets.preload(this.assetKeys(layout));
  }

  async build(layout: AnyWorldLayout, mode: WorldBuildMode = 'runtime', options: WorldBuildOptions = {}): Promise<WorldChunkView> {
    const { signal } = options;
    throwIfBuildCancelled(signal);
    const now = options.now ?? (() => performance.now());
    const yieldFrame = options.nextFrame ?? nextFrame;
    const collectTimings = Boolean(this.devStats || this.performanceRecorder?.recording);
    const view = new WorldChunkView(layout, this.retain(layout));
    const phases: WorldBuildTiming['phases'] = {};
    const batchTimings: WorldBuildBatchTiming[] = [];
    let area4Terrain: WorldBuildTiming['area4Terrain'];
    let area4LavaLake: WorldBuildTiming['area4LavaLake'];
    const totalStartedAt = collectTimings ? now() : 0;
    const frameBudgetMs = Math.max(0, options.frameBudgetMs ?? VISUAL_STREAMING.buildFrameBudgetMs);
    const batchCap = Math.max(1, Math.floor(options.batchCap ?? VISUAL_STREAMING.buildBatchCap));
    const area4TerrainRowBatchCap = Math.max(1, Math.floor(options.area4TerrainRowBatchCap ?? VISUAL_STREAMING.area4TerrainRowBatchCap));
    let activePhase: WorldBuildPhase | 'setup' = 'setup';
    let worstFrameMs = 0;
    let worstFramePhase: WorldBuildPhase | null = null;
    this.performanceRecorder?.recordBuildStart(layout.id, layout.kind);
    const placementTimingContext: WorldBuildPlacementTimingContext | undefined = collectTimings ? {
      now,
      onArea4LavaLake: (placementName, timing) => {
        const sample = { placementName, ...timing };
        area4LavaLake = sample;
        this.performanceRecorder?.recordArea4LavaLake(layout.id, sample);
      },
    } : undefined;
    const recordFrame = (phase: WorldBuildPhase, elapsedMs: number): void => {
      if (elapsedMs <= worstFrameMs) return;
      worstFrameMs = elapsedMs;
      worstFramePhase = phase;
    };
    const measure = async <T>(phase: WorldBuildPhase, action: () => T | Promise<T>, frameWork = false): Promise<T> => {
      activePhase = phase;
      const startedAt = collectTimings ? now() : 0;
      try {
        const result = await action();
        throwIfBuildCancelled(signal);
        return result;
      } finally {
        if (collectTimings) {
          const elapsedMs = now() - startedAt;
          phases[phase] = elapsedMs;
          if (frameWork) recordFrame(phase, elapsedMs);
        }
      }
    };
    try {
      await measure('prefetch', () => this.prefetch(layout));
      throwIfBuildCancelled(signal);
      await yieldFrame();
      throwIfBuildCancelled(signal);

      const terrain = new THREE.Group();
      terrain.name = `${layout.id.replace(':', '_')}_TerrainAndRoads`;
      view.root.add(terrain);
      const budgetedArea4 = layout.kind === 'area' && layout.areaId === 4;
      await measure('terrain', async () => {
        if (budgetedArea4) {
          const result = await createArea4GroundBudgeted(layout, this.materials.area4.ground, {
            signal, frameBudgetMs, rowBatchCap: area4TerrainRowBatchCap, now, nextFrame: yieldFrame,
          });
          terrain.add(result.mesh);
          area4Terrain = { bands: result.bands, rowWorstFrameMs: result.rowWorstFrameMs, normalsMs: result.normalsMs };
          recordFrame('terrain', Math.max(result.rowWorstFrameMs, result.normalsMs));
          this.performanceRecorder?.recordArea4Terrain(layout.id, area4Terrain);
        } else {
          // Rift transitions contain banks and a black closure, with no terrain mesh.
          if (layout.terrain !== 'rift') {
            const regions = layout.terrainRegions ?? [undefined];
            for (const region of regions) {
              const profile = region?.terrain ?? layout.terrain;
              const material = region?.layer === 'underlay'
                ? this.materials.terrainUnderlay[profile] ?? this.materials.terrain[profile]
                : this.materials.terrain[profile];
              terrain.add(createWorldTerrain(layout, material, region));
            }
          }
          for (const road of layout.roads) terrain.add(createWorldRoad(layout, road, this.materials));
        }
        if (layout.riftBanks) terrain.add(createRiftBanks(layout.riftBanks, layout.origin[0], this.materials.area4));
        for (const surface of layout.surfaces ?? []) terrain.add(createWorldSurface(surface, this.materials));
      }, !budgetedArea4);
      throwIfBuildCancelled(signal);
      await yieldFrame();
      throwIfBuildCancelled(signal);

      const landmarks = new THREE.Group();
      landmarks.name = `${layout.id.replace(':', '_')}_Props`;
      view.root.add(landmarks);
      const propsWorstFrame = await measure('props', () => this.buildPlacementsBudgeted(
        layout, layout.props, mode, frameBudgetMs, batchCap, signal, landmarks, 'props', collectTimings ? batchTimings : undefined, now, yieldFrame, placementTimingContext,
      ));
      if (collectTimings) recordFrame('props', propsWorstFrame);
      throwIfBuildCancelled(signal);
      await yieldFrame();
      throwIfBuildCancelled(signal);

      const scatter = new THREE.Group();
      scatter.name = `${layout.id.replace(':', '_')}_Scatter`;
      view.root.add(scatter);
      const scattersWorstFrame = await measure('scatters', () => this.buildPlacementsBudgeted(
        layout, layout.scatters.flatMap(expandWorldScatter), mode, frameBudgetMs, batchCap, signal, scatter,
        'scatters', collectTimings ? batchTimings : undefined, now, yieldFrame, placementTimingContext,
      ));
      if (collectTimings) recordFrame('scatters', scattersWorstFrame);
      throwIfBuildCancelled(signal);
      await yieldFrame();
      throwIfBuildCancelled(signal);

      await measure('dressing', () => {
        if (mode === 'runtime') {
          batchWorldDressing(landmarks);
          batchWorldDressing(scatter);
        }
        if (layout.kind === 'transition') {
          let hingedGate = false;
          for (const placement of layout.props) {
            const definition: WorldPropDefinition = WORLD_PROP_CATALOG[placement.prop];
            const object = view.root.getObjectByName(placement.name);
            for (const leaf of definition.gate?.leaves ?? []) {
              const node = object?.getObjectByName(leaf.node);
              if (node) { view.addGateLeaf(node, leaf.openAngle); hingedGate = true; }
            }
          }
          if (!hingedGate) this.addLockedGateVisual(view, layout);
        }
      }, true);
      throwIfBuildCancelled(signal);
      if (collectTimings) {
        const completedAt = now();
        const sample = {
          chunkId: layout.id, kind: layout.kind, phases, totalMs: completedAt - totalStartedAt, worstFrameMs, worstFramePhase, batches: batchTimings,
          ...(area4Terrain ? { area4Terrain } : {}),
          ...(area4LavaLake ? { area4LavaLake } : {}),
        };
        const recorded = this.devStats?.recordBuild(sample, completedAt) ?? {
          ...sample, count: 1, completedAt, sessionWorstFrameMs: sample.worstFrameMs, sessionWorstFramePhase: sample.worstFramePhase,
        };
        this.performanceRecorder?.recordBuildComplete(recorded);
      }
      return view;
    } catch (error) {
      const cancelled = signal?.aborted === true || (error instanceof Error && error.name === 'AbortError');
      try { view.dispose(); }
      catch (disposalError) {
        if (cancelled) this.performanceRecorder?.recordBuildCancellation(layout.id, activePhase, error, 'failed');
        else this.performanceRecorder?.recordBuildFailure(layout.id, activePhase, error, 'failed');
        throw disposalError;
      }
      if (cancelled) this.performanceRecorder?.recordBuildCancellation(layout.id, activePhase, error, 'disposed');
      else this.performanceRecorder?.recordBuildFailure(layout.id, activePhase, error, 'disposed');
      throw error;
    }
  }

  private async buildPlacementsBudgeted(
    layout: AnyWorldLayout,
    placements: readonly WorldPropPlacement[],
    mode: WorldBuildMode,
    frameBudgetMs: number,
    batchCap: number,
    signal: AbortSignal | undefined,
    sink: THREE.Group,
    phase: WorldBuildPlacementPhase,
    batchTimings: WorldBuildBatchTiming[] | undefined,
    now: () => number = () => performance.now(),
    yieldFrame: () => Promise<void> = nextFrame,
    timingContext?: WorldBuildPlacementTimingContext,
  ): Promise<number> {
    const pending = [...placements];
    let worstFrameMs = 0;
    let batchIndex = 0;
    while (pending.length) {
      throwIfBuildCancelled(signal);
      const frameStart = now();
      while (pending.length) {
        const batch = pending.splice(0, batchCap);
        const batchStartedAt = batchTimings ? now() : 0;
        const placementTimings: WorldBuildPlacementTiming[] | undefined = batchTimings ? [] : undefined;
        const results = await Promise.allSettled(batch.map(async (placement, index) => {
          const startedAt = placementTimings ? now() : 0;
          try { return await this.createPlacement(layout, placement, mode, false, timingContext); }
          finally {
            if (placementTimings) placementTimings.push({
              index, name: placement.name, prop: placement.prop, durationMs: now() - startedAt,
            });
          }
        }));
        for (const result of results) if (result.status === 'fulfilled') sink.add(result.value);
        if (batchTimings) batchTimings.push({
          phase, index: batchIndex, count: batch.length, firstPlacement: batch[0]?.name ?? '–',
          durationMs: now() - batchStartedAt, placements: placementTimings ?? [],
        });
        batchIndex += 1;
        throwIfBuildCancelled(signal);
        const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
        if (failed) throw failed.reason;
        if (now() - frameStart >= frameBudgetMs) break;
      }
      worstFrameMs = Math.max(worstFrameMs, now() - frameStart);
      if (pending.length) {
        await yieldFrame();
        throwIfBuildCancelled(signal);
      }
    }
    return worstFrameMs;
  }

  private async createPlacement(layout: AnyWorldLayout, placement: WorldPropPlacement, mode: WorldBuildMode, local = false, timingContext?: WorldBuildPlacementTimingContext): Promise<THREE.Object3D> {
    const definition: WorldPropDefinition = WORLD_PROP_CATALOG[placement.prop];
    let model = definition.procedural
      ? (definition.procedural === 'lava-basin' ? createLavaBasin(this.materials.area4) : createArea4LavaLake(this.materials.area4, timingContext ? {
        now: timingContext.now,
        onTiming: (timing) => timingContext.onArea4LavaLake(placement.name, timing),
      } : {}))
      : definition.blockout ? this.createBlockout(definition.blockout) : await this.assets.instantiate(definition.asset, placement.name);
    const failed = Boolean(model.userData.worldAssetFallback);
    if (!failed && definition.asset === 'terrain.highwood') fitHighwoodBankMaterial(model, this.materials.terrain.forest);
    if (failed && definition.fallbackBlockout) {
      if (model instanceof THREE.Mesh) {
        model.geometry.dispose();
        for (const material of Array.isArray(model.material) ? model.material : [model.material]) material.dispose();
      }
      model = this.createBlockout(definition.fallbackBlockout);
      model.userData.worldAssetFallback = definition.asset;
    }
    const object = definition.walkSurface ? new THREE.Group() : model;
    object.name = placement.name;
    if (definition.walkSurface) {
      model.name = `${placement.name}_Model`;
      if (!failed) model.position.y += definition.visualElevationOffset ?? 0;
      if (!failed || definition.fallbackBlockout) object.add(model);
      else if (model instanceof THREE.Mesh) {
        model.geometry.dispose();
        for (const material of Array.isArray(model.material) ? model.material : [model.material]) material.dispose();
      }
      const fallbackParts = definition.blockout ?? definition.fallbackBlockout;
      const deckMaterial = fallbackParts ? this.materials.blockout[fallbackParts[0].material] : this.materials.timber;
      object.add(createWalkSurfaceView(definition.walkSurface, deckMaterial, failed || Boolean(definition.blockout)));
    }
    const [x, requestedY, z] = placement.position;
    if (definition.visualChildren?.length) object.add(...await Promise.all(definition.visualChildren.map((child) => this.createPlacement(layout, { ...child, name: `${placement.name}/${child.name}` }, mode, true, timingContext))));
    object.position.set(x, local || definition.walkSurface || definition.absoluteElevation ? requestedY : Math.max(requestedY, worldTerrainHeight(layout, x, z) + 0.025), z);
    object.rotation.y = placement.rotation ?? 0;
    object.scale.multiplyScalar(placement.scale ?? 1);
    object.userData = {
      ...object.userData,
      chunkId: layout.id,
      propKey: placement.prop,
      assetKey: definition.asset,
      editableProp: !local,
      cameraOccluder: definition.cameraOccluder === true,
      inspectionMode: mode === 'inspection',
    };
    return object;
  }

  private createBlockout(parts: readonly WorldBlockoutPart[]): THREE.Group {
    const root = new THREE.Group();
    const batches = new Map<BlockoutMaterial, THREE.BufferGeometry[]>();
    for (const part of parts) {
      const geometry = part.kind === 'cylinder'
        ? new THREE.CylinderGeometry(part.size[0] / 2, part.size[0] / 2, part.size[1], 8)
        : new THREE.BoxGeometry(...part.size);
      geometry.rotateY(part.rotation ?? 0);
      geometry.translate(...part.position);
      const batch = batches.get(part.material) ?? [];
      batch.push(geometry);
      batches.set(part.material, batch);
    }
    for (const [material, geometries] of batches) {
      const merged = mergeGeometries(geometries);
      for (const geometry of geometries) geometry.dispose();
      const mesh = new THREE.Mesh(merged, this.materials.blockout[material]);
      mesh.castShadow = material !== 'lava';
      mesh.receiveShadow = true;
      mesh.userData.worldOwnedGeometry = true;
      root.add(mesh);
    }
    return root;
  }

  private addLockedGateVisual(view: WorldChunkView, layout: TransitionWorldLayout): void {
    const volume = compileWorldCollision([layout]).all.find((candidate) => candidate.activation?.connectionId === layout.connectionId);
    if (!volume || volume.kind !== 'rectangle') return;
    const barrier = new THREE.Group();
    barrier.name = `${layout.connectionId}_LockedBarrierVisual`;
    const railGeometry = new THREE.BoxGeometry(volume.width, 0.22, Math.max(0.18, volume.depth));
    for (const y of [0.8, 1.55]) {
      const rail = new THREE.Mesh(railGeometry, this.materials.lockedGate);
      rail.position.y = y;
      rail.castShadow = true;
      rail.userData.worldOwnedGeometry = true;
      barrier.add(rail);
    }
    const placement = layout.props.find((candidate) => candidate.name === volume.sourcePlacementName);
    const definition: WorldPropDefinition | undefined = placement ? WORLD_PROP_CATALOG[placement.prop] : undefined;
    const floor = definition?.gate?.floorHeight ?? (definition?.walkSurface && definition.gate ? walkSurfaceHeight(definition.walkSurface, ...definition.gate.barrier.center) ?? 0 : 0);
    barrier.position.set(volume.x - layout.origin[0], floor * (placement?.scale ?? 1) + (placement?.position[1] ?? 0), volume.z - layout.origin[2]);
    barrier.rotation.y = volume.rotation ?? 0;
    view.addLockedGateVisual(barrier);
  }
}
