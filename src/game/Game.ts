import { SimulationStepper } from './SimulationStepper';
import { Lifetime } from '../ui/Lifetime';
import { HudPresenter } from '../ui/HudPresenter';
import { createHudProjection } from '../systems/HudProjection';
import { SpawnPresentation } from '../rendering/presenters/SpawnPresentation';
import { GatePresentation } from '../rendering/presenters/GatePresentation';
import { BossPresentation } from '../rendering/presenters/BossPresentation';
import { RespawnIndicators } from '../rendering/presenters/RespawnIndicators';
import { CombatPresentation } from '../rendering/presenters/CombatPresentation';
import * as THREE from 'three';
import { AREAS, WORLD_CONNECTIONS, SPAWNS, areaById, VISUAL_STREAMING } from '../config';
import type { SaveData } from '../types';
import { GameSession } from './GameSession';
import { mountGameUi } from '../ui/GameUiController';
import { renderEnemyAffinities, showToast, ui } from '../ui';
import { InputController } from '../controllers/InputController';
import { MinionIdleController } from '../controllers/MinionIdleController';
import { CameraController, DEFAULT_CAMERA_DISTANCE } from '../controllers/CameraController';
import { GameEvents } from './GameEvents';
import { effectivePixelRatio, loadRenderingQuality, saveRenderingQuality, type RenderingQualitySettings } from '../rendering/RenderingQuality';
import { HeroView } from '../rendering/HeroView';
import { EffectManager } from '../rendering/EffectManager';
import { WorldUiManager } from '../rendering/WorldUiManager';
import { EnvironmentOcclusionManager } from '../rendering/EnvironmentOcclusionManager';
import { WorldVisualStreamingManager, type VisualChunkProvider } from '../rendering/environment/WorldVisualStreamingManager';
import { WORLD_LAYOUTS } from '../data/world';
import { WorldAssetLibrary } from '../rendering/environment/WorldAssetLibrary';
import { ProductionWorldAssetResolver } from '../rendering/environment/WorldVisualAssetCatalog';
import { createWorldMaterials, applyWorldMaterialQuality, disposeWorldMaterials } from '../rendering/environment/WorldMaterials';
import { WorldBuilder } from '../rendering/environment/WorldBuilder';
import { createLayoutVisualProvider } from '../rendering/environment/LayoutVisualProvider';
import { shouldWarmupWorldChunk, WorldChunkWarmup } from '../rendering/environment/WorldChunkWarmup';
import { MinionPresentation } from '../rendering/MinionPresentation';
import { PostStack } from '../rendering/PostStack';
import { SkyDome } from '../rendering/SkyDome';
import { AtmosphereTransition } from '../rendering/AtmosphereTransition';
import type { AreaAtmosphere } from '../rendering/Atmosphere';
import { DEV_STATS_ENABLED } from '../devStats';
import { DevPerformanceStats, type WorldBuildPlacementTiming } from '../rendering/DevPerformanceStats';
import { PerformanceRecorder } from '../rendering/PerformanceRecorder';
import packageInfo from '../../package.json';

export class Game {
  private started = false;
  private teardown: (() => void) | null = null;
  dispose(): void { this.teardown?.(); this.teardown = null; this.started = false; }

