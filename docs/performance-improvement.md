# Performance Improvement — Area Streaming & Frame Pacing

## Problem Statement

On mobile devices, the game exhibits very low FPS or short freezes at specific events:

- **When approaching an area boundary** and the neighbor area's visuals are mounted/spawned.

The area streaming system (`WorldVisualStreamingManager`) was designed to keep memory
bounded by mounting only nearby chunks. The architecture is sound, but the **mount cost
is paid synchronously in a single frame**, causing visible hitches. Additionally, several
per-frame and per-toggle costs compound the problem.

Reference comparison: Devour Idle RPG (Unity) keeps its entire 14-area map loaded at all
times. Unity pays scene construction cost once behind a loading screen, then uses static
batching + occlusion culling for near-zero runtime cost. Our Three.js streaming approach
is correct for mobile memory constraints — the problem is *how* mounting is executed, not
*that* it exists.

---

## Current Architecture

### World Composition

| Chunk | Kind | Playable | Visual | Spawns | Approx scatter instances |
|-------|------|----------|--------|--------|--------------------------|
| A01 Greenhaven | area | 72×72m | 84×84m | 29 | ~571 (190 trees, 210 bushes, 85 flowers, 52 mushrooms, 34 rocks) |
| A02 Highwood | area | 144×48m | 156×60m | 29 | ~400+ |
| A03 Fallen Keep | area | 72×72m | 84×84m | 43 | ~300+ |
| A04 Burned Forest | area | 144×48m | 156×60m | 30 | ~200+ |
| 5 transitions | transition | — | 84×12m each | 0 | bridges, gates, rift banks |

**Total:** 4 areas + 5 transitions = 9 visual chunks, 131 enemy spawns.

### Asset Inventory

- **116 GLB models** in `public/assets/world/shared/models/` totaling **~40 MB**
- **8 terrain textures** in `public/assets/world/shared/textures/` totaling **~8 MB**
- Largest single assets:
  | Asset | Size |
  |-------|------|
  | `woodland-bridge.glb` | 8.5 MB |
  | `nature-tree-common-1.glb` | 2.8 MB |
  | `greenhaven-landscape.glb` | 2.8 MB |
  | `highwood-landscape.glb` | 2.7 MB |
  | `nature-tree-common-3.glb` | 2.6 MB |
- Asset cache budget: **64 MB** (`balance.json` → `visualStreaming.assetCacheBudgetMiB`)

### Streaming Thresholds (`src/data/balance.json`)

```json
"visualStreaming": {
  "assetCacheBudgetMiB": 64,
  "destinationPrefetchMeters": 35,
  "destinationMountMeters": 20,
  "destinationUnmountMeters": 30,
  "enemyActivateMeters": 46,
  "enemyDeactivateMeters": 54
}
```

### Key Files

| File | Role |
|------|------|
| `src/rendering/environment/WorldVisualStreamingManager.ts` | Chunk residency state machine (mount/unmount/prefetch/evict) |
| `src/rendering/environment/LayoutVisualProvider.ts` | Adapts `WorldBuilder` to the `VisualChunkProvider` interface |
| `src/rendering/environment/WorldBuilder.ts` | Builds a `WorldChunkView` from a `WorldLayout` (terrain + props + scatters + dressing batching) |
| `src/rendering/environment/WorldAssetLibrary.ts` | GLB/texture cache with LRU eviction and ref-counted retain/release |
| `src/rendering/environment/WorldGeometry.ts` | Procedural terrain/road/surface mesh generation |
| `src/rendering/environment/WorldDressingInstances.ts` | Batches scatter props into `InstancedMesh` |
| `src/rendering/presenters/SpawnPresentation.ts` | Per-enemy view lifecycle (create/destroy `EnemyView` on proximity toggle) |
| `src/rendering/EnemyView.ts` | Enemy visual: `AnimatedHumanoidView` subclass with skeleton clone + `AnimationMixer` |
| `src/rendering/AnimatedHumanoidView.ts` | Base class: loads model + shared `UAL1_Standard.glb` animations, manages mixers |
| `src/rendering/PostStack.ts` | EffectComposer: RenderPass → UnrealBloomPass → Grade/Vignette → OutputPass |
| `src/game/Game.ts` | Composition root; frame loop calls `visualStreaming.update()` and `syncEnemyPresentations()` every frame |
| `src/data/balance.json` | All tuning constants |

