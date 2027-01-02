import type { RenderingQualitySettings } from './RenderingQuality';
import type { WorldBuildLavaLakeTiming, WorldBuildPhase, WorldBuildTiming, WorldBuildTerrainTiming, WorldWarmupTiming } from './DevPerformanceStats';

export const PERFORMANCE_RECORDER_LIMITS = {
  frames: 18_000,
  events: 2_048,
  cache: 512,
} as const;

const CACHE_INTERVAL_MS = 1_000;

export type PerformanceFrameSkipReason = 'frame-limiter' | 'context-unavailable' | 'interrupted';
export type PerformanceFrameSample = {
  t: number;
  rafDt: number | null;
  rendered: boolean;
  renderDt: number | null;
  areaId: number;
  qualitySegmentIndex?: number;
  skipReason?: PerformanceFrameSkipReason;
  calls?: number;
  triangles?: number;
  programs?: number;
  geometries?: number;
  textures?: number;
};

export type PerformanceLogEvent = {
  t: number;
  type: string;
  areaId: number;
  data?: Record<string, unknown>;
};

export type PerformanceCacheSnapshot = {
  estimatedBytes: number;
  retainedBytes: number;
  unusedBytes: number;
  budgetBytes: number;
  entries: number;
  users: number;
  evictions: number;
  reactivations: number;
};

export type PerformanceCacheSample = PerformanceCacheSnapshot & {
  t: number;
  reason: string;
  areaId: number;
};

export type PerformanceDeviceMetadata = {
  userAgent: string;
  viewport: { width: number; height: number };
  devicePixelRatio: number;
};

export type PerformanceSummary = {
  visibleDurationMs: number;
  hiddenDurationMs: number;
  animationFrames: number;
  renderedFrames: number;
  skippedFrames: number;
  averageFps: number;
  averageAnimationFps: number;
  p95RenderedFrameMs: number;
  maxRenderedFrameMs: number;
  p95AnimationFrameMs: number;
  maxAnimationFrameMs: number;
  p95Method: 'nearest-rank';
};

export type PerformanceQualitySegmentExport = {
  index: number;
  startT: number;
  endT: number;
  settings: RenderingQualitySettings;
  areaIds: number[];
  summary: PerformanceSummary;
};

type MutableQualitySegment = {
  index: number;
  startT: number;
  endT: number | null;
  settings: RenderingQualitySettings;
  areaIds: Set<number>;
  visibleDurationMs: number;
  hiddenDurationMs: number;
};

export type PerformanceRecorderStatus = {
  recording: boolean;
  hidden: boolean;
  hasSamples: boolean;
  hasUnsavedRecording: boolean;
  stopReason: 'user' | 'buffer-limit' | null;
  visibleDurationMs: number;
  hiddenDurationMs: number;
  frameCount: number;
};

export type PerformanceLogExport = {
  schemaVersion: 2;
  build: { version: string; mode: string };
  startedAt: string;
  endedAt: string;
  device: PerformanceDeviceMetadata;
  settings: RenderingQualitySettings;
  summary: PerformanceSummary;
  qualitySegments: PerformanceQualitySegmentExport[];
  frames: PerformanceFrameSample[];
  events: PerformanceLogEvent[];
  cache: PerformanceCacheSample[];
  buffers: {
    frameCapacity: number;
    eventCapacity: number;
    cacheCapacity: number;
    droppedEvents: number;
    droppedCacheSamples: number;
  };
};

export type PerformanceRecorderContext = {
  now?: () => number;
  wallNow?: () => number;
  build?: { version: string; mode: string };
  device?: () => PerformanceDeviceMetadata;
  settings?: () => RenderingQualitySettings;
  areaId?: () => number;
  cache?: () => PerformanceCacheSnapshot;
  hidden?: () => boolean;
  frameCapacity?: number;
  eventCapacity?: number;
  cacheCapacity?: number;
};

const defaultDevice = (): PerformanceDeviceMetadata => ({
  userAgent: typeof navigator === 'undefined' ? 'unknown' : navigator.userAgent,
  viewport: {
    width: typeof innerWidth === 'number' ? innerWidth : 0,
    height: typeof innerHeight === 'number' ? innerHeight : 0,
  },
  devicePixelRatio: typeof devicePixelRatio === 'number' ? devicePixelRatio : 1,
});

