export type WorldBuildPhase = 'prefetch' | 'terrain' | 'props' | 'scatters' | 'dressing';
export type WorldBuildPlacementPhase = 'props' | 'scatters';
export type WorldBuildPlacementTiming = {
  index: number;
  name: string;
  prop: string;
  durationMs: number;
};
export type WorldBuildBatchTiming = {
  phase: WorldBuildPlacementPhase;
  index: number;
  count: number;
  firstPlacement: string;
  durationMs: number;
  placements: readonly WorldBuildPlacementTiming[];
};
export type WorldBuildTerrainBandTiming = {
  index: number;
  frameIndex: number;
  startRow: number;
  endRow: number;
  rows: number;
  durationMs: number;
};
export type WorldBuildTerrainTiming = {
  bands: readonly WorldBuildTerrainBandTiming[];
  rowWorstFrameMs: number;
  normalsMs: number;
};
export type WorldBuildLavaLakeTiming = {
  placementName: string;
  totalMs: number;
  sitesMs: number;
  clippingMs: number;
  geometryMs: number;
  normalsMs: number;
};
export type WorldBuildTiming = {
  chunkId: string;
  kind: 'area' | 'transition';
  count: number;
  phases: Partial<Record<WorldBuildPhase, number>>;
  totalMs: number;
  worstFrameMs: number;
  worstFramePhase: WorldBuildPhase | null;
  sessionWorstFrameMs: number;
  sessionWorstFramePhase: WorldBuildPhase | null;
  batches: readonly WorldBuildBatchTiming[];
  area4Terrain?: WorldBuildTerrainTiming;
  area4LavaLake?: WorldBuildLavaLakeTiming;
  completedAt: number;
};

export type WorldWarmupOutcome = 'completed' | 'cancelled' | 'failed';
export type WorldWarmupTiming = {
  chunkId: string;
  kind: 'area' | 'transition';
  count: number;
  outcome: WorldWarmupOutcome;
  totalMs: number;
  compileCallMs: number;
  compileMs: number;
  textureCount: number;
  texturesInitialized: number;
  textureWorkMs: number;
  worstTextureSliceMs: number;
  targetType: string;
  targetSamples: number;
  errorName?: string;
  completedAt: number;
};

export type EnemyActivationSource = 'proximity' | 'on-demand';

type EnemyFrameCounters = {
  activations: number;
  proximityActivations: number;
  onDemandActivations: number;
  deactivations: number;
  constructions: number;
  disposals: number;
  constructionMs: number;
  disposalMs: number;
};

const emptyEnemyFrame = (): EnemyFrameCounters => ({
  activations: 0,
  proximityActivations: 0,
  onDemandActivations: 0,
  deactivations: 0,
  constructions: 0,
  disposals: 0,
  constructionMs: 0,
  disposalMs: 0,
});

const average = (frames: readonly EnemyFrameCounters[], key: keyof EnemyFrameCounters): number =>
  frames.length ? frames.reduce((total, frame) => total + frame[key], 0) / frames.length : 0;

export class DevPerformanceStats {
  private readonly builds = new Map<string, WorldBuildTiming>();
  private readonly buildCounts = new Map<string, number>();
  private readonly warmups = new Map<string, WorldWarmupTiming>();
  private readonly warmupCounts = new Map<string, number>();
  private currentEnemyFrame = emptyEnemyFrame();
  private readonly enemyFrames: EnemyFrameCounters[] = [];
  private maximumActivations = 0;
  private maximumDisposals = 0;