---

## Root Cause Analysis

### RC-1: Mount-time CPU spike (primary culprit)

When a neighbor chunk mounts, `WorldBuilder.build()` (`WorldBuilder.ts:85-137`) executes
a large burst of **synchronous main-thread work** within a single frame:

```
build()
├── await prefetch()                          ← network + GLB parse (async, OK)
├── createWorldTerrain()                      ← SYNC: procedural grid generation
│     meadow: 112×112 divisions ≈ 25K triangles
│     axisSamples(): Set operations + sort per axis for cutout boundaries
│     computeVertexNormals() over all vertices
├── Promise.all(layout.props.map(createPlacement))     ← SYNC burst: all props at once
│     each: cloneSkinned() + fitModelToFootprint() + material.needsUpdate = true
├── Promise.all(scatters.flatMap(expandWorldScatter).map(createPlacement))
│     A01 alone: ~571 cloneSkinned() calls fired simultaneously
├── batchWorldDressing(landmarks)             ← SYNC: traverse + merge into InstancedMesh
└── batchWorldDressing(scatter)               ← SYNC: same
```

On a phone SoC, cloning ~500 skinned hierarchies + computing ~25K terrain vertices +
merging geometries in one frame can take **200–500 ms** → the freeze the user sees.

### RC-2: No build cache — remounting rebuilds from scratch

`WorldChunkView.dispose()` (`WorldBuilder.ts:55-73`) destroys all geometries and
materials. `WorldVisualStreamingManager.unmount()` (`WorldVisualStreamingManager.ts:117-127`)
calls `dispose()`. When the hero walks back and forth across a boundary, the same chunk
is **fully rebuilt** each time — terrain generation, skinning clones, dressing batches,
everything. There is no "keep the built scene graph, just toggle visibility" path.

### RC-3: Asset cache thrashing

`WorldAssetLibrary.trim()` (`WorldAssetLibrary.ts:56-64`) evicts least-recently-used
entries when over the 64 MB budget. With single GLBs up to 8.5 MB, walking back and
forth across a gate can evict and re-download/re-parse the same assets repeatedly.
GLB parsing (especially with meshopt decompression) is also main-thread work.

### RC-4: Enemy presentation churn every frame

`syncEnemyPresentations()` (`Game.ts:203-210`) runs **every frame** inside the render
loop. For each of the 131 spawns it calls `entity.setPresentationActive()`. When the
active state flips, `SpawnPresentation.setPresentationActive()`
(`SpawnPresentation.ts:52-75`):

- **On activate:** constructs a new `EnemyView` → `AnimatedHumanoidView` constructor
  creates a procedural fallback, then async loads a GLTF model + the shared
  `UAL1_Standard.glb` animation set, clones the skeleton, creates an `AnimationMixer`,
  builds limb-layer mixers (2 additional `AnimationMixer` instances per enemy).
- **On deactivate:** calls `enemyView.dispose()` which stops all actions, uncaches
  the mixer root, disposes cloned skeletons, and clears everything.

With activate=46m / deactivate=54m hysteresis, enemies near the threshold flicker in
and out as the hero moves. Each toggle costs skeleton clones + 3 `AnimationMixer`
constructions + animation clip parsing.

### RC-5: Post-processing overhead (Phase 1 addition)

`PostStack` (`PostStack.ts`) runs `UnrealBloomPass` at full resolution with 4× MSAA
HalfFloat render targets. Bloom alone does ~10 blur passes at full screen resolution.
On mobile GPUs this is significant — combined with a mount spike, the frame budget is
blown twice in the same frame.

### RC-6: Terrain over-tessellation