const emptyCache = (): PerformanceCacheSnapshot => ({
  estimatedBytes: 0,
  retainedBytes: 0,
  unusedBytes: 0,
  budgetBytes: 0,
  entries: 0,
  users: 0,
  evictions: 0,
  reactivations: 0,
});

const capacity = (value: number | undefined, fallback: number): number => Math.max(1, Math.floor(value ?? fallback));
const rounded = (value: number): number => Math.round(value * 1_000) / 1_000;
const errorName = (error: unknown): string => error instanceof Error ? error.name : 'Error';

export function nearestRankPercentile(values: readonly number[], percentile: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const bounded = Math.min(1, Math.max(0, percentile));
  const rank = Math.max(1, Math.ceil(bounded * sorted.length));
  return sorted[rank - 1];
}

export function summarizePerformanceFrames(
  frames: readonly PerformanceFrameSample[],
  visibleDurationMs: number,
  hiddenDurationMs: number,
): PerformanceSummary {
  const rendered = frames.filter((frame) => frame.rendered);
  const renderedIntervals = rendered.flatMap((frame) => frame.renderDt !== null && frame.renderDt > 0 ? [frame.renderDt] : []);
  const animationIntervals = frames.flatMap((frame) => frame.rafDt !== null && frame.rafDt > 0 ? [frame.rafDt] : []);
  const visibleSeconds = Math.max(0, visibleDurationMs) / 1_000;
  return {
    visibleDurationMs: rounded(Math.max(0, visibleDurationMs)),
    hiddenDurationMs: rounded(Math.max(0, hiddenDurationMs)),
    animationFrames: frames.length,
    renderedFrames: rendered.length,
    skippedFrames: frames.length - rendered.length,
    averageFps: rounded(visibleSeconds > 0 ? rendered.length / visibleSeconds : 0),
    averageAnimationFps: rounded(visibleSeconds > 0 ? frames.length / visibleSeconds : 0),
    p95RenderedFrameMs: rounded(nearestRankPercentile(renderedIntervals, 0.95)),
    maxRenderedFrameMs: rounded(renderedIntervals.length ? Math.max(...renderedIntervals) : 0),
    p95AnimationFrameMs: rounded(nearestRankPercentile(animationIntervals, 0.95)),
    maxAnimationFrameMs: rounded(animationIntervals.length ? Math.max(...animationIntervals) : 0),
    p95Method: 'nearest-rank',
  };
}

export class PerformanceRecorder {
  private readonly now: () => number;
  private readonly wallNow: () => number;
  private readonly build: { version: string; mode: string };
  private readonly readDevice: () => PerformanceDeviceMetadata;
  private readonly readSettings: () => RenderingQualitySettings;
  private readonly readAreaId: () => number;
  private readonly readCache: () => PerformanceCacheSnapshot;
  private readonly readHidden: () => boolean;
  private readonly frameCapacity: number;
  private readonly eventCapacity: number;
  private readonly cacheCapacity: number;
  private readonly frameBuffer: PerformanceFrameSample[] = [];
  private readonly eventBuffer: PerformanceLogEvent[] = [];
  private readonly cacheBuffer: PerformanceCacheSample[] = [];
  private readonly qualitySegments: MutableQualitySegment[] = [];
  private currentQualitySegment: MutableQualitySegment | null = null;
  private active = false;
  private disposed = false;
  private hidden = false;
  private exported = false;
  private startedMonotonic = 0;
  private startedAt: string | null = null;
  private endedAt: string | null = null;
  private buildMetadata = { version: 'unknown', mode: 'unknown' };
  private deviceMetadata = defaultDevice();
  private settingsMetadata: RenderingQualitySettings = { renderScale: 1, frameRateLimit: 60, showStats: false };
  private stopReason: 'user' | 'buffer-limit' | null = null;
  private visibleDurationMs = 0;
  private hiddenDurationMs = 0;
  private visibleSegmentStartedAt: number | null = null;
  private hiddenSegmentStartedAt: number | null = null;
  private previousAnimationFrameAt: number | null = null;
  private previousRenderedAt: number | null = null;
  private pendingFrame: PerformanceFrameSample | null = null;
  private lastCacheAt = 0;
  private droppedEvents = 0;
  private droppedCacheSamples = 0;
  private stoppedSummary: PerformanceSummary | null = null;