  recordBuild(sample: Omit<WorldBuildTiming, 'count' | 'completedAt' | 'sessionWorstFrameMs' | 'sessionWorstFramePhase'>, completedAt: number): WorldBuildTiming {
    const count = (this.buildCounts.get(sample.chunkId) ?? 0) + 1;
    const previous = this.builds.get(sample.chunkId);
    const sampleIsSessionWorst = !previous || sample.worstFrameMs >= previous.sessionWorstFrameMs;
    const sessionWorstFrameMs = Math.max(previous?.sessionWorstFrameMs ?? 0, sample.worstFrameMs);
    const sessionWorstFramePhase = previous && !sampleIsSessionWorst ? previous.sessionWorstFramePhase : sample.worstFramePhase;
    const recorded: WorldBuildTiming = {
      ...sample, count, completedAt, sessionWorstFrameMs, sessionWorstFramePhase,
      phases: { ...sample.phases }, batches: sample.batches.map((batch) => ({ ...batch })),
    };
    this.buildCounts.set(sample.chunkId, count);
    this.builds.delete(sample.chunkId);
    this.builds.set(sample.chunkId, recorded);
    if (this.builds.size > 9) this.builds.delete(this.builds.keys().next().value!);
    return { ...recorded, phases: { ...recorded.phases }, batches: recorded.batches.map((batch) => ({ ...batch })) };
  }

  recordWarmup(sample: Omit<WorldWarmupTiming, 'count' | 'completedAt'>, completedAt: number): WorldWarmupTiming {
    const count = (this.warmupCounts.get(sample.chunkId) ?? 0) + 1;
    const recorded = { ...sample, count, completedAt };
    this.warmupCounts.set(sample.chunkId, count);
    this.warmups.delete(sample.chunkId);
    this.warmups.set(sample.chunkId, recorded);
    if (this.warmups.size > 3) this.warmups.delete(this.warmups.keys().next().value!);
    return { ...recorded };
  }

  beginEnemyFrame(): void {
    this.enemyFrames.push(this.currentEnemyFrame);
    if (this.enemyFrames.length > 120) this.enemyFrames.shift();
    this.currentEnemyFrame = emptyEnemyFrame();
  }

  recordEnemyActivation(source: EnemyActivationSource, constructionMs: number): void {
    this.currentEnemyFrame.activations += 1;
    this.currentEnemyFrame.constructions += 1;
    this.currentEnemyFrame.constructionMs += constructionMs;
    if (source === 'proximity') this.currentEnemyFrame.proximityActivations += 1;
    else this.currentEnemyFrame.onDemandActivations += 1;
    this.maximumActivations = Math.max(this.maximumActivations, this.currentEnemyFrame.activations);
  }

  recordEnemyDeactivation(disposalMs: number): void {
    this.currentEnemyFrame.deactivations += 1;
    this.currentEnemyFrame.disposals += 1;
    this.currentEnemyFrame.disposalMs += disposalMs;
    this.maximumDisposals = Math.max(this.maximumDisposals, this.currentEnemyFrame.deactivations);
  }

  get buildSnapshot(): readonly WorldBuildTiming[] {
    return [...this.builds.values()].map((build) => ({
      ...build, phases: { ...build.phases }, batches: build.batches.map((batch) => ({ ...batch })),
    }));
  }

  get warmupSnapshot(): readonly WorldWarmupTiming[] {
    return [...this.warmups.values()].map((warmup) => ({ ...warmup }));
  }

  get enemySnapshot(): {
    proximityActivations: number;
    onDemandActivations: number;
    deactivations: number;
    constructions: number;
    disposals: number;
    constructionMs: number;
    disposalMs: number;
    maximumActivations: number;
    maximumDisposals: number;
  } {
    const completedFrames = this.enemyFrames.slice(-120);
    const frames = completedFrames.length ? completedFrames : [this.currentEnemyFrame];
    return {
      proximityActivations: average(frames, 'proximityActivations'),
      onDemandActivations: average(frames, 'onDemandActivations'),
      deactivations: average(frames, 'deactivations'),
      constructions: average(frames, 'constructions'),
      disposals: average(frames, 'disposals'),
      constructionMs: average(frames, 'constructionMs'),
      disposalMs: average(frames, 'disposalMs'),
      maximumActivations: this.maximumActivations,
      maximumDisposals: this.maximumDisposals,
    };
  }
}