Meadow terrain uses 112×112 divisions (`WorldGeometry.ts:56-57`). For a mostly-flat
ground plane with a tiling texture, this is 3–5× more triangles than needed. The
cutout-aware `axisSamples()` also does `Set` operations and sorting per build.

---

## Proposals

Proposals are ordered by impact/effort ratio. P1–P3 address the primary freeze cause.
P4–P7 are secondary optimizations. All proposals preserve the existing architecture:
streaming stays, gameplay/collision remain renderer-independent, no save schema changes.

---

### P1 — Amortize chunk building across frames

**Impact:** High | **Effort:** Moderate | **Addresses:** RC-1

#### Problem

`WorldBuilder.build()` does all CPU work in one synchronous burst. The `await` points
only yield for network I/O (prefetch), not for CPU work (terrain gen, skinning clones,
dressing batching).

#### Specification

Restructure `WorldBuilder.build()` to yield to the event loop between phases and batch
placement creation, so no single frame exceeds ~8 ms of build work.

**File:** `src/rendering/environment/WorldBuilder.ts`

1. Add a `nextFrame()` helper that resolves on the next `requestAnimationFrame`.
2. Add a `buildPlacementsBatched()` private method that processes placements in
   configurable batch sizes (default 20), yielding between batches.
3. Restructure `build()` to:
   - `await this.prefetch(layout)` (unchanged — network-bound)
   - `await nextFrame()` — yield before CPU-heavy terrain work
   - Build terrain synchronously (single chunk of work, ~2-5 ms)
   - `await nextFrame()` — yield before props
   - Build props via `buildPlacementsBatched(layout.props, 20)`
   - Build scatters via `buildPlacementsBatched(expandedScatters, 30)` (larger batch
     since scatters are simpler instances)
   - `await nextFrame()` — yield before dressing batching
   - Run `batchWorldDressing()` (single pass, relatively fast)
   - Handle transition gate logic (unchanged)

```typescript
function nextFrame(): Promise<void> {
  return new Promise(resolve => requestAnimationFrame(() => resolve()));
}

// In WorldBuilder:
private async buildPlacementsBatched(
  layout: AnyWorldLayout,
  placements: readonly WorldPropPlacement[],
  mode: WorldBuildMode,
  batchSize: number,
): Promise<THREE.Object3D[]> {
  const results: THREE.Object3D[] = [];
  for (let i = 0; i < placements.length; i += batchSize) {
    const batch = placements.slice(i, i + batchSize);
    const built = await Promise.all(batch.map(p => this.createPlacement(layout, p, mode)));
    results.push(...built);
    if (i + batchSize < placements.length) await nextFrame();
  }
  return results;
}
```

4. Add a `buildBatchSize` option to `WorldBuilder` constructor (default: props=20,
   scatters=30). These should be tunable via `balance.json` under a new
   `visualStreaming.buildBatchSizes` key.

#### Acceptance Criteria

- [ ] No single frame during chunk mount exceeds 16 ms of build-related CPU work
      (measureable via dev renderer stats / Performance panel)
- [ ] Chunk appears progressively over 5–15 frames instead of one freeze
- [ ] `npm run build` stays clean
- [ ] Visual result is identical (same props, same positions, same batching)
- [ ] Gate/transition logic still works correctly
- [ ] Delayed-load race conditions still handled (re-check `wanted` after each yield)

#### Risks & Mitigations

- **Risk:** Chunk is partially built when hero moves away mid-build.
  **Mitigation:** The existing `mount()` in `WorldVisualStreamingManager` already
  re-checks `chunk.wanted` after `provider.create()` resolves. The batched build
  must also check a cancellation signal between batches. Add an `AbortSignal` or
  generation check passed through from the streaming manager.
- **Risk:** `requestAnimationFrame` doesn't fire when tab is hidden.
  **Mitigation:** Use `setTimeout(0)` as fallback, or check `document.hidden` and
  resolve immediately.

---

### P2 — Cache built chunks; toggle visibility instead of dispose/rebuild