  constructor(context: PerformanceRecorderContext = {}) {
    this.now = context.now ?? (() => performance.now());
    this.wallNow = context.wallNow ?? (() => Date.now());
    this.build = context.build ?? { version: 'unknown', mode: 'unknown' };
    this.readDevice = context.device ?? defaultDevice;
    this.readSettings = context.settings ?? (() => ({ renderScale: 1, frameRateLimit: 60, showStats: false }));
    this.readAreaId = context.areaId ?? (() => 0);
    this.readCache = context.cache ?? emptyCache;
    this.readHidden = context.hidden ?? (() => typeof document !== 'undefined' && document.hidden);
    this.frameCapacity = capacity(context.frameCapacity, PERFORMANCE_RECORDER_LIMITS.frames);
    this.eventCapacity = capacity(context.eventCapacity, PERFORMANCE_RECORDER_LIMITS.events);
    this.cacheCapacity = capacity(context.cacheCapacity, PERFORMANCE_RECORDER_LIMITS.cache);
  }

  get recording(): boolean { return this.active; }
  get buildVersion(): string { return this.build.version; }
  get hasSamples(): boolean { return this.frameBuffer.length + this.eventBuffer.length + this.cacheBuffer.length > 0; }
  get hasUnsavedRecording(): boolean { return !this.active && this.hasSamples && !this.exported; }

  get status(): PerformanceRecorderStatus {
    const now = this.now();
    return {
      recording: this.active,
      hidden: this.hidden,
      hasSamples: this.hasSamples,
      hasUnsavedRecording: this.hasUnsavedRecording,
      stopReason: this.stopReason,
      visibleDurationMs: this.elapsedVisible(now),
      hiddenDurationMs: this.elapsedHidden(now),
      frameCount: this.frameBuffer.length,
    };
  }

  start(discardPrevious = false): boolean {
    if (this.active || this.disposed) return false;
    if (this.hasSamples && !this.exported && !discardPrevious) return false;
    this.frameBuffer.length = 0;
    this.eventBuffer.length = 0;
    this.cacheBuffer.length = 0;
    this.qualitySegments.length = 0;
    this.currentQualitySegment = null;
    this.pendingFrame = null;
    this.stoppedSummary = null;
    this.stopReason = null;
    this.exported = false;
    this.droppedEvents = 0;
    this.droppedCacheSamples = 0;
    this.visibleDurationMs = 0;
    this.hiddenDurationMs = 0;
    this.previousAnimationFrameAt = null;
    this.previousRenderedAt = null;
    this.startedMonotonic = this.now();
    this.startedAt = new Date(this.wallNow()).toISOString();
    this.endedAt = null;
    this.buildMetadata = { ...this.build };
    const device = this.readDevice();
    this.deviceMetadata = { ...device, viewport: { ...device.viewport } };
    this.settingsMetadata = { ...this.readSettings() };
    this.hidden = this.readHidden();
    this.visibleSegmentStartedAt = this.hidden ? null : this.startedMonotonic;
    this.hiddenSegmentStartedAt = this.hidden ? this.startedMonotonic : null;
    this.beginQualitySegment(this.settingsMetadata, this.startedMonotonic);
    this.lastCacheAt = this.startedMonotonic;
    this.active = true;
    this.appendEvent('recording-start', { hidden: this.hidden }, this.startedMonotonic);
    return true;
  }

  stop(): void { this.finish('user', this.now()); }

  dispose(): void {
    this.active = false;
    this.disposed = true;
    this.pendingFrame = null;
    this.frameBuffer.length = 0;
    this.eventBuffer.length = 0;
    this.cacheBuffer.length = 0;
    this.qualitySegments.length = 0;
    this.currentQualitySegment = null;
    this.stoppedSummary = null;
  }

  markExported(): void {
    if (!this.active && this.hasSamples) this.exported = true;
  }

