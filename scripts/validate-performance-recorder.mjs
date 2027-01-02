import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'vite';
import * as THREE from 'three';

const vite = await createServer({ configFile: false, appType: 'custom', server: { middlewareMode: true }, logLevel: 'silent' });
let passed = 0;
const baseWall = Date.UTC(2027, 0, 2, 3, 4, 5);
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} != ${expected}`);
async function check(name, run) { await run(); passed++; console.log(`PASS ${name}`); }

try {
  const {
    PerformanceRecorder,
    nearestRankPercentile,
    summarizePerformanceFrames,
  } = await vite.ssrLoadModule('/src/rendering/PerformanceRecorder.ts');
  const {
    performanceRecorderControlsMarkup,
    performanceRecorderControlState,
    performanceLogFilename,
    exportPerformanceRecorderLog,
  } = await vite.ssrLoadModule('/src/ui/PerformanceRecorderControls.ts');
  const { DevPerformanceStats } = await vite.ssrLoadModule('/src/rendering/DevPerformanceStats.ts');
  const { WorldBuilder, WorldChunkView } = await vite.ssrLoadModule('/src/rendering/environment/WorldBuilder.ts');
  const { WorldVisualStreamingManager } = await vite.ssrLoadModule('/src/rendering/environment/WorldVisualStreamingManager.ts');
  const { WorldChunkWarmup, shouldWarmupWorldChunk } = await vite.ssrLoadModule('/src/rendering/environment/WorldChunkWarmup.ts');
  const { createLayoutVisualProvider } = await vite.ssrLoadModule('/src/rendering/environment/LayoutVisualProvider.ts');
  const { PostStack } = await vite.ssrLoadModule('/src/rendering/PostStack.ts');
  const { WORLD_LAYOUTS } = await vite.ssrLoadModule('/src/data/world/index.ts');

  const makeHarness = (options = {}) => {
    let now = 0;
    const state = {
      settings: { renderScale: 1, frameRateLimit: 60, showStats: false },
      areaId: 1,
      hidden: false,
      cache: {
        estimatedBytes: 1000,
        retainedBytes: 700,
        unusedBytes: 300,
        budgetBytes: 4096,
        entries: 4,
        users: 2,
        evictions: 0,
        reactivations: 0,
      },
    };
    const recorder = new PerformanceRecorder({
      now: () => now,
      wallNow: () => baseWall + now,
      build: { version: '0.95.0', mode: 'stats' },
      device: () => ({ userAgent: 'Deterministic test browser', viewport: { width: 390, height: 844 }, devicePixelRatio: 2 }),
      settings: () => state.settings,
      areaId: () => state.areaId,
      cache: () => state.cache,
      hidden: () => state.hidden,
      ...options,
    });
    return {
      recorder,
      state,
      at(value) { now = value; },
      get now() { return now; },
      frame(time, rendered = true, calls = 120, triangles = 394946, programs, geometries, textures) {
        now = time;
        recorder.beginAnimationFrame(time);
        if (rendered) recorder.completeRenderedAnimationFrame(calls, triangles, programs, geometries, textures);
        else recorder.skipAnimationFrame('frame-limiter');
      },
      stop(time) { now = time; recorder.stop(); },
    };
  };

  const withBuildFrames = async (run) => {
    const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const originalFrame = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { hidden: false } });
    Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: (callback) => { queueMicrotask(() => callback(0)); return 1; } });
    try { await run(); }
    finally {
      if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument); else delete globalThis.document;
      if (originalFrame) Object.defineProperty(globalThis, 'requestAnimationFrame', originalFrame); else delete globalThis.requestAnimationFrame;
    }
  };

  const buildLayout = () => ({
    id: 'area:test', kind: 'area', areaId: 1, origin: [0, 0, 0], terrain: 'rift', roads: [], surfaces: [], scatters: [],
    props: Array.from({ length: 3 }, (_, index) => ({ name: `partial-${index}`, prop: 'prop.barrel', position: [0, 0, 0] })),
  });

  const warmupLayout = () => ({ id: 'area:A03', kind: 'area', areaId: 3, origin: [0, 0, 0] });

  const makeWarmupRenderer = (target, previousTarget, handlers = {}) => {
    const state = { currentTarget: previousTarget, cubeFace: 2, mipmapLevel: 1 };
    state.renderer = {
      getRenderTarget: () => state.currentTarget,
      getActiveCubeFace: () => state.cubeFace,
      getActiveMipmapLevel: () => state.mipmapLevel,
      setRenderTarget: (next, cubeFace = 0, mipmapLevel = 0) => {
        state.currentTarget = next; state.cubeFace = cubeFace; state.mipmapLevel = mipmapLevel;
      },
      compileAsync: (root, camera, scene) => handlers.compileAsync?.(root, camera, scene, state) ?? Promise.resolve(root),
      initTexture: (texture) => handlers.initTexture?.(texture, state),
    };
    return state;
  };

  await check('Start, stop, reset, and unsaved-recording protection are explicit', () => {
    const h = makeHarness();
    assert.equal(h.recorder.hasSamples, false);
    assert.throws(() => h.recorder.createExport(), /No performance recording/);
    assert.equal(h.recorder.start(), true);
    assert.throws(() => h.recorder.createExport(), /Stop the performance recording/);
    h.frame(0);
    h.stop(16);
    assert.equal(h.recorder.createExport().frames.length, 1);
    assert.equal(h.recorder.hasUnsavedRecording, true);
    assert.equal(h.recorder.start(), false);
    assert.equal(h.recorder.createExport().frames.length, 1);
    assert.equal(h.recorder.start(true), true);
    assert.equal(h.recorder.status.frameCount, 0);
    h.stop(32);
    assert.equal(h.recorder.createExport().frames.length, 0);
    h.recorder.markExported();
    assert.equal(h.recorder.hasUnsavedRecording, false);
    assert.equal(h.recorder.start(), true);
    h.recorder.dispose();
  });

  await check('Rendered and limiter-skipped frames remain distinct with stats hidden', () => {
    const h = makeHarness();
    h.recorder.start();
    h.frame(0, true, 120, 394946);
    h.at(8); h.recorder.recordQualityChange(1, 60, true);
    h.frame(16, false);
    h.at(24); h.recorder.recordQualityChange(1, 60, false);
    h.frame(33, true, 80, 1000);
    h.stop(40);
    const exported = h.recorder.createExport();
    assert.deepEqual(exported.frames.map((frame) => frame.rendered), [true, false, true]);
    assert.deepEqual(exported.frames.map((frame) => frame.rafDt), [null, 16, 17]);
    assert.deepEqual(exported.frames.map((frame) => frame.renderDt), [null, null, 33]);
    assert.equal(exported.frames[1].skipReason, 'frame-limiter');
    assert.equal(exported.frames[0].calls, 120);
    assert.equal(exported.frames[0].triangles, 394946);
    assert.equal(exported.frames[1].calls, undefined);
    assert.equal(exported.settings.showStats, false);
    assert.deepEqual(exported.events.filter((event) => event.type === 'quality-change').map((event) => event.data.settings.showStats), [true, false]);
    assert.equal(exported.summary.animationFrames, 3);
    assert.equal(exported.summary.renderedFrames, 2);
    assert.equal(exported.summary.skippedFrames, 1);
  });

  await check('Renderer program and memory counters are optional per rendered frame', () => {
    const h = makeHarness();
    h.recorder.start();
    h.frame(0, true, 120, 394946, 7, 11, 13);
    h.frame(16, false);
    h.frame(33, true, 80, 1000, 8, 12, 14);
    h.frame(50, true, 90, 2000);
    h.stop(60);
    const frames = h.recorder.createExport().frames;
    assert.deepEqual(
      frames.map((frame) => [frame.programs, frame.geometries, frame.textures]),
      [[7, 11, 13], [undefined, undefined, undefined], [8, 12, 14], [undefined, undefined, undefined]],
    );
    assert.deepEqual(frames.map((frame) => [frame.calls, frame.triangles]), [[120, 394946], [undefined, undefined], [80, 1000], [90, 2000]]);
  });

  await check('Quality segments export independent settings, areas, durations, and frame summaries', () => {
    const h = makeHarness();
    h.recorder.start();
    h.frame(0);
    h.frame(10);
    h.at(20); h.recorder.recordQualityChange(0.7, 30, true);
    h.frame(20);
    h.at(40); h.state.areaId = 4; h.recorder.recordAreaChange(4, 1);
    h.frame(50);
    h.at(60); h.recorder.recordQualityChange(1, 60, false);
    h.frame(60);
    h.frame(100);
    h.stop(100);
    const exported = h.recorder.createExport();
    assert.equal(exported.schemaVersion, 2);
    assert.equal(exported.qualitySegments.length, 3);
    const [first, second, third] = exported.qualitySegments;
    assert.deepEqual(first.settings, { renderScale: 1, frameRateLimit: 60, showStats: false });
    assert.equal(first.startT, 0); assert.equal(first.endT, 20);
    assert.equal(first.summary.visibleDurationMs, 20);
    assert.equal(first.summary.renderedFrames, 2);
    assert.equal(first.summary.averageFps, 100);
    assert.equal(first.summary.p95RenderedFrameMs, 10);
    assert.deepEqual(second.settings, { renderScale: 0.7, frameRateLimit: 30, showStats: true });
    assert.equal(second.startT, 20); assert.equal(second.endT, 60);
    assert.deepEqual(second.areaIds, [1, 4]);
    assert.equal(second.summary.visibleDurationMs, 40);
    assert.equal(second.summary.averageFps, 50);
    assert.equal(second.summary.p95RenderedFrameMs, 30);
    assert.equal(second.summary.maxRenderedFrameMs, 30);
    assert.deepEqual(third.settings, { renderScale: 1, frameRateLimit: 60, showStats: false });
    assert.deepEqual(third.areaIds, [4]);
    assert.equal(third.startT, 60); assert.equal(third.endT, 100);
    assert.equal(third.summary.p95RenderedFrameMs, 40);
    assert.equal(exported.frames[2].renderDt, 10, 'Raw cross-boundary intervals remain available');
    assert.deepEqual(exported.frames.map((frame) => frame.qualitySegmentIndex), [0, 0, 1, 1, 2, 2]);
    assert.equal(exported.summary.renderedFrames, 6);
  });

  await check('Injected-clock summaries use visible average FPS and nearest-rank p95/max', () => {
    const h = makeHarness();
    h.recorder.start();
    let time = 0;
    h.frame(time);
    for (let interval = 1; interval <= 20; interval++) { time += interval; h.frame(time); }
    h.stop(1000);
    const summary = h.recorder.createExport().summary;
    assert.equal(summary.visibleDurationMs, 1000);
    assert.equal(summary.renderedFrames, 21);
    assert.equal(summary.averageFps, 21);
    assert.equal(summary.averageAnimationFps, 21);
    assert.equal(summary.p95RenderedFrameMs, 19);
    assert.equal(summary.maxRenderedFrameMs, 20);
    assert.equal(summary.p95AnimationFrameMs, 19);
    assert.equal(summary.maxAnimationFrameMs, 20);
    assert.equal(summary.p95Method, 'nearest-rank');
    assert.equal(nearestRankPercentile(Array.from({ length: 20 }, (_, index) => index + 1), 0.95), 19);
    const pure = summarizePerformanceFrames([
      { t: 0, rafDt: null, rendered: true, renderDt: null, areaId: 1 },
      { t: 10, rafDt: 10, rendered: true, renderDt: 10, areaId: 1 },
      { t: 20, rafDt: 10, rendered: false, renderDt: null, areaId: 1 },
    ], 1000, 0);
    assert.equal(pure.averageFps, 2);
    assert.equal(pure.averageAnimationFps, 3);
    assert.equal(pure.skippedFrames, 1);
  });

  await check('Hidden intervals and foreground recovery are excluded without hidden frame allocation', () => {
    const h = makeHarness();
    h.recorder.start();
    h.frame(0); h.frame(100); h.frame(200);
    h.at(300); h.state.hidden = true; h.recorder.recordVisibility(true, 300);
    h.recorder.recordHiddenAnimationFrame(400);
    h.recorder.recordHiddenAnimationFrame(1000);
    assert.equal(h.recorder.status.frameCount, 3);
    assert.equal(h.recorder.status.hidden, true);
    h.at(5000); h.state.hidden = false; h.recorder.recordVisibility(false, 5000);
    h.frame(5000); h.frame(5100);
    h.stop(5200);
    const exported = h.recorder.createExport();
    assert.equal(exported.frames.length, 5);
    assert.equal(exported.summary.visibleDurationMs, 500);
    assert.equal(exported.summary.hiddenDurationMs, 4700);
    assert.equal(exported.summary.averageFps, 10);
    assert.deepEqual(exported.frames.map((frame) => frame.renderDt), [null, 100, 100, null, 100]);
    assert.deepEqual(exported.events.filter((event) => event.type === 'visibilitychange').map((event) => event.data.hidden), [true, false]);
    assert.equal(exported.summary.p95RenderedFrameMs, 100);
    near(exported.summary.maxRenderedFrameMs, 100);
    assert.equal(exported.qualitySegments.length, 1);
    assert.equal(exported.qualitySegments[0].summary.visibleDurationMs, 500);
    assert.equal(exported.qualitySegments[0].summary.hiddenDurationMs, 4700);
  });

  await check('Frame-cap auto-stop is clean and enables export', () => {
    const h = makeHarness({ frameCapacity: 3 });
    h.recorder.start();
    h.frame(0, false); h.frame(16, true); h.frame(33, false);
    assert.equal(h.recorder.recording, false);
    assert.equal(h.recorder.status.stopReason, 'buffer-limit');
    h.frame(50, true);
    const state = performanceRecorderControlState(h.recorder.status);
    assert.equal(state.exportDisabled, false);
    assert.equal(state.status, 'Buffer limit reached · export available');
    const exported = h.recorder.createExport();
    assert.equal(exported.frames.length, 3);
    assert.equal(exported.buffers.frameCapacity, 3);
    assert.equal(exported.events.at(-1).data.reason, 'buffer-limit');
  });

  await check('Versioned JSON serialization contains metadata, events, cache, and no save data', () => {
    const h = makeHarness();
    h.recorder.start();
    h.at(10); h.recorder.recordQualityChange(0.7, 30, true);
    h.state.areaId = 4;
    h.state.cache = { ...h.state.cache, entries: 8, users: 3, evictions: 2, reactivations: 7, retainedBytes: 900, unusedBytes: 100 };
    h.recorder.recordAreaChange(4, 1);
    h.frame(20);
    h.stop(30);
    const serialized = h.recorder.serialize();
    const exported = JSON.parse(serialized);
    assert.equal(exported.schemaVersion, 2);
    assert.deepEqual(exported.build, { version: '0.95.0', mode: 'stats' });
    assert.equal(exported.startedAt, new Date(baseWall).toISOString());
    assert.equal(exported.endedAt, new Date(baseWall + 30).toISOString());
    assert.deepEqual(exported.device.viewport, { width: 390, height: 844 });
    assert.equal(exported.device.devicePixelRatio, 2);
    assert.deepEqual(exported.settings, { renderScale: 1, frameRateLimit: 60, showStats: false });
    assert.equal(exported.frames[0].areaId, 4);
    assert.ok(exported.summary);
    assert.ok(exported.events.some((event) => event.type === 'quality-change' && event.data.settings.renderScale === 0.7 && event.data.settings.frameRateLimit === 30 && event.data.settings.showStats === true));
    assert.ok(exported.events.some((event) => event.type === 'area-change' && event.data.previousAreaId === 1 && event.data.areaId === 4));
    assert.ok(exported.cache.some((sample) => sample.evictions === 2 && sample.reactivations === 7 && sample.users === 3 && sample.retainedBytes === 900 && sample.unusedBytes === 100));
    const forbidden = new Set(['save', 'savedata', 'hp', 'inventory', 'progression', 'credentials', 'tokens', 'storage', 'heroposition']);
    const visit = (value) => {
      if (!value || typeof value !== 'object') return;
      for (const [key, child] of Object.entries(value)) {
        assert.equal(forbidden.has(key.toLowerCase()), false, `Unexpected exported key: ${key}`);
        visit(child);
      }
    };
    visit(exported);
    assert.equal(performanceLogFilename('0.95.0', new Date('2027-01-02T03:04:05.006Z')), 'infuse-performance-0.95.0-2027-01-02T03-04-05-006Z.json');
  });

  await check('Cache snapshots are periodic and aligned with area and stop events', () => {
    const h = makeHarness();
    h.recorder.start();
    h.frame(0); h.frame(999);
    h.frame(1000);
    h.at(1001); h.state.areaId = 2; h.recorder.recordAreaChange(2, 1);
    h.stop(1002);
    const exported = h.recorder.createExport();
    assert.ok(exported.cache.some((sample) => sample.reason === 'periodic' && sample.t === 1000));
    assert.ok(exported.cache.some((sample) => sample.reason === 'event:area-change' && sample.t === 1001 && sample.areaId === 2));
    assert.ok(exported.cache.some((sample) => sample.reason === 'event:recording-stop' && sample.t === 1002));
    assert.equal(exported.cache.filter((sample) => sample.reason === 'periodic').length, 1);
  });

  await check('Event and cache buffers stay bounded and retain all cache counters', () => {
    const h = makeHarness({ eventCapacity: 3, cacheCapacity: 2 });
    h.recorder.start();
    for (let index = 0; index < 3; index++) {
      h.at(index + 1);
      h.state.areaId = index + 2;
      h.state.cache = { ...h.state.cache, evictions: index + 1, reactivations: index + 2, users: index + 4 };
      h.recorder.recordAreaChange(h.state.areaId, h.state.areaId - 1);
    }
    h.stop(4);
    const exported = h.recorder.createExport();
    assert.equal(exported.events.length, 3);
    assert.equal(exported.cache.length, 2);
    assert.equal(exported.buffers.droppedEvents, 2);
    assert.equal(exported.buffers.droppedCacheSamples, 3);
    for (const sample of exported.cache) {
      for (const key of ['estimatedBytes', 'retainedBytes', 'unusedBytes', 'budgetBytes', 'entries', 'users', 'evictions', 'reactivations']) assert.equal(typeof sample[key], 'number');
    }
    assert.equal(exported.cache.at(-1).reactivations, 4);
    assert.equal(exported.cache.at(-1).users, 6);
  });

  await check('Frame recording performs no JSON serialization or console logging', () => {
    const h = makeHarness();
    const originalStringify = JSON.stringify;
    const consoleMethods = ['log', 'info', 'warn', 'error', 'debug'];
    const originals = consoleMethods.map((name) => console[name]);
    let serializations = 0;
    let logs = 0;
    JSON.stringify = (...args) => { serializations++; return originalStringify(...args); };
    consoleMethods.forEach((name, index) => { console[name] = () => { logs++; }; });
    try {
      h.recorder.start();
      for (let index = 0; index < 120; index++) h.frame(index * 16, index % 2 === 0);
      h.stop(1920);
      assert.equal(serializations, 0);
      assert.equal(logs, 0);
      h.recorder.serialize();
      assert.equal(serializations, 1);
      assert.equal(logs, 0);
    } finally {
      JSON.stringify = originalStringify;
      consoleMethods.forEach((name, index) => { console[name] = originals[index]; });
    }
  });

  await check('Build completion exports complete phases and every batch timing', async () => {
    await withBuildFrames(async () => {
      const h = makeHarness();
      h.recorder.start();
      const stats = new DevPerformanceStats();
      const builder = new WorldBuilder({ retain: () => () => {}, preload: async () => {} }, {}, stats, h.recorder);
      builder.createPlacement = async (_layout, placement) => { const object = new THREE.Object3D(); object.name = placement.name; return object; };
      const view = await builder.build(buildLayout(), 'runtime', { batchCap: 2, frameBudgetMs: 8 });
      view.dispose();
      h.stop(50);
      const exported = h.recorder.createExport();
      const event = exported.events.find((candidate) => candidate.type === 'build-complete');
      assert.ok(event);
      const build = event.data.build;
      assert.equal(build.chunkId, 'area:test');
      assert.equal(build.count, 1);
      assert.equal(typeof build.completedAt, 'number');
      assert.equal(typeof build.totalMs, 'number');
      assert.equal(typeof build.worstFrameMs, 'number');
      assert.equal(build.sessionWorstFrameMs, build.worstFrameMs);
      for (const phase of ['prefetch', 'terrain', 'props', 'scatters', 'dressing']) assert.equal(typeof build.phases[phase], 'number');
      assert.equal(build.batches.length, 2);
      assert.deepEqual(build.batches.map((batch) => batch.count), [2, 1]);
      assert.deepEqual(build.batches.map((batch) => batch.index), [0, 1]);
      assert.deepEqual(build.batches.map((batch) => batch.firstPlacement), ['partial-0', 'partial-2']);
      for (const batch of build.batches) {
        assert.equal(batch.phase, 'props'); assert.equal(typeof batch.durationMs, 'number');
        assert.equal(batch.placements.length, batch.count);
        for (const placement of batch.placements) {
          assert.equal(typeof placement.durationMs, 'number');
          assert.equal(typeof placement.name, 'string');
          assert.equal(typeof placement.prop, 'string');
        }
      }
      assert.deepEqual(build.batches.flatMap((batch) => batch.placements).map((placement) => placement.name), ['partial-0', 'partial-1', 'partial-2']);
      assert.equal(stats.buildSnapshot[0].count, 1);
      assert.equal(stats.buildSnapshot[0].sessionWorstFrameMs, stats.buildSnapshot[0].worstFrameMs);
    });
  });

  await check('A04 lava-lake phases export separately from concurrent placement timing', async () => {
    const h = makeHarness();
    h.recorder.start();
    const stats = new DevPerformanceStats();
    const materials = { area4: {
      ground: new THREE.MeshBasicMaterial(), rock: new THREE.MeshBasicMaterial(),
      depth: new THREE.MeshBasicMaterial(), molten: new THREE.MeshBasicMaterial(),
    } };
    const builder = new WorldBuilder({ retain: () => () => {}, preload: async () => {} }, materials, stats, h.recorder);
    const source = WORLD_LAYOUTS.find((chunk) => chunk.id === 'area:A04');
    const layout = {
      ...source,
      props: source.props.filter((placement) => placement.name === 'A04_South_Lava_Transition'),
      scatters: [], roads: [], surfaces: [], riftBanks: undefined,
    };
    assert.equal(layout.props.length, 1);
    let clock = 0;
    const view = await builder.build(layout, 'inspection', { now: () => ++clock, nextFrame: async () => {} });
    view.dispose();
    h.stop(50);
    const exported = h.recorder.createExport();
    const event = exported.events.find((candidate) => candidate.type === 'area4-lava-lake');
    assert.ok(event);
    const { chunkId, ...timing } = event.data;
    assert.equal(chunkId, 'area:A04');
    assert.equal(timing.placementName, 'A04_South_Lava_Transition');
    for (const key of ['totalMs', 'sitesMs', 'clippingMs', 'geometryMs', 'normalsMs']) assert.ok(timing[key] > 0, `Missing lava-lake ${key}`);
    assert.ok(timing.totalMs >= timing.sitesMs + timing.clippingMs + timing.geometryMs + timing.normalsMs);
    const complete = exported.events.find((candidate) => candidate.type === 'build-complete');
    assert.ok(complete);
    assert.ok(exported.events.indexOf(event) < exported.events.indexOf(complete));
    assert.deepEqual(complete.data.build.area4LavaLake, timing);
    assert.deepEqual(stats.buildSnapshot[0].area4LavaLake, timing);
    const placement = complete.data.build.batches.flatMap((batch) => batch.placements).find((candidate) => candidate.name === 'A04_South_Lava_Transition');
    assert.ok(placement);
    assert.equal(typeof placement.durationMs, 'number');
    for (const material of Object.values(materials.area4)) material.dispose();
  });

  await check('Expected build cancellation records phase and partial disposal without changing disposal', async () => {
    await withBuildFrames(async () => {
      const h = makeHarness();
      h.recorder.start();
      let releases = 0, disposedGeometries = 0, disposedMaterials = 0;
      const assets = { retain: () => () => { releases++; }, preload: async () => {} };
      const builder = new WorldBuilder(assets, {}, new DevPerformanceStats(), h.recorder);
      const controller = new AbortController();
      builder.createPlacement = async () => {
        const geometry = new THREE.BoxGeometry(), material = new THREE.MeshBasicMaterial();
        geometry.addEventListener('dispose', () => disposedGeometries++);
        material.addEventListener('dispose', () => disposedMaterials++);
        const mesh = new THREE.Mesh(geometry, material);
        mesh.userData.worldOwnedGeometry = true; mesh.userData.worldOwnedMaterial = true;
        controller.abort();
        return mesh;
      };
      await assert.rejects(builder.build(buildLayout(), 'runtime', { signal: controller.signal, batchCap: 2 }), { name: 'AbortError' });
      h.stop(20);
      const exported = h.recorder.createExport();
      const event = exported.events.find((candidate) => candidate.type === 'build-cancelled');
      assert.ok(event);
      assert.equal(event.data.chunkId, 'area:test');
      assert.equal(event.data.phase, 'props');
      assert.equal(event.data.errorName, 'AbortError');
      assert.equal(event.data.disposalOutcome, 'disposed');
      assert.equal(exported.events.some((candidate) => candidate.type === 'build-complete'), false);
      assert.equal(releases, 1);
      assert.equal(disposedGeometries, 2);
      assert.equal(disposedMaterials, 2);
    });
  });

  await check('Deferred A04 placement cancellation disposes late partial builds without completion', async () => {
    const h = makeHarness();
    h.recorder.start();
    let releases = 0, disposedGeometries = 0, disposedMaterials = 0;
    const assets = { retain: () => () => { releases++; }, preload: async () => {} };
    const groundMaterial = new THREE.MeshBasicMaterial();
    const builder = new WorldBuilder(assets, { area4: { ground: groundMaterial } }, new DevPerformanceStats(), h.recorder);
    const controller = new AbortController();
    let resolveFirst, markFirstStarted;
    const firstStarted = new Promise((resolve) => { markFirstStarted = resolve; });
    const firstPending = new Promise((resolve) => { resolveFirst = resolve; });
    const makeMesh = () => {
      const geometry = new THREE.BoxGeometry(), material = new THREE.MeshBasicMaterial();
      geometry.addEventListener('dispose', () => disposedGeometries++);
      material.addEventListener('dispose', () => disposedMaterials++);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData.worldOwnedGeometry = true;
      mesh.userData.worldOwnedMaterial = true;
      return mesh;
    };
    let placementCalls = 0;
    builder.createPlacement = async () => {
      placementCalls++;
      if (placementCalls === 1) {
        markFirstStarted();
        return firstPending;
      }
      return makeMesh();
    };
    const layout = {
      ...buildLayout(), id: 'area:A04', areaId: 4, terrain: 'ash', origin: [36, 0, 60],
      visualSize: { width: 1, height: 1 }, roads: [], encounterSpots: [],
    };
    const building = builder.build(layout, 'runtime', {
      signal: controller.signal,
      batchCap: 2,
      nextFrame: () => Promise.resolve(),
    });
    const rejection = assert.rejects(building, { name: 'AbortError' });
    await firstStarted;
    controller.abort();
    resolveFirst(makeMesh());
    await rejection;
    h.stop(20);
    const exported = h.recorder.createExport();
    const event = exported.events.find((candidate) => candidate.type === 'build-cancelled');
    assert.ok(event);
    assert.equal(event.data.chunkId, 'area:A04');
    assert.equal(event.data.phase, 'props');
    assert.equal(event.data.errorName, 'AbortError');
    assert.equal(event.data.disposalOutcome, 'disposed');
    const terrainEvent = exported.events.find((candidate) => candidate.type === 'area4-terrain');
    assert.ok(terrainEvent);
    assert.equal(terrainEvent.data.chunkId, 'area:A04');
    assert.ok(terrainEvent.data.bands.length > 0);
    assert.equal(typeof terrainEvent.data.rowWorstFrameMs, 'number');
    assert.equal(typeof terrainEvent.data.normalsMs, 'number');
    assert.equal(exported.events.some((candidate) => candidate.type === 'build-complete'), false);
    assert.equal(exported.events.some((candidate) => candidate.type === 'atomic-mount' && candidate.data.outcome === 'mounted'), false);
    assert.equal(placementCalls, 2);
    assert.equal(releases, 1);
    assert.equal(disposedGeometries, 2);
    assert.equal(disposedMaterials, 2);
    groundMaterial.dispose();
  });

  await check('Warm-up targets clone composer formatting and only A01 and A03 are selected', () => {
    const source = new THREE.WebGLRenderTarget(390, 797, { type: THREE.HalfFloatType, samples: 4 });
    const target = PostStack.prototype.createWarmupTarget.call({ composer: { renderTarget1: source } });
    try {
      assert.notEqual(target, source);
      assert.equal(target.width, 1); assert.equal(target.height, 1);
      assert.equal(target.texture.type, THREE.HalfFloatType);
      assert.equal(target.samples, 4);
      assert.equal(source.width, 390); assert.equal(source.height, 797); assert.equal(source.samples, 4);
      assert.deepEqual(WORLD_LAYOUTS.filter(shouldWarmupWorldChunk).map((layout) => layout.id), ['area:A01', 'area:A03']);
    } finally {
      target.dispose(); source.dispose();
    }
  });

  await check('Warm-up separates compile call, driver wait, texture work, and budget yields', async () => {
    const h = makeHarness();
    const stats = new DevPerformanceStats();
    const previousTarget = new THREE.WebGLRenderTarget(2, 2);
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    const view = new WorldChunkView(warmupLayout());
    const geometry = new THREE.BoxGeometry();
    const materials = [], textures = [];
    let targetDisposals = 0, yields = 0;
    target.addEventListener('dispose', () => { targetDisposals++; });
    for (let index = 0; index < 3; index++) {
      const texture = new THREE.Texture(), material = new THREE.MeshBasicMaterial({ map: texture });
      textures.push(texture); materials.push(material);
      view.root.add(new THREE.Mesh(geometry, material));
    }
    view.root.add(new THREE.Mesh(geometry, materials[0]));
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
    const state = makeWarmupRenderer(target, previousTarget, {
      compileAsync: (root, compileCamera, compileScene, rendererState) => {
        assert.equal(root, view.root); assert.equal(compileCamera, camera); assert.equal(compileScene, scene);
        assert.equal(rendererState.currentTarget, target);
        h.at(h.now + 5);
        return Promise.resolve().then(() => {
          assert.equal(rendererState.currentTarget, previousTarget);
          h.at(h.now + 20);
        });
      },
      initTexture: () => { h.at(h.now + 4); },
    });
    const warmup = new WorldChunkWarmup(state.renderer, scene, camera, () => target, stats, h.recorder, {
      frameBudgetMs: 8, now: () => h.now, nextFrame: async () => { yields++; h.at(h.now + 16); },
    });
    try {
      h.recorder.start();
      await warmup.prepare(view);
      assert.equal(yields, 3);
      assert.equal(state.currentTarget, previousTarget);
      assert.equal(state.cubeFace, 2); assert.equal(state.mipmapLevel, 1);
      assert.equal(targetDisposals, 1);
      h.stop(h.now);
      const exported = h.recorder.createExport();
      const events = exported.events.filter((event) => event.type === 'warmup-start' || event.type === 'warmup-complete');
      assert.deepEqual(events.map((event) => [event.t, event.type]), [[0, 'warmup-start'], [85, 'warmup-complete']]);
      const timing = events[1].data.warmup;
      assert.equal(timing.outcome, 'completed');
      assert.equal(timing.totalMs, 85);
      assert.equal(timing.compileCallMs, 5); assert.equal(timing.compileMs, 25);
      assert.equal(timing.textureCount, 3); assert.equal(timing.texturesInitialized, 3);
      assert.equal(timing.textureWorkMs, 12); assert.equal(timing.worstTextureSliceMs, 8);
      assert.equal(timing.targetType, 'HalfFloat'); assert.equal(timing.targetSamples, 4);
      assert.deepEqual(stats.warmupSnapshot[0], timing);
    } finally {
      h.recorder.dispose(); view.dispose(); geometry.dispose();
      materials.forEach((material) => material.dispose()); textures.forEach((texture) => texture.dispose());
      previousTarget.dispose(); if (!targetDisposals) target.dispose();
    }
  });

  await check('Warm-up failure is recorded and does not block atomic mounting', async () => {
    const h = makeHarness();
    const stats = new DevPerformanceStats();
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
    const previousTarget = new THREE.WebGLRenderTarget(2, 2);
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    const state = makeWarmupRenderer(target, previousTarget, { initTexture: () => { throw new Error('upload rejected'); } });
    const warmup = new WorldChunkWarmup(state.renderer, scene, camera, () => target, stats, h.recorder, { now: () => h.now, nextFrame: async () => {} });
    const layout = warmupLayout();
    const view = new WorldChunkView(layout);
    const geometry = new THREE.BoxGeometry(), texture = new THREE.Texture(), material = new THREE.MeshBasicMaterial({ map: texture });
    view.root.add(new THREE.Mesh(geometry, material));
    const builder = { retain: () => () => {}, prefetch: async () => {}, build: async () => view };
    const provider = createLayoutVisualProvider(layout, builder, { onPrepare: (candidate, signal) => warmup.prepare(candidate, signal) });
    const streaming = new WorldVisualStreamingManager(scene, [{ id: 3 }], [], [provider], { prefetchDistance: 1, mountDistance: 1, unmountDistance: 2 }, undefined, undefined, h.recorder);
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      h.recorder.start();
      streaming.update(3, { x: 0, z: 0 });
      await new Promise(setImmediate);
      assert.equal(streaming.areaIsMounted(3), true);
      assert.equal(view.root.parent, scene);
      assert.equal(state.currentTarget, previousTarget);
      streaming.dispose();
      h.stop(h.now);
      const events = h.recorder.createExport().events;
      const complete = events.find((event) => event.type === 'warmup-complete');
      assert.equal(complete.data.warmup.outcome, 'failed');
      assert.equal(complete.data.warmup.errorName, 'Error');
      assert.equal(complete.data.warmup.textureCount, 1);
      assert.equal(complete.data.warmup.texturesInitialized, 0);
      const mounted = events.find((event) => event.type === 'atomic-mount' && event.data.outcome === 'mounted');
      assert.ok(events.indexOf(complete) < events.indexOf(mounted));
      assert.equal(stats.warmupSnapshot[0].outcome, 'failed');
    } finally {
      streaming.dispose(); console.warn = originalWarn; h.recorder.dispose();
      view.dispose(); geometry.dispose(); material.dispose(); texture.dispose();
      previousTarget.dispose(); target.dispose();
    }
  });

  await check('Warm-up cancellation restores renderer state and disposes the unmounted view', async () => {
    const h = makeHarness();
    const stats = new DevPerformanceStats();
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
    const previousTarget = new THREE.WebGLRenderTarget(2, 2);
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    let finishCompilation;
    const state = makeWarmupRenderer(target, previousTarget, {
      compileAsync: (root) => new Promise((resolve) => {
        finishCompilation = () => { h.at(h.now + 5); resolve(root); };
      }),
    });
    const warmup = new WorldChunkWarmup(state.renderer, scene, camera, () => target, stats, h.recorder, { now: () => h.now, nextFrame: async () => {} });
    const layout = warmupLayout();
    let releases = 0, created = 0;
    const view = new WorldChunkView(layout, () => { releases++; });
    const provider = createLayoutVisualProvider(layout, { build: async () => view }, {
      onPrepare: (candidate, signal) => warmup.prepare(candidate, signal), onCreated: () => { created++; },
    });
    const controller = new AbortController();
    try {
      h.recorder.start();
      const creating = provider.create(controller.signal);
      for (let index = 0; index < 5 && !finishCompilation; index++) await Promise.resolve();
      assert.equal(typeof finishCompilation, 'function');
      const rejection = assert.rejects(creating, { name: 'AbortError' });
      controller.abort(); finishCompilation();
      await rejection;
      assert.equal(releases, 1); assert.equal(created, 0); assert.equal(view.root.children.length, 0);
      assert.equal(state.currentTarget, previousTarget);
      assert.equal(state.cubeFace, 2); assert.equal(state.mipmapLevel, 1);
      h.stop(h.now);
      const complete = h.recorder.createExport().events.find((event) => event.type === 'warmup-complete');
      assert.equal(complete.data.warmup.outcome, 'cancelled');
      assert.equal(complete.data.warmup.errorName, 'AbortError');
    } finally {
      h.recorder.dispose(); view.dispose(); previousTarget.dispose(); target.dispose();
    }
  });

  await check('Provider prefetch starts once and completes with chunk metadata', async () => {
    const h = makeHarness();
    h.recorder.start();
    let finishPrefetch;
    const provider = {
      id: 'area:1', kind: 'area',
      prefetch: () => new Promise((resolve) => { finishPrefetch = resolve; }),
      create: () => ({ root: new THREE.Group() }),
    };
    const streaming = new WorldVisualStreamingManager(new THREE.Scene(), [{ id: 1 }], [], [provider], { prefetchDistance: 1, mountDistance: 1, unmountDistance: 2 }, undefined, undefined, h.recorder);
    h.at(10); streaming.update(1, { x: 0, z: 0 });
    h.at(20); streaming.update(1, { x: 0, z: 0 });
    assert.equal(typeof finishPrefetch, 'function');
    h.at(30); finishPrefetch(); await new Promise(setImmediate);
    h.at(35); streaming.update(1, { x: 0, z: 0 }); await new Promise(setImmediate);
    streaming.dispose();
    h.stop(40);
    const exported = h.recorder.createExport();
    const events = exported.events.filter((event) => event.type === 'prefetch-start' || event.type === 'prefetch-complete');
    assert.deepEqual(events.map((event) => [event.t, event.type, event.data.chunkId, event.data.kind, event.data.outcome]), [
      [10, 'prefetch-start', 'area:1', 'area', undefined],
      [30, 'prefetch-complete', 'area:1', 'area', 'completed'],
    ]);
    assert.equal(events[1].data.errorName, undefined);
    assert.ok(exported.cache.some((sample) => sample.reason === 'event:prefetch-complete' && sample.t === 30));
  });

  await check('Failed provider prefetch records the error and preserves the mount fallback', async () => {
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      const h = makeHarness();
      h.recorder.start();
      const provider = {
        id: 'area:1', kind: 'area',
        prefetch: async () => { throw new Error('offline'); },
        create: () => ({ root: new THREE.Group() }),
      };
      const streaming = new WorldVisualStreamingManager(new THREE.Scene(), [{ id: 1 }], [], [provider], { prefetchDistance: 1, mountDistance: 1, unmountDistance: 2 }, undefined, undefined, h.recorder);
      h.at(5); streaming.update(1, { x: 0, z: 0 });
      h.at(8); await new Promise(setImmediate);
      assert.equal(streaming.areaIsMounted(1), true);
      streaming.dispose();
      h.stop(10);
      const events = h.recorder.createExport().events.filter((event) => event.type === 'prefetch-start' || event.type === 'prefetch-complete');
      assert.deepEqual(events.map((event) => [event.t, event.type, event.data.outcome, event.data.errorName]), [
        [5, 'prefetch-start', undefined, undefined],
        [8, 'prefetch-complete', 'failed', 'Error'],
      ]);
    } finally {
      console.warn = originalWarn;
    }
  });

  await check('Atomic mount and unmount outcomes are recorded', async () => {
    const h = makeHarness();
    h.recorder.start();
    const scene = new THREE.Scene();
    let disposals = 0;
    const provider = (id) => ({
      id, kind: 'area', prefetch: async () => {},
      create: () => ({ root: new THREE.Group(), dispose: () => { disposals++; } }),
    });
    const streaming = new WorldVisualStreamingManager(scene, [{ id: 1 }, { id: 2 }], [], [provider('area:1'), provider('area:2')], { prefetchDistance: 1, mountDistance: 1, unmountDistance: 2 }, undefined, undefined, h.recorder);
    streaming.update(1, { x: 0, z: 0 }); await new Promise(setImmediate);
    assert.equal(streaming.areaIsMounted(1), true);
    streaming.update(2, { x: 0, z: 0 }); await new Promise(setImmediate);
    assert.equal(streaming.areaIsMounted(1), false);
    assert.equal(streaming.areaIsMounted(2), true);
    streaming.dispose();
    h.stop(30);
    const events = h.recorder.createExport().events.filter((event) => event.type === 'atomic-mount' || event.type === 'atomic-unmount');
    assert.ok(events.some((event) => event.type === 'atomic-mount' && event.data.chunkId === 'area:1' && event.data.outcome === 'started'));
    assert.ok(events.some((event) => event.type === 'atomic-mount' && event.data.chunkId === 'area:1' && event.data.outcome === 'mounted'));
    assert.ok(events.some((event) => event.type === 'atomic-unmount' && event.data.chunkId === 'area:1' && event.data.outcome === 'unmounted' && event.data.disposalOutcome === 'disposed'));
    assert.ok(events.some((event) => event.type === 'atomic-unmount' && event.data.chunkId === 'area:2' && event.data.outcome === 'unmounted'));
    assert.equal(disposals, 2);
  });

  await check('Atomic mount cancellation is recorded on abort', async () => {
    const h = makeHarness();
    h.recorder.start();
    const instant = (id) => ({ id, kind: 'area', prefetch: async () => {}, create: () => ({ root: new THREE.Group() }) });
    const pending = {
      id: 'area:2', kind: 'area', prefetch: async () => {},
      create: (signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('Chunk build cancelled', 'AbortError')), { once: true })),
    };
    const streaming = new WorldVisualStreamingManager(new THREE.Scene(), [{ id: 1 }, { id: 2 }], [], [instant('area:1'), pending], { prefetchDistance: 1, mountDistance: 1, unmountDistance: 2 }, undefined, undefined, h.recorder);
    streaming.update(1, { x: 0, z: 0 }); await new Promise(setImmediate);
    streaming.update(2, { x: 0, z: 0 }); await new Promise(setImmediate);
    streaming.update(1, { x: 0, z: 0 }); await new Promise(setImmediate);
    streaming.dispose();
    h.stop(30);
    const events = h.recorder.createExport().events.filter((event) => event.type === 'atomic-mount' && event.data.chunkId === 'area:2');
    assert.ok(events.some((event) => event.data.outcome === 'started'));
    assert.ok(events.some((event) => event.data.outcome === 'cancelled' && event.data.errorName === 'AbortError'));
  });

  await check('Export cancellation, share/download fallbacks, and object-URL revocation are explicit', async () => {
    const h = makeHarness();
    h.recorder.start(); h.frame(0); h.stop(16);
    const globalNames = ['navigator', 'document', 'File'];
    const globals = globalNames.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
    const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    const browser = {
      userAgent: 'iPhone', platform: 'iPhone', maxTouchPoints: 5,
      canShare: () => true,
      share: async () => {
        shareCalls++;
        if (shareBehavior === 'cancel') throw new DOMException('Cancelled', 'AbortError');
        if (shareBehavior === 'fail') throw new Error('Share failed');
      },
    };
    let shareBehavior = 'cancel', shareCalls = 0, anchorClicks = 0, anchorRemovals = 0, revocations = 0, anchorFailure = false;
    const anchor = {
      click: () => { anchorClicks++; if (anchorFailure) throw new Error('Download failed'); },
      remove: () => { anchorRemovals++; },
    };
    const blobs = [];
    class FakeFile extends Blob { constructor(parts, name, options) { super(parts, options); this.name = name; } }
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: browser });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => anchor, body: { append: () => {} } } });
    Object.defineProperty(globalThis, 'File', { configurable: true, value: FakeFile });
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: (blob) => { blobs.push(blob); return `blob:test-${blobs.length}`; } });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => { revocations++; } });
    try {
      assert.equal(await exportPerformanceRecorderLog(h.recorder), 'cancelled');
      assert.equal(shareCalls, 1);
      assert.equal(anchorClicks, 0);
      assert.equal(revocations, 1);
      assert.equal(h.recorder.hasUnsavedRecording, true);
      shareBehavior = 'fail';
      assert.equal(await exportPerformanceRecorderLog(h.recorder), 'downloaded');
      assert.equal(shareCalls, 2);
      assert.equal(anchorClicks, 1);
      assert.equal(anchorRemovals, 1);
      assert.equal(revocations, 2);
      browser.userAgent = 'Desktop'; browser.platform = 'Linux'; browser.maxTouchPoints = 0;
      shareBehavior = 'success'; anchorFailure = true;
      assert.equal(await exportPerformanceRecorderLog(h.recorder), 'shared');
      assert.equal(shareCalls, 3);
      assert.equal(anchorClicks, 2);
      assert.equal(anchorRemovals, 2);
      assert.equal(revocations, 3);
      for (const blob of blobs) assert.equal(JSON.parse(await blob.text()).schemaVersion, 2);
    } finally {
      globalNames.forEach((name, index) => { const descriptor = globals[index]; if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name]; });
      if (createDescriptor) Object.defineProperty(URL, 'createObjectURL', createDescriptor); else delete URL.createObjectURL;
      if (revokeDescriptor) Object.defineProperty(URL, 'revokeObjectURL', revokeDescriptor); else delete URL.revokeObjectURL;
    }
  });

  await check('Closed panels remove recorder controls from hit-testing while open buttons keep pointer events', async () => {
    const css = await readFile(new URL('../src/style.css', import.meta.url), 'utf8');
    const closedPanelRule = css.match(/\.modal-panel:not\(\.visible\)\s+\.performance-recorder-controls\s*\{([^}]*)\}/);
    assert.ok(closedPanelRule, 'Missing closed-panel recorder rule');
    assert.match(closedPanelRule[1], /display:\s*none/);
    assert.match(css, /\.performance-recorder-actions button\s*\{[^}]*pointer-events:\s*auto/);
  });

  await check('Dev-only markup and control projections cover no-data, recording, and stopped states', () => {
    assert.equal(performanceRecorderControlsMarkup(false).includes('performance-log-start'), false);
    const markup = performanceRecorderControlsMarkup(true);
    assert.ok(markup.includes('performance-log-start'));
    assert.ok(markup.includes('performance-log-export'));
    assert.ok(markup.includes('performance-log-status'));
    assert.ok(markup.includes('disabled'));
    const h = makeHarness();
    assert.deepEqual(performanceRecorderControlState(h.recorder.status), { startLabel: 'Start performance log', exportDisabled: true, status: 'Ready · no samples' });
    h.recorder.start();
    assert.deepEqual(performanceRecorderControlState(h.recorder.status), { startLabel: 'Stop performance log', exportDisabled: true, status: 'Recording · 0 s · 0 frames' });
    h.frame(0); h.stop(16);
    assert.deepEqual(performanceRecorderControlState(h.recorder.status), { startLabel: 'Start performance log', exportDisabled: false, status: 'Stopped · 0 s · 1 frames' });
  });
} finally {
  await vite.close();
}
console.log(`Performance-recorder regressions: ${passed} passed.`);