**Impact:** High | **Effort:** Low | **Addresses:** RC-2

#### Problem

Walking back and forth across a boundary destroys and fully rebuilds the same chunk.
The second crossing re-pays the entire build cost.

#### Specification

Add a "cold cache" tier to `WorldVisualStreamingManager`. When a chunk is unmounted,
park its built `VisualChunkInstance` instead of disposing it. On remount, re-add the
cached instance to the scene. Only fully dispose when the cold cache exceeds its
capacity (LRU eviction).

**File:** `src/rendering/environment/WorldVisualStreamingManager.ts`

1. Add a `coldChunks` `Map<string, ColdChunkRecord>` where `ColdChunkRecord` holds
   the parked `VisualChunkInstance` and a `lastUsed` serial for LRU ordering.
2. Add a `coldCacheCapacity` constructor parameter (default: 2, tunable via
   `balance.json` → `visualStreaming.coldCacheChunks`).
3. Modify `unmount()` to park instead of dispose:
   ```typescript
   private unmount(chunk: ChunkRecord): void {
     if (!chunk.instance) return;
     const instance = chunk.instance;
     this.onUnmounted?.(instance.root);
     instance.root.removeFromParent();
     // Park in cold cache instead of disposing
     this.parkInColdCache(chunk.provider.id, instance);
     chunk.instance = undefined;
     this.trackMounted(chunk.provider, false);
     // NOTE: do NOT call evictPrefetchIfIdle — the cold chunk still holds asset refs
   }
   ```
4. Modify `mount()` to check cold cache first:
   ```typescript
   private async mount(chunk: ChunkRecord): Promise<void> {
     const cold = this.coldChunks.get(chunk.provider.id);
     if (cold) {
       this.coldChunks.delete(chunk.provider.id);
       chunk.instance = cold.instance;
       this.scene.add(cold.instance.root);
       this.onMounted?.(cold.instance.root);
       this.trackMounted(chunk.provider, true);
       return;
     }
     // ... existing create path ...
   }
   ```
5. Implement `parkInColdCache()` with LRU eviction:
   ```typescript
   private parkInColdCache(id: string, instance: VisualChunkInstance): void {
     // Evict LRU if at capacity
     while (this.coldChunks.size >= this.coldCacheCapacity) {
       const lruId = [...this.coldChunks.entries()]
         .sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0]?.[0];
       if (!lruId) break;
       const evicted = this.coldChunks.get(lruId)!;
       this.coldChunks.delete(lruId);
       evicted.instance.dispose?.();
     }
     this.coldChunks.set(id, { instance, lastUsed: ++this.serial });
   }
   ```
6. Update `dispose()` to also dispose all cold-cached chunks.
7. Update `snapshot` to include `coldIds` for dev stats visibility.
8. The `LayoutVisualProvider` `dispose` closure calls `view.dispose()` which calls
   `releaseAssets()`. When parking, we must **not** release assets. This requires
   a change to `LayoutVisualProvider`: the returned `VisualChunkInstance` needs a
   `park()` method that removes from scene without disposing, and a separate
   `dispose()` for final cleanup.

**File:** `src/rendering/environment/LayoutVisualProvider.ts`

Add a `park` capability to the returned instance:
```typescript
create: async () => {
  const view = await (await builder).build(layout);
  try { hooks.onCreated?.(view); }
  catch (error) { view.dispose(); throw error; }
  let disposed = false;
  let parked = false;
  return {
    root: view.root,
    park: () => {
      if (disposed || parked) return;
      parked = true;
      view.root.removeFromParent();
      // Assets stay retained; view geometry stays intact
    },
    resume: () => {
      if (disposed || !parked) return;
      parked = false;
      // Caller re-adds root to scene
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      try { hooks.onDisposed?.(view); } finally { view.dispose(); }
    },
  };
}
```

The `VisualChunkInstance` type needs `park?` and `resume?` optional methods.

#### Acceptance Criteria

- [ ] Walking back and forth across a boundary does not rebuild the chunk on the
      second and subsequent crossings (verify via dev stats: build count stays flat)