  beginAnimationFrame(now: number): void {
    if (!this.active || this.hidden) return;
    if (this.pendingFrame) this.skipAnimationFrame('interrupted');
    if (!this.active || this.hidden) return;
    const rafDt = this.previousAnimationFrameAt === null ? null : Math.max(0, now - this.previousAnimationFrameAt);
    this.previousAnimationFrameAt = now;
    const areaId = this.readAreaId();
    this.currentQualitySegment?.areaIds.add(areaId);
    this.pendingFrame = {
      t: Math.max(0, now - this.startedMonotonic),
      rafDt,
      rendered: false,
      renderDt: null,
      areaId,
      qualitySegmentIndex: this.currentQualitySegment?.index ?? 0,
    };
    if (now - this.lastCacheAt >= CACHE_INTERVAL_MS) this.captureCache('periodic', now);
  }

  skipAnimationFrame(reason: PerformanceFrameSkipReason): void {
    if (!this.active || !this.pendingFrame) return;
    const sample = this.pendingFrame;
    this.pendingFrame = null;
    sample.rendered = false;
    sample.renderDt = null;
    const areaId = this.readAreaId();
    this.currentQualitySegment?.areaIds.add(areaId);
    sample.areaId = areaId;
    sample.skipReason = reason;
    this.pushFrame(sample);
  }

  completeRenderedAnimationFrame(calls?: number, triangles?: number, programs?: number, geometries?: number, textures?: number): void {
    if (!this.active || !this.pendingFrame) return;
    const sample = this.pendingFrame;
    this.pendingFrame = null;
    const now = this.startedMonotonic + sample.t;
    sample.rendered = true;
    const areaId = this.readAreaId();
    this.currentQualitySegment?.areaIds.add(areaId);
    sample.areaId = areaId;
    sample.renderDt = this.previousRenderedAt === null ? null : Math.max(0, now - this.previousRenderedAt);
    this.previousRenderedAt = now;
    if (calls !== undefined) sample.calls = calls;
    if (triangles !== undefined) sample.triangles = triangles;
    if (programs !== undefined) sample.programs = programs;
    if (geometries !== undefined) sample.geometries = geometries;
    if (textures !== undefined) sample.textures = textures;
    this.pushFrame(sample);
  }

  recordHiddenAnimationFrame(now: number): void {
    if (!this.active || this.hidden) return;
    this.recordVisibility(true, now);
  }

  recordVisibility(hidden: boolean, now = this.now()): void {
    if (!this.active || this.hidden === hidden) return;
    this.closeSegments(now);
    this.hidden = hidden;
    this.visibleSegmentStartedAt = hidden ? null : now;
    this.hiddenSegmentStartedAt = hidden ? now : null;
    this.previousAnimationFrameAt = null;
    this.previousRenderedAt = null;
    this.pendingFrame = null;
    this.appendEvent('visibilitychange', { hidden }, now);
  }

  recordQualityChange(renderScale: RenderingQualitySettings['renderScale'], frameRateLimit: RenderingQualitySettings['frameRateLimit'], showStats: boolean): void {
    if (!this.active) return;
    const now = this.now();
    const settings = { renderScale, frameRateLimit, showStats };
    this.closeSegments(now);
    this.endQualitySegment(now);
    this.beginQualitySegment(settings, now);
    this.visibleSegmentStartedAt = this.hidden ? null : now;
    this.hiddenSegmentStartedAt = this.hidden ? now : null;
    this.appendEvent('quality-change', { settings }, now);
  }

  recordAreaChange(areaId: number, previousAreaId?: number): void {
    if (!this.active) return;
    this.currentQualitySegment?.areaIds.add(areaId);
    this.appendEvent('area-change', { areaId, ...(previousAreaId === undefined ? {} : { previousAreaId }) });
  }

  recordPrefetchStart(chunkId: string, kind: 'area' | 'transition'): void {
    if (!this.active) return;
    this.appendEvent('prefetch-start', { chunkId, kind });
  }

  recordPrefetchComplete(chunkId: string, kind: 'area' | 'transition', outcome: 'completed' | 'failed', error?: unknown): void {
    if (!this.active) return;
    this.appendEvent('prefetch-complete', {
      chunkId, kind, outcome,
      ...(error === undefined ? {} : { errorName: errorName(error) }),
    });
  }

