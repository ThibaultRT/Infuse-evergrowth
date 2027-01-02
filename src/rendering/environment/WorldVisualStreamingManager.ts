import * as THREE from 'three';
import type { AreaDefinition, WorldConnection } from '../../types';
import type { PerformanceRecorder } from '../PerformanceRecorder';

export type VisualChunkKind = 'area' | 'transition';
export type VisualChunkInstance = { root: THREE.Object3D; dispose?: () => void };
export type VisualChunkProvider = {
  id: string;
  kind: VisualChunkKind;
  prefetch: () => Promise<void>;
  create: (signal?: AbortSignal) => VisualChunkInstance | Promise<VisualChunkInstance>;
  /** Optional provider-owned package eviction for unique streamed assets such as area GLBs. */
  evict?: () => void | Promise<void>;
};

export type VisualResidencySnapshot = {
  mountedAreaIds: ReadonlySet<number>;
  mountedTransitionIds: ReadonlySet<string>;
  pendingIds: readonly string[];
};

type ChunkRecord = {
  provider: VisualChunkProvider;
  instance?: VisualChunkInstance;
  request?: Promise<void>;
  mountRequest?: Promise<void>;
  mountController?: AbortController;
  prefetched: boolean;
  wanted: boolean;
  mountFailed: boolean;
};

export type StreamingThresholds = { prefetchDistance: number; mountDistance: number; unmountDistance: number };

/** Rendering-only graph residency. Gameplay data and collision never enter this service. */
export class WorldVisualStreamingManager {
  private readonly chunks = new Map<string, ChunkRecord>();
  private readonly mountedAreaIds = new Set<number>();
  private readonly mountedTransitionIds = new Set<string>();
  private disposed = false;

  constructor(
    private readonly scene: THREE.Scene,
    areas: readonly AreaDefinition[],
    private readonly connections: readonly WorldConnection[],
    providers: readonly VisualChunkProvider[],
    private readonly thresholds: StreamingThresholds,
    private readonly onMounted?: (root: THREE.Object3D) => void,
    private readonly onUnmounted?: (root: THREE.Object3D) => void,
    private readonly performanceRecorder?: PerformanceRecorder
  ) {
    const expected = new Set([
      ...areas.map((area) => `area:${area.id}`),
      ...connections.map((connection) => `transition:${connection.id}`)
    ]);
    for (const provider of providers) this.chunks.set(provider.id, { provider, prefetched: false, wanted: false, mountFailed: false });
    for (const id of expected) if (!this.chunks.has(id)) throw new Error(`Missing visual provider: ${id}`);
  }

  update(currentAreaId: number, heroPosition: { x: number; z: number }): void {
    if (this.disposed) return;
    const wanted = new Set<string>([`area:${currentAreaId}`]);
    const prefetch = new Set(wanted);
    for (const connection of this.connections) {
      const incident = connection.areaAId === currentAreaId || connection.areaBId === currentAreaId;
      if (!incident) continue;
      wanted.add(`transition:${connection.id}`);
      prefetch.add(`transition:${connection.id}`);
      const destinationId = connection.areaAId === currentAreaId ? connection.areaBId : connection.areaAId;
      const destinationKey = `area:${destinationId}`;
      const distance = Math.hypot(heroPosition.x - connection.x, heroPosition.z - connection.z);
      const destinationMounted = this.chunks.get(destinationKey)?.instance !== undefined;
      if (distance <= this.thresholds.prefetchDistance) prefetch.add(destinationKey);
      if (distance <= this.thresholds.mountDistance || (destinationMounted && distance <= this.thresholds.unmountDistance)) wanted.add(destinationKey);
    }

    for (const [id, chunk] of this.chunks) {
      chunk.wanted = wanted.has(id);
      const shouldPrefetch = prefetch.has(id) || chunk.wanted;
      if (shouldPrefetch) void this.prefetch(chunk);
      if (chunk.wanted) {
        if (!chunk.instance && !chunk.mountRequest && !chunk.mountFailed) {
          const controller = new AbortController();
          chunk.mountController = controller;
          const request = this.mount(chunk, controller.signal);
          chunk.mountRequest = request;
          void request.then(() => {
            if (chunk.mountRequest !== request) return;
            chunk.mountRequest = undefined;
            chunk.mountController = undefined;
            if (this.disposed || !chunk.wanted) this.evictPrefetchIfIdle(chunk);
          });
        }
      } else {
        chunk.mountFailed = false;
        chunk.mountController?.abort();
        this.unmount(chunk);
        if (!shouldPrefetch) this.evictPrefetchIfIdle(chunk);
      }
    }
  }