- [ ] Cold cache never exceeds `coldCacheChunks` entries
- [ ] LRU eviction properly disposes the oldest cold chunk
- [ ] Asset ref-counting remains correct (parked chunks still hold their retains)
- [ ] `npm run build` stays clean
- [ ] Dev renderer stats show cold chunk count
- [ ] Memory usage stays bounded (cold chunks + mounted chunks ≤ acceptable threshold)

#### Risks & Mitigations

- **Risk:** Cold-cached chunks hold GPU memory (geometries, textures).
  **Mitigation:** Default capacity of 2 is conservative. The largest chunks are
  transitions (small). Area chunks are larger but 2 cold areas + 1-2 mounted is
  still well within mobile budget. Tunable via `balance.json`.
- **Risk:** `StreamedGlbVisualProvider` doesn't have park/resume — its instances
  are tied to a loaded GLTF package.
  **Mitigation:** Make `park`/`resume` optional on `VisualChunkInstance`. Providers
  that don't implement them fall back to the existing dispose/recreate path.
  `LayoutVisualProvider` implements them; `StreamedGlbVisualProvider` does not
  (yet — future work).

---

### P3 — Pre-warm enemy views; stop per-frame create/destroy

**Impact:** High | **Effort:** Low | **Addresses:** RC-4

#### Problem

`SpawnPresentation.setPresentationActive()` creates a new `EnemyView` (with 3
`AnimationMixer` instances, skeleton clones, async GLTF loads) every time an enemy
crosses the activation threshold, and destroys it on deactivate. This happens every
frame for enemies near the threshold.

#### Specification

Change `SpawnPresentation` to create the `EnemyView`/`CrystalView` **once** (lazily
on first activation) and then toggle visibility via `root.visible` instead of
adding/removing from the scene and disposing.

Additionally, throttle `syncEnemyPresentations()` from every-frame to ~5 Hz.

**File:** `src/rendering/presenters/SpawnPresentation.ts`

1. Restructure `setPresentationActive()` to create views once and toggle visibility:
   ```typescript
   private viewsCreated = false;

   private ensureViewsCreated(): void {
     if (this.viewsCreated) return;
     this.viewsCreated = true;
     this.enemyView = this.def.tier === 'crystal' ? null : new EnemyView(this.def.tier, this.config.color);
     this.crystalView = this.def.tier === 'crystal' ? new CrystalView(this.config.color, this.def.areaId) : null;
     this.root.add(this.enemyView?.root ?? this.crystalView!.root, makeTierRing(this.config.color));
     this.context.scene.add(this.root);
     this.context.host.append(this.targetUi);
   }

   setPresentationActive(active: boolean): void {
     if (active === this.presentationActive) return;
     this.presentationActive = active;
     if (active) {
       this.ensureViewsCreated();
       this.syncTransform();
       this.renderHealth();
     }
     this.syncAreaVisibility();
   }
   ```

2. Update `syncAreaVisibility()` to control `root.visible` (already does) and
   `targetUi` visibility (already does). The key change: **never remove `root` from
   the scene or dispose views** except in `dispose()`.

3. Update `dispose()` to properly clean up the persistent views:
   ```typescript
   dispose(): void {
     this.presentationActive = false;
     this.enemyView?.dispose();
     this.crystalView?.dispose();
     this.root.removeFromParent();
     this.root.clear();
     this.targetUi.remove();
     this.enemyView = null;
     this.crystalView = null;
   }
   ```

4. Update `updateView()` to skip animation updates when not visible:
   ```typescript
   updateView(dt: number): void {
     if (!this.root.visible) return;  // skip entirely when not presented
     this.crystalView?.update(dt);
     if (this.deathPresentationRemaining > 0) {
       this.deathPresentationRemaining = Math.max(0, this.deathPresentationRemaining - dt);
       if (this.deathPresentationRemaining === 0) this.syncAreaVisibility();
     }
     this.enemyView?.update(dt, this.state.moving, this.presentationActive && (this.alive || this.deathPresentationRemaining > 0));
   }
   ```