  recordBuildStart(chunkId: string, kind: 'area' | 'transition'): void {
    if (!this.active) return;
    this.appendEvent('build-start', { chunkId, kind });
  }

  recordBuildComplete(build: WorldBuildTiming): void {
    if (!this.active) return;
    this.appendEvent('build-complete', { build });
  }

  recordWarmupStart(chunkId: string, kind: 'area' | 'transition'): void {
    if (!this.active) return;
    this.appendEvent('warmup-start', { chunkId, kind });
  }

  recordWarmupComplete(warmup: WorldWarmupTiming): void {
    if (!this.active) return;
    this.appendEvent('warmup-complete', { warmup });
  }

  recordArea4Terrain(chunkId: string, timing: WorldBuildTerrainTiming): void {
    if (!this.active) return;
    this.appendEvent('area4-terrain', { chunkId, ...timing });
  }

  recordArea4LavaLake(chunkId: string, timing: WorldBuildLavaLakeTiming): void {
    if (!this.active) return;
    this.appendEvent('area4-lava-lake', { chunkId, ...timing });
  }

  recordBuildCancellation(chunkId: string, phase: WorldBuildPhase | 'setup', error: unknown, disposalOutcome: 'disposed' | 'failed'): void {
    if (!this.active) return;
    this.appendEvent('build-cancelled', { chunkId, phase, errorName: errorName(error), disposalOutcome });
  }

  recordBuildFailure(chunkId: string, phase: WorldBuildPhase | 'setup', error: unknown, disposalOutcome: 'disposed' | 'failed'): void {
    if (!this.active) return;
    this.appendEvent('build-failed', { chunkId, phase, errorName: errorName(error), disposalOutcome });
  }

  recordAtomicMount(
    chunkId: string,
    kind: 'area' | 'transition',
    outcome: 'started' | 'mounted' | 'cancelled' | 'discarded' | 'failed',
    disposalOutcome?: 'disposed' | 'failed',
    error?: unknown,
  ): void {
    if (!this.active) return;
    this.appendEvent('atomic-mount', {
      chunkId, kind, outcome,
      ...(disposalOutcome ? { disposalOutcome } : {}),
      ...(error === undefined ? {} : { errorName: errorName(error) }),
    });
  }

  recordAtomicUnmount(
    chunkId: string,
    kind: 'area' | 'transition',
    outcome: 'unmounted' | 'failed',
    disposalOutcome?: 'disposed' | 'failed',
    error?: unknown,
  ): void {
    if (!this.active) return;
    this.appendEvent('atomic-unmount', {
      chunkId, kind, outcome,
      ...(disposalOutcome ? { disposalOutcome } : {}),
      ...(error === undefined ? {} : { errorName: errorName(error) }),
    });
  }

  createExport(): PerformanceLogExport {
    if (this.active) throw new Error('Stop the performance recording before exporting it.');
    if (!this.hasSamples || !this.startedAt || !this.endedAt) throw new Error('No performance recording is available to export.');
    return {
      schemaVersion: 2,
      build: { ...this.buildMetadata },
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      device: { ...this.deviceMetadata, viewport: { ...this.deviceMetadata.viewport } },
      settings: { ...this.settingsMetadata },
      summary: { ...(this.stoppedSummary ?? summarizePerformanceFrames(this.frameBuffer, this.visibleDurationMs, this.hiddenDurationMs)) },
      qualitySegments: this.createQualitySegmentExports(),
      frames: this.frameBuffer.map((frame) => ({ ...frame })),
      events: this.eventBuffer.map((event) => ({ ...event, ...(event.data ? { data: structuredClone(event.data) } : {}) })),
      cache: this.cacheBuffer.map((sample) => ({ ...sample })),
      buffers: {
        frameCapacity: this.frameCapacity,
        eventCapacity: this.eventCapacity,
        cacheCapacity: this.cacheCapacity,
        droppedEvents: this.droppedEvents,
        droppedCacheSamples: this.droppedCacheSamples,
      },
    };
  }

  serialize(): string { return JSON.stringify(this.createExport(), null, 2); }