  private prefetch(chunk: ChunkRecord): Promise<void> {
    if (chunk.prefetched) return Promise.resolve();
    if (chunk.request) return chunk.request;
    this.performanceRecorder?.recordPrefetchStart(chunk.provider.id, chunk.provider.kind);
    let outcome: 'completed' | 'failed' = 'completed', failure: unknown;
    chunk.request = chunk.provider.prefetch()
      .catch((error: unknown) => {
        outcome = 'failed'; failure = error;
        console.warn(`${chunk.provider.id} visual prefetch failed; fallback remains available.`, error);
      })
      .then(() => {
        chunk.prefetched = true; chunk.request = undefined;
        this.performanceRecorder?.recordPrefetchComplete(chunk.provider.id, chunk.provider.kind, outcome, failure);
        if (this.disposed) this.evictPrefetchIfIdle(chunk);
      });
    return chunk.request;
  }

  private async mount(chunk: ChunkRecord, signal: AbortSignal): Promise<void> {
    this.performanceRecorder?.recordAtomicMount(chunk.provider.id, chunk.provider.kind, 'started');
    try {
      const instance = await chunk.provider.create(signal);
      if (signal.aborted || this.disposed || !chunk.wanted || chunk.instance) {
        instance.dispose?.();
        const outcome = signal.aborted || this.disposed || !chunk.wanted ? 'cancelled' : 'discarded';
        this.performanceRecorder?.recordAtomicMount(chunk.provider.id, chunk.provider.kind, outcome, 'disposed');
        return;
      }
      chunk.instance = instance;
      this.scene.add(instance.root);
      this.onMounted?.(instance.root);
      this.trackMounted(chunk.provider, true);
      this.performanceRecorder?.recordAtomicMount(chunk.provider.id, chunk.provider.kind, 'mounted');
    } catch (error) {
      const cancelled = signal.aborted || this.disposed || !chunk.wanted;
      this.performanceRecorder?.recordAtomicMount(chunk.provider.id, chunk.provider.kind, cancelled ? 'cancelled' : 'failed', undefined, error);
      if (cancelled) return;
      chunk.mountFailed = true;
      console.warn(`${chunk.provider.id} visual mount failed; gameplay remains authoritative.`, error);
    }
  }

  private unmount(chunk: ChunkRecord): void {
    if (!chunk.instance) return;
    const { root, dispose } = chunk.instance;
    let disposalOutcome: 'disposed' | 'failed' | undefined;
    try {
      this.onUnmounted?.(root);
      root.removeFromParent();
      try { dispose?.(); disposalOutcome = 'disposed'; }
      catch (error) { disposalOutcome = 'failed'; throw error; }
      chunk.instance = undefined;
      this.trackMounted(chunk.provider, false);
    } catch (error) {
      this.performanceRecorder?.recordAtomicUnmount(chunk.provider.id, chunk.provider.kind, 'failed', disposalOutcome, error);
      throw error;
    }
    this.performanceRecorder?.recordAtomicUnmount(chunk.provider.id, chunk.provider.kind, 'unmounted', disposalOutcome);
    this.evictPrefetchIfIdle(chunk);
  }

  private evictPrefetchIfIdle(chunk: ChunkRecord): void {
    if (!chunk.provider.evict || chunk.instance || chunk.mountRequest || chunk.request || !chunk.prefetched) return;
    chunk.prefetched = false;
    void Promise.resolve(chunk.provider.evict()).catch((error: unknown) => console.warn(`${chunk.provider.id} visual package eviction failed.`, error));
  }

  private trackMounted(provider: VisualChunkProvider, mounted: boolean): void {
    if (provider.kind === 'area') {
      const areaId = Number(provider.id.slice('area:'.length));
      if (mounted) this.mountedAreaIds.add(areaId); else this.mountedAreaIds.delete(areaId);
    } else {
      const id = provider.id.slice('transition:'.length);
      if (mounted) this.mountedTransitionIds.add(id); else this.mountedTransitionIds.delete(id);
    }
  }

  get snapshot(): VisualResidencySnapshot {
    return {
      mountedAreaIds: new Set(this.mountedAreaIds),
      mountedTransitionIds: new Set(this.mountedTransitionIds),
      pendingIds: [...this.chunks].filter(([, chunk]) => Boolean(chunk.request || chunk.mountRequest)).map(([id]) => id)
    };
  }

  areaIsMounted(areaId: number): boolean { return this.mountedAreaIds.has(areaId); }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const chunk of this.chunks.values()) {
      chunk.wanted = false;
      chunk.mountController?.abort();
      this.unmount(chunk);
      this.evictPrefetchIfIdle(chunk);
    }
  }
}