**File:** `src/game/Game.ts`

5. Throttle `syncEnemyPresentations()` to ~5 Hz by adding an accumulator:
   ```typescript
   let enemySyncAccumulator = 0;
   const ENEMY_SYNC_INTERVAL = 0.2; // 5 Hz

   // In frame():
   enemySyncAccumulator += dt;
   if (enemySyncAccumulator >= ENEMY_SYNC_INTERVAL) {
     enemySyncAccumulator = 0;
     syncEnemyPresentations();
   }
   ```

6. Add `enemySyncIntervalHz` to `balance.json` → `visualStreaming` (default: 5).

#### Acceptance Criteria

- [ ] `EnemyView` instances are created at most once per `SpawnPresentation`
      (verify via dev stats: mixer count only grows on first activation, never shrinks)
- [ ] No skeleton clone or `AnimationMixer` construction during gameplay after warmup
- [ ] Enemy visibility toggling is visually identical (same hysteresis distances)
- [ ] `syncEnemyPresentations()` runs at ~5 Hz instead of 60 Hz
- [ ] Dead enemy death animations still play correctly (deathPresentationRemaining)
- [ ] `npm run build` stays clean
- [ ] Dev stats show stable mixer count during boundary crossing

#### Risks & Mitigations

- **Risk:** All 131 `EnemyView` instances eventually get created (one per spawn),
  each holding skeleton + mixer memory even when not visible.
  **Mitigation:** This is the intended tradeoff — memory per enemy view is small
  (~100-500 KB for skeleton + mixer state). 131 × 300 KB ≈ 40 MB worst case, but
  in practice only enemies in unlocked/visited areas get created. The `root.visible`
  flag means invisible enemies cost zero draw calls and zero animation updates.
  If memory becomes a concern, a future LRU pool can be added.
- **Risk:** Enemies in non-mounted areas still have their `root` in the scene graph.
  **Mitigation:** `syncAreaVisibility()` already sets `root.visible = false` when
  the area is not mounted. Three.js skips invisible objects in the render list.
  The scene graph traversal cost for ~131 invisible groups is negligible.

---

### P4 — Reduce terrain tessellation

**Impact:** Moderate | **Effort:** Trivial | **Addresses:** RC-6

#### Problem

Meadow terrain uses 112×112 divisions (~25K triangles) for a mostly-flat ground
plane with a tiling texture.

#### Specification

**File:** `src/rendering/environment/WorldGeometry.ts`

Reduce meadow divisions from 112 to 48, and non-meadow from 28/20 to 20/16:

```typescript
// Before (lines 56-57):
const xDivisions = Math.max(1, Math.round((meadow ? 112 : 28) * terrainSize.width / layout.visualSize.width));
const zDivisions = Math.max(1, Math.round((meadow ? 112 : 20) * terrainSize.depth / layout.visualSize.depth));

// After:
const xDivisions = Math.max(1, Math.round((meadow ? 48 : 20) * terrainSize.width / layout.visualSize.width));
const zDivisions = Math.max(1, Math.round((meadow ? 48 : 16) * terrainSize.depth / layout.visualSize.depth));
```

Add these as tunable values in `balance.json` → `visualStreaming.terrainDivisions`:
```json
"terrainDivisions": { "meadow": 48, "default": 20 }
```

#### Acceptance Criteria

- [ ] Meadow terrain triangle count reduced from ~25K to ~4.6K
- [ ] Visual quality is acceptable (no visible faceting on slopes, cutout edges
      still align correctly)
- [ ] Terrain build time proportionally reduced
- [ ] `npm run build` stays clean
- [ ] Screenshot comparison before/after shows no unacceptable visual regression

#### Risks & Mitigations

- **Risk:** Visible faceting on terrain slopes (Greenhaven has gentle height
  variation via `greenhavenGroundHeight()`).
  **Mitigation:** 48×48 over 84m = ~1.75m per quad. The height function is smooth
  and low-amplitude. If faceting is visible, bump to 64. The cutout boundary
  sampling in `axisSamples()` ensures cutout edges still get exact vertex placement
  regardless of base division count.