  private beginQualitySegment(settings: RenderingQualitySettings, now: number): void {
    const segment: MutableQualitySegment = {
      index: this.qualitySegments.length,
      startT: now,
      endT: null,
      settings: { ...settings },
      areaIds: new Set([this.readAreaId()]),
      visibleDurationMs: 0,
      hiddenDurationMs: 0,
    };
    this.qualitySegments.push(segment);
    this.currentQualitySegment = segment;
  }

  private endQualitySegment(now: number): void {
    if (!this.currentQualitySegment) return;
    this.currentQualitySegment.endT = now;
    this.currentQualitySegment = null;
  }

  private createQualitySegmentExports(): PerformanceQualitySegmentExport[] {
    return this.qualitySegments.map((segment) => {
      const frames = this.frameBuffer.filter((frame) => (frame.qualitySegmentIndex ?? 0) === segment.index);
      const summaryFrames = frames.map((frame, index) => index === 0 ? { ...frame, rafDt: null, renderDt: null } : frame);
      return {
        index: segment.index,
        startT: rounded(segment.startT - this.startedMonotonic),
        endT: rounded((segment.endT ?? segment.startT) - this.startedMonotonic),
        settings: { ...segment.settings },
        areaIds: [...segment.areaIds].sort((left, right) => left - right),
        summary: summarizePerformanceFrames(summaryFrames, segment.visibleDurationMs, segment.hiddenDurationMs),
      };
    });
  }

  private pushFrame(sample: PerformanceFrameSample): void {
    this.frameBuffer.push(sample);
    if (this.frameBuffer.length >= this.frameCapacity) this.finish('buffer-limit', this.startedMonotonic + sample.t);
  }

  private finish(reason: 'user' | 'buffer-limit', now: number): void {
    if (!this.active) return;
    this.appendEvent('recording-stop', { reason }, now);
    this.closeSegments(now);
    this.endQualitySegment(now);
    this.active = false;
    this.pendingFrame = null;
    this.previousAnimationFrameAt = null;
    this.previousRenderedAt = null;
    this.stopReason = reason;
    this.endedAt = new Date(this.wallNow()).toISOString();
    this.stoppedSummary = summarizePerformanceFrames(this.frameBuffer, this.visibleDurationMs, this.hiddenDurationMs);
  }

  private appendEvent(type: string, data?: Record<string, unknown>, now = this.now()): void {
    if (!this.active) return;
    if (this.eventBuffer.length >= this.eventCapacity) {
      this.eventBuffer.shift();
      this.droppedEvents += 1;
    }
    this.eventBuffer.push({
      t: Math.max(0, now - this.startedMonotonic),
      type,
      areaId: this.readAreaId(),
      ...(data ? { data: structuredClone(data) } : {}),
    });
    this.captureCache(`event:${type}`, now);
  }

  private captureCache(reason: string, now: number): void {
    if (!this.active) return;
    if (this.cacheBuffer.length >= this.cacheCapacity) {
      this.cacheBuffer.shift();
      this.droppedCacheSamples += 1;
    }
    this.cacheBuffer.push({ t: Math.max(0, now - this.startedMonotonic), reason, areaId: this.readAreaId(), ...this.readCache() });
    this.lastCacheAt = now;
  }

  private closeSegments(now: number): void {
    if (this.visibleSegmentStartedAt !== null) {
      const elapsed = Math.max(0, now - this.visibleSegmentStartedAt);
      this.visibleDurationMs += elapsed;
      if (this.currentQualitySegment) this.currentQualitySegment.visibleDurationMs += elapsed;
      this.visibleSegmentStartedAt = null;
    }
    if (this.hiddenSegmentStartedAt !== null) {
      const elapsed = Math.max(0, now - this.hiddenSegmentStartedAt);
      this.hiddenDurationMs += elapsed;
      if (this.currentQualitySegment) this.currentQualitySegment.hiddenDurationMs += elapsed;
      this.hiddenSegmentStartedAt = null;
    }
  }

  private elapsedVisible(now: number): number {
    return this.visibleDurationMs + (this.visibleSegmentStartedAt === null ? 0 : Math.max(0, now - this.visibleSegmentStartedAt));
  }

  private elapsedHidden(now: number): number {
    return this.hiddenDurationMs + (this.hiddenSegmentStartedAt === null ? 0 : Math.max(0, now - this.hiddenSegmentStartedAt));
  }
}
