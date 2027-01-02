import * as THREE from 'three';
import { VISUAL_STREAMING } from '../../config';
import type { AnyWorldLayout } from '../../data/world/WorldLayout';
import type { DevPerformanceStats, WorldWarmupOutcome, WorldWarmupTiming } from '../DevPerformanceStats';
import type { PerformanceRecorder } from '../PerformanceRecorder';
import { assetResources } from './WorldAssetResources';
import type { WorldChunkView } from './WorldBuilder';
import { nextFrame, throwIfBuildCancelled } from './WorldBuildScheduling';

export type WorldChunkWarmupRenderer = Pick<THREE.WebGLRenderer,
  'compileAsync' | 'initTexture' | 'getRenderTarget' | 'getActiveCubeFace' | 'getActiveMipmapLevel' | 'setRenderTarget'
>;

export type WorldChunkWarmupOptions = {
  readonly frameBudgetMs?: number;
  readonly now?: () => number;
  readonly nextFrame?: () => Promise<void>;
};

const targetTypeName = (type: number): string => {
  if (type === THREE.HalfFloatType) return 'HalfFloat';
  if (type === THREE.FloatType) return 'Float';
  if (type === THREE.UnsignedByteType) return 'UnsignedByte';
  return `Type${type}`;
};

const errorName = (error: unknown): string => error instanceof Error ? error.name : 'Error';

export function shouldWarmupWorldChunk(layout: AnyWorldLayout): boolean {
  return layout.kind === 'area' && (layout.areaId === 1 || layout.areaId === 3);
}

export class WorldChunkWarmup {
  private readonly frameBudgetMs: number;
  private readonly now: () => number;
  private readonly yieldFrame: () => Promise<void>;

  constructor(
    private readonly renderer: WorldChunkWarmupRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
    private readonly createTarget: () => THREE.WebGLRenderTarget,
    private readonly devStats?: DevPerformanceStats,
    private readonly performanceRecorder?: PerformanceRecorder,
    options: WorldChunkWarmupOptions = {},
  ) {
    this.frameBudgetMs = Math.max(0, options.frameBudgetMs ?? VISUAL_STREAMING.buildFrameBudgetMs);
    this.now = options.now ?? (() => performance.now());
    this.yieldFrame = options.nextFrame ?? nextFrame;
  }

  async prepare(view: WorldChunkView, signal?: AbortSignal): Promise<void> {
    const { id: chunkId, kind } = view.layout;
    const startedAt = this.now();
    let textures: THREE.Texture[] = [];
    let texturesInitialized = 0;
    let textureWorkMs = 0;
    let worstTextureSliceMs = 0;
    let compileCallMs = 0;
    let compileMs = 0;
    let targetType = 'Unavailable';
    let targetSamples = 0;
    this.performanceRecorder?.recordWarmupStart(chunkId, kind);
    const complete = (outcome: WorldWarmupOutcome, error?: unknown): void => {
      const completedAt = this.now();
      const sample: Omit<WorldWarmupTiming, 'count' | 'completedAt'> = {
        chunkId, kind, outcome, totalMs: Math.max(0, completedAt - startedAt),
        compileCallMs, compileMs, textureCount: textures.length, texturesInitialized,
        textureWorkMs, worstTextureSliceMs, targetType, targetSamples,
        ...(error === undefined ? {} : { errorName: errorName(error) }),
      };
      const recorded = this.devStats?.recordWarmup(sample, completedAt) ?? { ...sample, count: 1, completedAt };
      this.performanceRecorder?.recordWarmupComplete(recorded);
    };
    try {
      throwIfBuildCancelled(signal);
      textures = [...assetResources(view.root).textures];
      await this.yieldFrame();
      throwIfBuildCancelled(signal);

      const target = this.createTarget();
      targetType = targetTypeName(target.texture.type);
      targetSamples = target.samples;
      const previousTarget = this.renderer.getRenderTarget();
      const previousCubeFace = this.renderer.getActiveCubeFace();
      const previousMipmapLevel = this.renderer.getActiveMipmapLevel();
      const compileStartedAt = this.now();
      try {
        let compilation: Promise<THREE.Object3D>;
        try {
          this.renderer.setRenderTarget(target);
          const callStartedAt = this.now();
          compilation = this.renderer.compileAsync(view.root, this.camera, this.scene);
          compileCallMs = Math.max(0, this.now() - callStartedAt);
        } finally {
          this.renderer.setRenderTarget(previousTarget, previousCubeFace, previousMipmapLevel);
          target.dispose();
        }
        await compilation;
      } finally {
        compileMs = Math.max(0, this.now() - compileStartedAt);
      }
      throwIfBuildCancelled(signal);

      if (textures.length) await this.yieldFrame();
      let sliceWorkMs = 0;
      for (let index = 0; index < textures.length; index += 1) {
        throwIfBuildCancelled(signal);
        const textureStartedAt = this.now();
        try {
          this.renderer.initTexture(textures[index]);
          texturesInitialized += 1;
        } finally {
          const elapsedMs = Math.max(0, this.now() - textureStartedAt);
          textureWorkMs += elapsedMs;
          sliceWorkMs += elapsedMs;
          worstTextureSliceMs = Math.max(worstTextureSliceMs, sliceWorkMs);
        }
        if (sliceWorkMs >= this.frameBudgetMs && index + 1 < textures.length) {
          await this.yieldFrame();
          sliceWorkMs = 0;
        }
      }
      throwIfBuildCancelled(signal);
      complete('completed');
    } catch (error) {
      const cancelled = signal?.aborted === true || (error instanceof Error && error.name === 'AbortError');
      complete(cancelled ? 'cancelled' : 'failed', error);
      if (cancelled) throw error;
      console.warn(`${chunkId} visual warm-up failed; mounting without it.`, error);
    }
  }
}