---

### P5 — Increase prefetch/mount distances

**Impact:** Moderate | **Effort:** Trivial (config-only) | **Addresses:** RC-1 (mitigation)

#### Problem

Current thresholds (prefetch=35m, mount=20m) give only ~4.6 seconds of warning at
hero speed 7.6 m/s. Combined with P1's amortized building, more lead time means more
frames available to spread the build cost.

#### Specification

**File:** `src/data/balance.json`

```json
"visualStreaming": {
  "destinationPrefetchMeters": 50,
  "destinationMountMeters": 30,
  "destinationUnmountMeters": 40,
  "enemyActivateMeters": 46,
  "enemyDeactivateMeters": 54
}
```

#### Acceptance Criteria

- [ ] Neighbor chunk begins building earlier (visible in dev stats `loading` field)
- [ ] No pop-in visible when crossing boundaries
- [ ] Memory impact is acceptable (one extra area chunk mounted for longer)
- [ ] Hysteresis gap (mount=30, unmount=40) prevents flickering at the boundary

#### Risks & Mitigations

- **Risk:** More chunks mounted simultaneously → higher memory.
  **Mitigation:** At most 2 areas + incident transitions are mounted at once with
  these thresholds. Combined with P2's cold cache (capacity 2), total resident
  chunks stay bounded at ~4-5.

---

### P6 — Reduce bloom resolution on mobile

**Impact:** Moderate | **Effort:** Low | **Addresses:** RC-5

#### Problem

`UnrealBloomPass` runs at full resolution with ~10 blur passes. On mobile GPUs this
is a significant per-frame cost that compounds with mount spikes.

#### Specification

**File:** `src/rendering/PostStack.ts`

Render the bloom pass at half resolution. The bloom is a subtle atmospheric effect
(strength 0.3–0.5, threshold 0.85) — half resolution is visually indistinguishable
for this use case.

```typescript
setSize(width: number, height: number, pixelRatio: number): void {
  this.composer.setPixelRatio(pixelRatio);
  this.composer.setSize(width, height);
  // Bloom at half resolution — visually identical for subtle atmospheric bloom,
  // ~4× cheaper on fill-rate-bound mobile GPUs.
  const bloomScale = 0.5;
  this.bloomPass.setSize(
    Math.max(1, Math.floor(width * pixelRatio * bloomScale)),
    Math.max(1, Math.floor(height * pixelRatio * bloomScale)),
  );
}
```

Note: `UnrealBloomPass.setSize()` is called internally by `composer.setSize()`.
We override it after the composer call to use our reduced resolution. We may need
to prevent the composer from resetting it — check if `EffectComposer.setSize()`
calls `pass.setSize()` on all passes (it does). The override after the composer
call handles this correctly since we call `bloomPass.setSize()` last.

Add `bloomResolutionScale` to `balance.json` → `visualStreaming` (default: 0.5).

#### Acceptance Criteria

- [ ] Bloom pass renders at half the screen resolution
- [ ] Visual difference is imperceptible for the subtle bloom settings used
- [ ] FPS improvement measurable on mobile device (or emulated CPU throttling)
- [ ] `npm run build` stays clean
- [ ] Reduced quality mode (bloom disabled) is unaffected

#### Risks & Mitigations

- **Risk:** `EffectComposer.setSize()` calls `setSize()` on all passes, overriding
  our custom bloom size.
  **Mitigation:** Call `bloomPass.setSize()` *after* `composer.setSize()` in our
  `setSize()` method. This is the last call, so our values win.

---

### P7 — Raise asset cache budget

**Impact:** Low-Moderate | **Effort:** Trivial (config-only) | **Addresses:** RC-3

#### Problem

64 MB cache budget is tight when single GLBs are up to 8.5 MB. LRU eviction can
thrash when walking back and forth across boundaries.

#### Specification