  start(save: SaveData, writeSave: (state: SaveData) => boolean): void {
    if (this.started) return;
    this.started = true;
    const lifetime = new Lifetime();
    const stepper = new SimulationStepper();
    const events = new GameEvents();
    const input = new InputController(ui.joystick, ui.joystickKnob);
    const minionIdle = new MinionIdleController();

    const scene = new THREE.Scene();
    const fog = new THREE.Fog(0x93b8cf, 42, 82);
    scene.fog = fog;
    const camera = new THREE.PerspectiveCamera(48, innerWidth / innerHeight, 0.1, 180);
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    let rendererContextAvailable = true;
    lifetime.listen(renderer.domElement, 'webglcontextlost', (event) => {
      event.preventDefault();
      rendererContextAvailable = false;
      showToast('Display recovering. Gameplay continues.');
    });
    lifetime.listen(renderer.domElement, 'webglcontextrestored', () => {
      rendererContextAvailable = true;
      resizeViewport();
      showToast('Graphics restored.');
    });
    const effects = new EffectManager(scene);
    const worldUi = new WorldUiManager(camera, renderer.domElement, ui.world);
    let saveFailureShown = false;
    const session = new GameSession(save, events, () => {
      const saved = writeSave(save);
      if (!saved && !saveFailureShown) {
        saveFailureShown = true;
        showToast('Saving is unavailable. Progress will be lost when this page closes.');
      }
      return saved;
    });
    const gameplay = session.runtime;
    const soulCatcher = session.soulCatcher;
    events.on('soulCatcherLayerUnlocked', ({ layer }) => showToast(`Soul Catcher Layer ${layer} unlocked!`));
    let renderingQuality = loadRenderingQuality();
    const devStats = DEV_STATS_ENABLED ? new DevPerformanceStats() : undefined;
    const worldAssetLibrary = new WorldAssetLibrary(new ProductionWorldAssetResolver());
    let currentAreaId = gameplay.currentAreaId;
    const performanceRecorder = DEV_STATS_ENABLED ? new PerformanceRecorder({
      build: { version: packageInfo.version, mode: import.meta.env.MODE },
      device: () => ({
        userAgent: navigator.userAgent,
        viewport: { width: window.visualViewport?.width ?? innerWidth, height: window.visualViewport?.height ?? innerHeight },
        devicePixelRatio,
      }),
      settings: () => renderingQuality,
      areaId: () => currentAreaId,
      cache: () => worldAssetLibrary.snapshot,
      hidden: () => document.hidden,
    }) : undefined;
    renderer.setPixelRatio(effectivePixelRatio(renderingQuality));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    ui.canvasHost.append(renderer.domElement);

    const hemisphere = new THREE.HemisphereLight(0xdaf2ff, 0x51613f, 2.2);
    scene.add(hemisphere);
    const sun = new THREE.DirectionalLight(0xfff0d2, 2.8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 60;
    sun.shadow.camera.left = -16;
    sun.shadow.camera.right = 16;
    sun.shadow.camera.top = 16;
    sun.shadow.camera.bottom = -16;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    sun.shadow.camera.updateProjectionMatrix();
    scene.add(sun, sun.target);
    const skyDome = new SkyDome();
    scene.add(skyDome.mesh);
    const postStack = new PostStack(renderer, scene, camera);
    postStack.setQuality(renderingQuality.renderScale);

    const heroView = new HeroView();
    heroView.syncEquipment(save.inventory);
    const hero = heroView.root;
    hero.position.copy(gameplay.hero.position);
    scene.add(hero);

    const cameraController = new CameraController(camera, hero.position);
    ui.cameraDistance.value = DEFAULT_CAMERA_DISTANCE.toFixed(1);
    ui.cameraDistanceValue.value = ui.cameraDistance.value;
    lifetime.listen(ui.cameraDistance, 'input', () => {
      const distance = ui.cameraDistance.valueAsNumber;
      cameraController.setFollowDistance(distance);
      ui.cameraDistanceValue.value = distance.toFixed(1);
    });
    const environmentOcclusion = new EnvironmentOcclusionManager(camera);

    function applyAtmosphere(atmosphere: AreaAtmosphere): void {
      fog.color.setHex(atmosphere.fogColor);
      fog.near = atmosphere.fogNear;
      fog.far = atmosphere.fogFar;
      skyDome.setStops(atmosphere.skyTop, atmosphere.skyHorizon);
      postStack.setGrade(atmosphere.gradeTint, atmosphere.gradeStrength);
      hemisphere.color.setHex(atmosphere.hemisphereSky);
      hemisphere.groundColor.setHex(atmosphere.hemisphereGround);
      hemisphere.intensity = atmosphere.hemisphereIntensity;
      sun.color.setHex(atmosphere.sunColor);
      sun.intensity = atmosphere.sunIntensity;
    }
    const atmosphereTransition = new AtmosphereTransition(currentAreaId, applyAtmosphere);

    function updateSunFollow(): void {
      sun.position.set(hero.position.x - 12, 22, hero.position.z + 8);
      sun.target.position.set(hero.position.x, 0, hero.position.z);
    }
    updateSunFollow();
    cameraController.snapToHero();

    const entities = SPAWNS.map((spawn) => new SpawnPresentation(spawn, { runtime: gameplay, state: save, souls: soulCatcher, scene, host: ui.world, effects, worldUi, areaIsMounted: (areaId) => visualStreaming.areaIsMounted(areaId), devStats }));

    const gateEntities = WORLD_CONNECTIONS.map((gate) => new GatePresentation(gate, save.unlockedAreas));

    const worldMaterials = createWorldMaterials(worldAssetLibrary).then((materials) => { applyWorldMaterialQuality(materials, renderingQuality.renderScale); return materials; });
    const worldBuilder = worldMaterials.then((materials) => new WorldBuilder(worldAssetLibrary, materials, devStats, performanceRecorder));
    const worldWarmup = new WorldChunkWarmup(renderer, scene, camera, () => postStack.createWarmupTarget(), devStats, performanceRecorder);
    const visualProviders: VisualChunkProvider[] = WORLD_LAYOUTS.map((layout) => {
      const gate = layout.kind === 'transition' ? gateEntities.find((candidate) => candidate.def.id === layout.connectionId) : undefined;
      return createLayoutVisualProvider(layout, worldBuilder, {
        onPrepare: shouldWarmupWorldChunk(layout) ? (view, signal) => worldWarmup.prepare(view, signal) : undefined,
        onCreated: (view) => gate?.attachView(view),
        onDisposed: (view) => gate?.detachView(view),
      });
    });
    const visualStreaming = new WorldVisualStreamingManager(
      scene, AREAS, WORLD_CONNECTIONS, visualProviders, VISUAL_STREAMING,
      (root) => environmentOcclusion.register(root),
      (root) => environmentOcclusion.unregister(root),
      performanceRecorder
    );
    visualStreaming.update(currentAreaId, gameplay.hero.position);
    const minionPresentation = new MinionPresentation(scene, ui.minionPitButton, worldUi, (areaId) => visualStreaming.areaIsMounted(areaId));

    function syncAreaVisibility(): void {
      entities.forEach((entity) => entity.syncAreaVisibility());
      atmosphereTransition.setArea(currentAreaId);
    }

    const respawnIndicators = new RespawnIndicators(entities, ui.world, save, worldUi);
    const bossPresentation = new BossPresentation({ entities, gates: gateEntities, input, camera: cameraController, effects, souls: soulCatcher });
    const hud = new HudPresenter(ui, events, () => createHudProjection(save));
    const combatPresentation = new CombatPresentation({ session, heroView, entities, gates: gateEntities, minions: minionPresentation,
      boss: bossPresentation, camera: cameraController, input, effects, worldUi });
    events.on('areaEntered', ({ areaId }) => completeContinuousAreaEntry(areaId));

    function applyRenderingQuality(next: RenderingQualitySettings): void {
      renderingQuality = next;
      performanceRecorder?.recordQualityChange(next.renderScale, next.frameRateLimit, next.showStats);
      saveRenderingQuality(next);
      postStack.setQuality(next.renderScale);
      void worldMaterials.then((materials) => applyWorldMaterialQuality(materials, renderingQuality.renderScale));
      resizeViewport();
      ui.rendererStats.classList.toggle('visible', DEV_STATS_ENABLED && next.showStats);
      if (DEV_STATS_ENABLED && next.showStats) {
        statsFrames = 0; statsStartedAt = performance.now(); ui.rendererStats.textContent = 'Measuring renderer…';
      }
    }
    const unmountUi = mountGameUi(session, { current: () => renderingQuality, apply: applyRenderingQuality },
      { enabled: () => minionIdle.enabled, setEnabled: (enabled) => minionIdle.setEnabled(enabled) }, updateHud, performanceRecorder);

    function completeContinuousAreaEntry(targetAreaId: number): void {
      const previousAreaId = currentAreaId;
      currentAreaId = targetAreaId;
      performanceRecorder?.recordAreaChange(targetAreaId, previousAreaId);
      renderEnemyAffinities(areaById(targetAreaId));
      syncAreaVisibility();
      showToast(areaById(targetAreaId).name);
    }

    function syncEnemyPresentations(): void {
      const pending: SpawnPresentation[] = [];
      for (const entity of entities) {
        const areaRelevant = visualStreaming.areaIsMounted(entity.def.areaId);
        const limit = entity.presentationActive ? VISUAL_STREAMING.enemyDeactivateDistance : VISUAL_STREAMING.enemyActivateDistance;
        const required = entity.deathPresentationRemaining > 0;
        const active = areaRelevant && (required || entity.distanceToHero() <= limit);
        if (!active) entity.setPresentationActive(false);
        else if (!entity.presentationActive) pending.push(entity);
      }
      if (pending.length > VISUAL_STREAMING.enemyActivationBudgetPerFrame) pending.sort((left, right) => left.distanceToHero() - right.distanceToHero());
      const count = Math.min(pending.length, VISUAL_STREAMING.enemyActivationBudgetPerFrame);
      for (let index = 0; index < count; index++) pending[index].setPresentationActive(true, 'proximity');
    }

    function updateGates(dt: number): void {
      gateEntities.forEach((gate) => gate.update(dt));
    }

    function updateTargetUi(): void {
      for (const entity of entities) {
        if (!entity.presentationActive || !entity.alive) {
          if (entity.targetUi.style.visibility !== 'hidden') entity.targetUi.style.visibility = 'hidden';
          continue;
        }
        worldUi.project(entity.root.position, entity.targetUi, entity.def.tier === 'crystal' ? 2.05 : 3.05);
      }
    }

    function updateHud(): void {
      hud.update(gameplay.hero.hp);
      updateTargetUi();
      respawnIndicators.update(currentAreaId);
    }

    function resizeViewport(): void {
      const viewportHeight = window.visualViewport?.height ?? innerHeight;
      document.documentElement.style.setProperty('--viewport-height', `${viewportHeight}px`);
      const width = ui.canvasHost.clientWidth;
      const height = ui.canvasHost.clientHeight;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height);
      renderer.setPixelRatio(effectivePixelRatio(renderingQuality));
      postStack.setSize(width, height, effectivePixelRatio(renderingQuality));
    }
    lifetime.listen(window, 'resize', resizeViewport);
    lifetime.listen(window.visualViewport, 'resize', resizeViewport);
    resizeViewport();
    let hiddenAt: number | null = document.hidden ? performance.now() : null;
    lifetime.listen(document, 'visibilitychange', () => {
      const now = performance.now();
      performanceRecorder?.recordVisibility(document.hidden, now);
      stepper.reset(); previous = now; lastRenderedAt = now;
      if (document.hidden) { hiddenAt = now; session.flushSave(); }
      else {
        session.resumeWallClock(hiddenAt === null ? 0 : (now - hiddenAt) / 1000);
        hiddenAt = null;
      }
    });
    lifetime.listen(window, 'pagehide', () => session.flushSave());

    syncAreaVisibility();
    syncEnemyPresentations();
    let previous = performance.now();
    let lastRenderedAt = previous;
    let statsStartedAt = performance.now();
    let statsFrames = 0;
    function frame(now: number): void {
      lifetime.frame(frame);
      const elapsedSeconds = Math.max(0, (now - previous) / 1000);
      previous = now;
      if (document.hidden) { performanceRecorder?.recordHiddenAnimationFrame(now); return; }
      performanceRecorder?.beginAnimationFrame(now);
      devStats?.beginEnemyFrame();
      const movement = input.movement;
      const minionsPaused = minionIdle.paused(now, movement);
      const skipped = stepper.advance(elapsedSeconds, (step) => session.update(step, movement, step, minionsPaused));
      if (skipped > 0) session.resumeWallClock(skipped);
      const minimumFrameMs = 1000 / renderingQuality.frameRateLimit;
      if (now - lastRenderedAt < minimumFrameMs - 1) { performanceRecorder?.skipAnimationFrame('frame-limiter'); return; }
      const dt = Math.min((now - lastRenderedAt) / 1000, .25);
      lastRenderedAt = now;
      combatPresentation.update(dt);
      visualStreaming.update(currentAreaId, gameplay.hero.position);
      syncEnemyPresentations();
      updateGates(dt);
      entities.forEach((entity) => { if (entity.presentationActive) entity.syncTransform(); });
      entities.forEach((entity) => entity.updateView(dt));
      cameraController.update(dt, now);
      minionPresentation.update(dt, Object.values(save.minions.unlockedSlots).some(Boolean), save.minions.roster, gameplay.hero.position, (id) => !minionsPaused && session.minionAI.mode(id) === 'moving');
      environmentOcclusion.update(hero.position, dt);
      updateHud();
      worldUi.update(dt);
      effects.update(dt);
      if (rendererContextAvailable) {
        atmosphereTransition.update(dt);
        skyDome.follow(camera.position);
        updateSunFollow();
        postStack.render(dt);
        performanceRecorder?.completeRenderedAnimationFrame(
          renderer.info.render.calls,
          renderer.info.render.triangles,
          renderer.info.programs?.length,
          renderer.info.memory.geometries,
          renderer.info.memory.textures,
        );
      } else performanceRecorder?.skipAnimationFrame('context-unavailable');
      if (devStats && renderingQuality.showStats) {
        statsFrames += 1;
        const elapsed = now - statsStartedAt;
        if (elapsed >= 500) {
          const info = renderer.info.render;
          const visualResidency = visualStreaming.snapshot;
          const assetCache = worldAssetLibrary.snapshot;
          const enemyStats = devStats.enemySnapshot;
          const activeMixers = entities.filter((entity) => entity.presentationActive && entity.alive && entity.enemyView?.animationReady).length + (heroView.animationReady ? 1 : 0);
          const mountedAreas = [...visualResidency.mountedAreaIds].sort().join(', ') || 'none';
          const mountedTransitions = [...visualResidency.mountedTransitionIds].sort().join(', ') || 'none';
          const activeEnemies = entities.filter((entity) => entity.presentationActive).length;
          const pendingEnemyLoads = entities.reduce((total, entity) => total + entity.pendingLoadCount, 0);
          const buildTimings = [...devStats.buildSnapshot].sort((left, right) => right.completedAt - left.completedAt).slice(0, 2).map((build) => {
            const phase = (name: keyof typeof build.phases): string => build.phases[name]?.toFixed(1) ?? '–';
            const slowest = [...build.batches].sort((left, right) => right.durationMs - left.durationMs)[0];
            const slowestPlacement = slowest?.placements.reduce<WorldBuildPlacementTiming | undefined>((latest, placement) => !latest || placement.durationMs > latest.durationMs ? placement : latest, undefined);
            const batch = slowest ? `\n  slow batch ${slowest.phase} #${slowest.index + 1} · ${slowest.count} · ${slowest.durationMs.toFixed(1)} ms · ${slowestPlacement?.name ?? slowest.firstPlacement} ${slowestPlacement?.durationMs.toFixed(1) ?? '–'} ms` : '';
            const terrain = build.area4Terrain ? `\n  A04 rows ${build.area4Terrain.rowWorstFrameMs.toFixed(1)} ms · normals ${build.area4Terrain.normalsMs.toFixed(1)} ms · ${build.area4Terrain.bands.length} bands` : '';
            const lavaLake = build.area4LavaLake ? `\n  A04 lava sync ${build.area4LavaLake.totalMs.toFixed(1)} · sites ${build.area4LavaLake.sitesMs.toFixed(1)} · clip ${build.area4LavaLake.clippingMs.toFixed(1)} · geom ${build.area4LavaLake.geometryMs.toFixed(1)} · normals ${build.area4LavaLake.normalsMs.toFixed(1)} ms` : '';
            return `build ${build.chunkId} #${build.count} · ${build.totalMs.toFixed(1)} ms total\n  latest ${build.worstFrameMs.toFixed(1)} ms (${build.worstFramePhase ?? '–'}) · session ${build.sessionWorstFrameMs.toFixed(1)} ms (${build.sessionWorstFramePhase ?? '–'})\n  pre ${phase('prefetch')} · terrain ${phase('terrain')} · props ${phase('props')}\n  scatter ${phase('scatters')} · dress ${phase('dressing')} ms${terrain}${lavaLake}${batch}`;
          }).join('\n') || 'builds none';
          const warmupTimings = [...devStats.warmupSnapshot].sort((left, right) => right.completedAt - left.completedAt).slice(0, 1).map((warmup) =>
            `warm ${warmup.chunkId} #${warmup.count} ${warmup.outcome} · ${warmup.totalMs.toFixed(1)} ms total\n  compile ${warmup.compileCallMs.toFixed(1)} call / ${warmup.compileMs.toFixed(1)} wall · tex ${warmup.texturesInitialized}/${warmup.textureCount} · work ${warmup.textureWorkMs.toFixed(1)} · slice ${warmup.worstTextureSliceMs.toFixed(1)} ms · ${warmup.targetType}/${warmup.targetSamples}x${warmup.errorName ? ` · ${warmup.errorName}` : ''}`,
          ).join('\n');
          ui.rendererStats.textContent = `${Math.round(statsFrames * 1000 / elapsed)} FPS\n${info.calls} calls · ${info.triangles.toLocaleString()} triangles\narea ${currentAreaId} · hero ${gameplay.hero.position.x.toFixed(1)}, ${gameplay.hero.position.z.toFixed(1)}\nvisuals ${mountedAreas}\ntransitions ${mountedTransitions}\nloading ${visualResidency.pendingIds.join(', ') || 'none'}\nviews ${activeEnemies} · mixers ${activeMixers} · loads ${pendingEnemyLoads}\nenemy/frame +${enemyStats.proximityActivations.toFixed(2)} prox +${enemyStats.onDemandActivations.toFixed(2)} demand -${enemyStats.deactivations.toFixed(2)}\nview/frame ${enemyStats.constructions.toFixed(2)} build · ${enemyStats.disposals.toFixed(2)} dispose\nview CPU/frame +${enemyStats.constructionMs.toFixed(2)} ms · -${enemyStats.disposalMs.toFixed(2)} ms\nmax/frame ${enemyStats.maximumActivations} activations · ${enemyStats.maximumDisposals} disposals\n${renderer.info.memory.geometries} geometries · ${renderer.info.memory.textures} textures · ${renderer.info.programs?.length ?? 0} programs\nworld ${Math.round(assetCache.estimatedBytes / 1048576)} MiB · retained ${Math.round(assetCache.retainedBytes / 1048576)} · unused ${Math.round(assetCache.unusedBytes / 1048576)}\ncache ${assetCache.entries} entries · ${assetCache.users} leases · ${assetCache.evictions} evictions · ${assetCache.reactivations} reactivations\n${buildTimings}${warmupTimings ? `\n${warmupTimings}` : ''}\n${environmentOcclusion.diagnostic}\n${renderer.domElement.width}×${renderer.domElement.height} buffer`;
          statsFrames = 0;
          statsStartedAt = now;
        }
      }
    }

    renderEnemyAffinities(areaById(currentAreaId));
    updateHud();
    session.flushSave();
    if (soulCatcher.available && !save.soulCatcher.unlockAnnouncementSeen) lifetime.timeout(() => { if (soulCatcher.announceUnlock(2)) { showToast('Soul Catcher unlocked!'); lifetime.timeout(() => showToast('Infuse souls of the defeated enemies and unlock powerful upgrades!'), 1600); } }, 500);
    lifetime.frame(frame);

    this.teardown = () => {
      session.flushSave();
      lifetime.dispose(); unmountUi(); hud.dispose(); bossPresentation.dispose(); respawnIndicators.dispose();
      combatPresentation.dispose(); session.dispose(); events.clear(); input.dispose(); minionIdle.dispose();
      performanceRecorder?.dispose();
      visualStreaming.dispose(); entities.forEach((entity) => entity.dispose());
      minionPresentation.dispose(); heroView.dispose(); effects.dispose(); worldUi.dispose();
      void worldMaterials.then((materials) => { disposeWorldMaterials(materials); worldAssetLibrary.dispose(); });
      postStack.dispose(); skyDome.dispose();
      renderer.dispose(); renderer.domElement.remove(); scene.clear();
    };
  }
}