**File:** `src/data/balance.json`

```json
"assetCacheBudgetMiB": 96
```

#### Acceptance Criteria

- [ ] Fewer cache evictions during typical play sessions (visible in dev stats
      `unused` bytes field)
- [ ] Total memory usage stays within mobile budget (<500 MB total payload per
      `AGENTS.md`)
- [ ] Walking back and forth across a boundary does not re-download assets

#### Risks & Mitigations

- **Risk:** Higher memory usage on constrained devices.
  **Mitigation:** 96 MB is still well within the <500 MB payload budget. The cache
  only grows as assets are actually requested — it doesn't pre-allocate. Devices
  that never visit certain areas never load their assets.

---

## Implementation Order

Phases are ordered so each builds on the previous and delivers independent value:

### Phase 1: Quick wins (config + trivial code)
- **P4** — Reduce terrain tessellation (`WorldGeometry.ts` + `balance.json`)
- **P5** — Increase prefetch/mount distances (`balance.json`)
- **P7** — Raise asset cache budget (`balance.json`)

### Phase 2: Eliminate per-frame churn
- **P3** — Pre-warm enemy views + throttle sync (`SpawnPresentation.ts` + `Game.ts` + `balance.json`)

### Phase 3: Fix the mount spike
- **P1** — Amortize chunk building across frames (`WorldBuilder.ts` + `LayoutVisualProvider.ts` + `balance.json`)
- **P2** — Cold cache for built chunks (`WorldVisualStreamingManager.ts` + `LayoutVisualProvider.ts` + `balance.json`)

### Phase 4: Rendering cost reduction
- **P6** — Half-resolution bloom (`PostStack.ts` + `balance.json`)

Each phase should be a separate PR with a `package.json` version bump per `AGENTS.md`.

---

## Balance Schema Additions

All new tunables go in `src/data/balance.json` under `visualStreaming`:

```json
"visualStreaming": {
  "assetCacheBudgetMiB": 96,
  "destinationPrefetchMeters": 50,
  "destinationMountMeters": 30,
  "destinationUnmountMeters": 40,
  "enemyActivateMeters": 46,
  "enemyDeactivateMeters": 54,
  "enemySyncIntervalHz": 5,
  "coldCacheChunks": 2,
  "buildBatchSizes": { "props": 20, "scatters": 30 },
  "terrainDivisions": { "meadow": 48, "default": 20 },
  "bloomResolutionScale": 0.5
}
```

The `VISUAL_STREAMING` const in `src/config.ts` must be extended to expose these
new values.

---

## Verification Plan

### Automated
- [ ] `npm run build` (tsc --noEmit + Vite) stays clean after each phase
- [ ] `npm run validate:release` passes

### Manual (desktop + mobile viewport 390×844)
- [ ] Walk back and forth across the A01→A02 boundary 5 times; no freezes after
      the first crossing (P2 cold cache verification)
- [ ] Walk slowly toward a boundary; chunk builds progressively without frame drops
      (P1 amortization verification)
- [ ] Stand near an enemy at the activation threshold; no flickering or frame drops
      as it toggles (P3 verification)
- [ ] Dev renderer stats (`showStats` toggled on): monitor FPS, draw calls,
      triangles, mixer count, geometries, textures, and `loading` field during
      boundary crossing
- [ ] Test in both Full and Reduced quality modes
- [ ] Test WebGL context loss and recovery
- [ ] Test background/foreground transitions

### Real device
- [ ] Profile on a constrained mobile device (iPhone 12 or equivalent)
- [ ] Record FPS during boundary crossing before and after each phase
- [ ] Document results in `1-graphics.md` per project convention

---

## Non-Goals

- No engine migration (stay on Three.js)
- No streaming architecture redesign (keep chunk-based residency)
- No gameplay rule changes
- No save schema changes
- No collision system changes
- No new asset pipeline (GLB authoring unchanged)
- `StreamedGlbVisualProvider` park/resume support (future work, not needed for
  current `LayoutVisualProvider`-based chunks)
