# Performance Improvement — Area Streaming & Frame Pacing

## Revision Baseline

This revision incorporates [PR #91 — Reduce combat and respawn presentation spikes](https://github.com/ThibaultRT/Infuse-evergrowth/pull/91),
merged as `1f2f717` and released as version `0.92.2`. It supersedes the earlier
version of this document, whose enemy-presentation proposal predated that PR.

The findings below are code-derived hypotheses, not real-device profiling results.
PR #91 explicitly left before/after frame-pacing measurements on the minimum iPhone
target as follow-up work. Device traces remain the acceptance gate for the conditional
proposals in this document.

## Problem Statement

On mobile devices, the game exhibits very low FPS or short freezes at specific events:

- **When approaching an area boundary** and the neighbor area's visuals are mounted/spawned.

The area streaming system (`WorldVisualStreamingManager`) was designed to keep memory
bounded by mounting only nearby chunks. The architecture is sound, but the **chunk
construction cost is not yet amortized or cached**, so mounting can still concentrate
substantial CPU work into a small number of frames.

PR #91 already reduced combat, respawn, HUD, and DOM presentation spikes. It did not
change world-chunk construction, chunk remounting, terrain generation, the world asset
cache, or post-processing. Those remain the primary scope of this document.

Reference comparison: Devour Idle RPG (Unity) keeps its entire 14-area map loaded at all
times. Unity pays scene construction cost once behind a loading screen, then uses static
batching + occlusion culling for near-zero runtime cost. Our Three.js streaming approach
is appropriate for mobile memory constraints — the problem is *how* mounting is executed,
not *that* it exists.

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

### Streaming Thresholds (`src/data/balance.json:146-154`)

```json
"visualStreaming": {
  "assetCacheBudgetMiB": 64,
  "destinationPrefetchMeters": 35,
  "destinationMountMeters": 20,
  "destinationUnmountMeters": 30,
  "enemyActivateMeters": 46,
  "enemyDeactivateMeters": 54,
  "enemyActivationBudgetPerFrame": 2
}
```

`enemyActivationBudgetPerFrame` was added by PR #91 and is part of the existing
baseline, not a new proposal.

### Key Files

| File | Role |
|------|------|
| `src/rendering/environment/WorldVisualStreamingManager.ts` | Chunk residency state machine (mount/unmount/prefetch/evict) |
| `src/rendering/environment/LayoutVisualProvider.ts` | Adapts `WorldBuilder` to the `VisualChunkProvider` interface |
| `src/rendering/environment/WorldBuilder.ts` | Builds a `WorldChunkView` from a `WorldLayout` (terrain + props + scatters + dressing batching) |
| `src/rendering/environment/WorldAssetLibrary.ts` | GLB/texture cache with LRU eviction and ref-counted retain/release |
| `src/rendering/environment/WorldGeometry.ts` | Procedural terrain/road/surface mesh generation |
| `src/rendering/environment/WorldDressingInstances.ts` | Batches scatter props into `InstancedMesh` |
| `src/rendering/presenters/SpawnPresentation.ts` | Per-enemy view lifecycle; constructs views on activation and disposes them on deactivation |
| `src/rendering/EnemyView.ts` | Enemy visual: `AnimatedHumanoidView` subclass with skeleton clone + `AnimationMixer` |
| `src/rendering/AnimatedHumanoidView.ts` | Base class: loads model + shared `UAL1_Standard.glb` animations, manages mixers |
| `src/rendering/PostStack.ts` | EffectComposer: RenderPass → UnrealBloomPass → Grade/Vignette → OutputPass |
| `src/game/Game.ts` | Composition root; update order, proximity activation budget, and per-frame presentation calls |
| `src/rendering/EffectManager.ts` | Pooled combat/resurrection/gate effects, updated by PR #91 |
| `src/rendering/WorldUiManager.ts` | World-space DOM projection with unchanged-write avoidance, updated by PR #91 |
| `src/rendering/presenters/RespawnIndicators.ts` | Respawn UI throttled to 250 ms with cached writes, updated by PR #91 |
| `src/systems/HudProjection.ts` | Lightweight HUD projection separate from full progression snapshots, added by PR #91 |
| `src/data/balance.json` | All tuning constants |

### Already Implemented by PR #91 — Do Not Reimplement

- Proximity activation is limited to **2 spawns per frame**, nearest first
  (`src/game/Game.ts:204-217`). Deactivation remains immediate.
- Damage and defeat can activate a nearby presentation on demand through
  `ensurePresentationActive()` (`SpawnPresentation.ts:110-130`), preserving immediate
  combat feedback outside the proximity budget.
- Inactive spawns skip loot/health DOM rendering and transform synchronization.
- World UI and target visibility writes avoid unchanged DOM mutations.
- Combat-effect meshes, materials, and shared geometries are pooled.
- Respawn indicators update at 250 ms intervals and cache countdown/progress writes.
- Closed progression panels no longer build full progression snapshots on every kill;
  the HUD uses a lightweight projection.
- Mass debug respawns coalesce persistence into one write, and no-op respawn resets
  no longer save.

These changes are regression constraints for every proposal below.

---

## Root Cause Analysis

### RC-1: Mount-time CPU concentration (primary unaddressed culprit)

When a neighbor chunk mounts, `WorldBuilder.build()` (`WorldBuilder.ts:88-144`) performs
terrain generation, placement construction, and dressing batching before the streaming
manager adds the completed root to the scene.

```
build()
├── await prefetch()                          ← network waits yield; decode/parse may still use main thread
├── createWorldTerrain()                      ← procedural grid generation
│     meadow: 112×112 base divisions ≈ 25K triangles before cutout samples
│     axisSamples(): Set operations + sort per axis for cutout boundaries
│     computeVertexNormals() over generated vertices
├── Promise.all(layout.props.map(createPlacement))     ← all props started together
│     each: hierarchy clone + footprint fitting + material updates as applicable
├── Promise.all(scatters.flatMap(expandWorldScatter).map(createPlacement))
│     A01 alone: ~571 placement constructions started together
├── batchWorldDressing(landmarks)             ← traverse + merge into InstancedMesh
└── batchWorldDressing(scatter)               ← same
```

Resolved asset promises do not make the subsequent CPU work free: hierarchy cloning,
geometry processing, material updates, and dressing batching still run on the main
thread. Most world props are static hierarchies, not skinned characters. The reported
freeze is consistent with this concentration of work, but its actual duration must be
measured on the target device rather than assumed.

### RC-2: No build cache — remounting rebuilds from scratch

`WorldChunkView.dispose()` (`WorldBuilder.ts:51-67`) destroys owned geometries and
materials and releases assets. `WorldVisualStreamingManager.unmount()`
(`WorldVisualStreamingManager.ts:114-123`) calls that disposal. When the hero walks back
and forth across a boundary, the same chunk is **fully rebuilt** on each remount.
There is no "keep the built scene graph, just detach/reattach it" path.

### RC-3: Asset cache eviction can amplify remount cost

`WorldAssetLibrary.trim()` (`WorldAssetLibrary.ts:48-57`) evicts least-recently-used
entries when over the 64 MB budget. With single GLBs up to 8.5 MB, repeated boundary
crossings can evict assets that are needed again soon. A later mount may then re-request
the file from the network or service-worker cache and repeat decoding, parsing, and GPU
resource creation. The frequency and cost of this behavior require device traces; the
cache budget alone does not prove thrashing.

### RC-4: Residual enemy-view reconstruction after PR #91

PR #91 bounded the normal proximity activation path but did not make enemy views
persistent:

- `syncEnemyPresentations()` still runs every rendered frame and scans all 131 spawn
  presentations (`Game.ts:204-217`, called at `Game.ts:286`).
- Proximity activation is nearest-first and capped at 2 per frame; deactivation is not
  capped.
- `presentDamage()` and `presentDefeat()` can activate a view on demand, outside that
  cap, when the area is mounted and the spawn is within 46 m.
- `SpawnPresentation.setPresentationActive(true)` still constructs an `EnemyView` or
  `CrystalView` (`SpawnPresentation.ts:51-62`). Enemy activation can clone a model,
  load animation assets, and create animation mixers.
- `setPresentationActive(false)` still disposes those views and clears the root
  (`SpawnPresentation.ts:63-71`). A later activation constructs them again.

`AssetLoader` caches model and animation requests, so this is not a claim that every
activation re-downloads or re-parses shared assets. The residual costs are hierarchy
cloning, mixer/view construction, disposal, DOM attachment, and any first-time loads.

Therefore the original claim of an unbounded activation storm on every frame is no
longer accurate. The remaining questions are whether bounded activations, uncapped
deactivations, on-demand combat activation, and repeated reconstruction still produce
measurable spikes.

### RC-5: Post-processing overhead

`PostStack` (`PostStack.ts:53-92`) runs `UnrealBloomPass` with 4× MSAA HalfFloat composer
targets. Composer resizing sends full-sized targets to the bloom pass. Bloom is a
per-frame GPU cost that can compound with a CPU mount spike, especially on mobile.
Its actual device cost has not yet been measured.

### RC-6: Terrain over-tessellation

Meadow terrain uses 112×112 base divisions (`WorldGeometry.ts:53-55`). For a mostly-flat
ground plane with a tiling texture, this may be more geometry than needed. The
cutout-aware `axisSamples()` also performs `Set` operations and sorting per build.
Visual and profiling evidence must determine the safe reduction.

---

## Proposals

P1 and P2 address the primary boundary-mount path. P3 is deliberately conditional after
PR #91. P4–P7 are secondary optimizations. All proposals preserve the existing
architecture: streaming stays, gameplay/collision remain renderer-independent, PR #91
behavior is retained, and no save schema changes are introduced.

---

### P1 — Amortize chunk building across frames

**Impact:** High | **Effort:** Moderate | **Addresses:** RC-1

#### Problem

`WorldBuilder.build()` starts all placements together and has no CPU-time budget. Its
`await` points primarily wait for asset I/O; they do not guarantee that terrain
generation, hierarchy cloning, and dressing batching are spread across frames.

#### Specification

Restructure `WorldBuilder.build()` to yield between phases and process placements in
batches, targeting approximately **8 ms of build work per rendered frame** on the
reference device. The 8 ms figure is a starting budget to validate, not a claimed
current measurement.

**Files:**
- `src/rendering/environment/WorldBuilder.ts`
- `src/rendering/environment/LayoutVisualProvider.ts`
- `src/rendering/environment/WorldVisualStreamingManager.ts`
- `src/data/balance.json`
- `src/config.ts`

1. Add a `nextFrame()` helper that resolves on the next `requestAnimationFrame`, with a
   hidden-document fallback that cannot leave a build pending indefinitely.
2. Add `buildPlacementsBatched()` to process placements in configurable batches and
   yield between batches:

   ```typescript
   function nextFrame(): Promise<void> {
     return new Promise(resolve => requestAnimationFrame(() => resolve()));
   }

   private async buildPlacementsBatched(
     layout: AnyWorldLayout,
     placements: readonly WorldPropPlacement[],
     mode: WorldBuildMode,
     batchSize: number,
     isCancelled: () => boolean,
   ): Promise<THREE.Object3D[]> {
     const results: THREE.Object3D[] = [];
     for (let i = 0; i < placements.length; i += batchSize) {
       if (isCancelled()) throw new DOMException('Chunk build cancelled', 'AbortError');
       const batch = placements.slice(i, i + batchSize);
       const built = await Promise.all(batch.map(p => this.createPlacement(layout, p, mode)));
       results.push(...built);
       if (i + batchSize < placements.length) await nextFrame();
     }
     return results;
   }
   ```

3. Restructure `build()` to prefetch, yield, build terrain, yield, build props and
   scatters in batches, yield, then run dressing batching and transition-gate setup.
   Starting batches: 20 props and 30 scatters, tunable through
   `visualStreaming.buildBatchSizes`.
4. Measure terrain construction separately. If it exceeds the frame budget, split its
   generation into rows/regions rather than assuming it is already cheap enough.
5. Pass a cancellation/generation check from `WorldVisualStreamingManager` through
   `LayoutVisualProvider` into `WorldBuilder`. Check it after every await and between
   batches. A cancelled build must dispose everything it already created. Expected
   cancellation must not set `mountFailed`, which is reserved for actual load/build
   failures and would otherwise suppress a later retry.
6. Keep mounting atomic: `WorldVisualStreamingManager.mount()` adds the root only after
   the complete build succeeds. **Amortization spreads CPU work; it does not make the
   chunk appear progressively.** Earlier prefetch/mount timing is handled by P5.
7. Add dev-only timing around prefetch, terrain, props, scatters, dressing, and total
   build so the actual per-phase cost is visible in traces.

#### Acceptance Criteria

- [ ] Device traces show no single frame exceeding the agreed build-work budget;
      the initial target is ~8 ms, with 16 ms as an upper bound requiring review.
- [ ] A chunk may take multiple frames to finish building, but is mounted once, only
      when complete; no partially built props are visible.
- [ ] Cancellation after the hero moves away disposes partial work and does not mount
      a stale chunk.
- [ ] Visual output is identical: same props, positions, materials, and dressing batches.
- [ ] Gate/transition behavior and delayed-load race handling remain correct.
- [ ] Hidden/backgrounded documents cannot leave builds permanently pending.
- [ ] `npm run check` passes.

#### Risks & Mitigations

- **Risk:** The hero moves away during a multi-frame build.
  **Mitigation:** Generation/cancellation checks plus partial-build disposal; retain
  the existing `wanted` re-check in `mount()` as the final guard.
- **Risk:** `requestAnimationFrame` does not fire in a hidden tab.
  **Mitigation:** Use a hidden-document fallback and test background/foreground recovery.
- **Risk:** Fixed batch sizes are wrong for different devices and asset mixes.
  **Mitigation:** Make them tunable and choose final values from device traces rather
  than treating 20/30 as universal constants.

---

### P2 — Cache built chunks; detach/reattach instead of dispose/rebuild

**Impact:** High | **Effort:** Moderate | **Addresses:** RC-2

#### Problem

Walking back and forth across a boundary destroys and fully rebuilds the same chunk.
Every remount repays terrain generation, placement construction, and dressing batching.

#### Specification

Add a bounded, LRU **cold cache** to `WorldVisualStreamingManager`. A cold chunk keeps
its built scene graph and asset ownership while detached from the scene. Remounting a
cold chunk reattaches it without calling `WorldBuilder.build()` again.

**Files:**
- `src/rendering/environment/WorldVisualStreamingManager.ts`
- `src/rendering/environment/LayoutVisualProvider.ts`
- `src/data/balance.json`
- `src/config.ts`

1. Extend `VisualChunkInstance` with optional `park()` and `resume()` methods. Providers
   without both methods retain the current dispose/recreate behavior.
2. Add `coldChunks: Map<string, ColdChunkRecord>` and a `coldCacheChunks` limit, starting
   at 2 pending memory measurements. Each record holds the instance and an LRU serial.
3. On unmount of a parkable instance:
   - call `onUnmounted` and detach/park the root;
   - move the instance to the cold cache instead of disposing it;
   - clear the active `chunk.instance` and update mounted tracking;
   - keep the chunk's asset and prefetch ownership alive.
4. On mount, consume a matching cold record first: call `resume()`, re-add the root,
   call `onMounted`, and restore mounted tracking. Do not call the provider's `create()`.
5. Update `evictPrefetchIfIdle()` so it cannot evict a provider package while that
   provider has a cold-cached instance. Final cold eviction must dispose the instance,
   remove the cold record, and only then release idle prefetch/package ownership.
6. In `LayoutVisualProvider`, `park()` must preserve the `WorldChunkView`, its geometry,
   and its `retain(layout)` ownership. `resume()` must not rebuild. Final `dispose()`
   must release assets exactly once.
7. Add explicit parked/resumed notifications, or equivalent state-aware hooks, for gate
   presentation: detach the gate view while parked, reattach it once on resume, and make
   final disposal detach only if still attached. The streaming manager's existing
   `onUnmounted`/`onMounted` callbacks similarly unregister/register occlusion ownership.
   Test attach/detach counts so a cold chunk is neither left registered nor attached
   twice on resume.
8. Evict the least-recently-used cold chunk when the capacity is exceeded. Final
   `Game`/`WorldVisualStreamingManager.dispose()` must dispose every active and cold
   instance. Expose cold IDs/count in the dev residency snapshot.

`StreamedGlbVisualProvider` can initially remain non-parkable and use the existing
Dispose/recreate path. Adding park/resume there is separate future work because its
loaded GLTF package has additional ownership rules.

#### Acceptance Criteria

- [ ] The second and subsequent crossings of a boundary do not rebuild a retained chunk.
- [ ] Cold cache never exceeds `coldCacheChunks`; LRU eviction disposes the correct chunk.
- [ ] Asset ref-counting and provider package ownership remain balanced after repeated
      park/resume/evict cycles.
- [ ] Gate and occlusion hooks are not duplicated or left registered while cold.
- [ ] Delayed loads, cancellation, context loss/restore, and final disposal remain safe.
- [ ] Dev stats expose cold residency and build counts.
- [ ] Runtime memory remains within the measured mobile budget.
- [ ] `npm run check` passes.

#### Risks & Mitigations

- **Risk:** Cold chunks retain CPU/GPU resources and increase memory.
  **Mitigation:** Start with a small tunable capacity and measure actual chunk memory on
  the target device; reduce capacity or disable parking for heavyweight chunks if needed.
- **Risk:** Prefetch eviction releases resources still used by a cold instance.
  **Mitigation:** Make cold residency an explicit guard in `evictPrefetchIfIdle()` and
  test retain/release counts through complete lifecycle sequences.
- **Risk:** Optional provider capabilities create two different lifecycle paths.
  **Mitigation:** Keep the existing path as the fallback and cover both with regression
  checks; do not partially implement park without resume.

---

### P3 — Measure residual enemy-view reconstruction; add only bounded reuse if justified

**Impact:** Conditional | **Effort:** Low for measurement, Moderate for reuse |
**Addresses:** RC-4

#### Superseded Approach

The earlier version of this document proposed creating every enemy view once, retaining
all 131 views, and throttling the global synchronization to 5 Hz. **Do not implement
that approach as written.** It would increase resident memory, could delay initial area
presentation, and would duplicate PR #91's activation budgeting without evidence that
the remaining scan is significant.

#### Problem

PR #91 capped normal proximity activation at 2 per frame, nearest first, and preserved
on-demand combat activation. Views are still constructed on activation and disposed on
deactivation. The cost of repeated reconstruction, uncapped deactivation, and on-demand
activation is not yet measured.

#### Specification

##### Stage 1 — Instrument and measure before changing behavior

Add dev-only counters to the existing renderer statistics or a focused debug snapshot:

- proximity activations and on-demand activations per frame;
- deactivations, view constructions, and view disposals per frame;
- current resident views and pending asynchronous model loads;
- maximum activations/disposals observed in one frame;
- synchronous CPU time spent in view construction/disposal where practical, with
  asynchronous asset waits tracked separately through pending-load counts.

Capture traces for initial area entry, boundary crossing in both directions, standing
near the activation hysteresis threshold, and nearby combat. Compare against the PR #91
baseline on the same device.

**No production behavior changes are authorized by Stage 1.** If traces do not show a
material residual spike, stop here and record the result.

##### Stage 2 — Conditional bounded inactive-view reuse

Only if Stage 1 shows material reconstruction/disposal cost:

1. Preserve `enemyActivationBudgetPerFrame: 2`, nearest-first ordering, immediate
   logical deactivation, and `ensurePresentationActive()` for damage/defeat. Do not
   delay combat feedback behind a throttle or queue.
2. Do not pre-warm all spawns. Add a small LRU cache for **inactive** views only, with
   `visualStreaming.enemyViewCacheCapacity` starting at 4 for profiling. Active views
   are not counted against this inactive-cache capacity.
3. Reuse only compatible views, keyed by the visual properties that affect construction
   (tier/model variant, accent, and crystal area/color as applicable). Cache only the
   `EnemyView`/`CrystalView` subtree; keep each spawn's tier ring, target UI, and gameplay
   state with its own `SpawnPresentation`.
4. On deactivation, immediately hide/detach presentation as required today. A compatible
   view may then be parked instead of disposed; otherwise dispose the LRU inactive entry.
5. On reuse, reset all view-side transient state: locomotion/idle motion, hit/death
   one-shots, and mixer actions. Reapply the new spawn's own alive/death presentation
   state rather than carrying over the previous spawn's `deathPresentationRemaining`.
   Use a generation token so a late asynchronous model/animation load from a previous
   use cannot attach to a reused view.
6. Enforce the capacity on every park and dispose all cached views on final teardown.
   Record cache hits, misses, evictions, and resident memory in dev stats.

A global 5 Hz `syncEnemyPresentations()` throttle is **not** part of this proposal. It
can be investigated separately only with evidence and explicit acceptance criteria for
initial area pop-in and combat responsiveness.

#### Acceptance Criteria

- [ ] Stage 1 produces before/after device evidence; Stage 2 is omitted if no material
      residual spike is demonstrated.
- [ ] Proximity activation never exceeds 2 per frame; on-demand activations are counted
      separately and combat feedback remains immediate.
- [ ] Inactive cached views never exceed `enemyViewCacheCapacity`; final teardown leaves
      no cached views or mixers alive.
- [ ] Reused views never show the previous spawn's model, tier, hit/death state, or
      late-arriving asynchronous assets.
- [ ] Respawn, death presentation, area unmount, context restore, and Full/Reduced modes
      retain their current behavior.
- [ ] Memory and frame-pacing measurements show a benefit rather than only moving cost
      from construction to retention.
- [ ] `npm run check` passes.

#### Risks & Mitigations

- **Risk:** Retention increases memory without improving frame pacing.
  **Mitigation:** Make Stage 2 conditional on traces, keep the cache small and bounded,
  and revert it if measurements do not improve.
- **Risk:** Asynchronous model loads or animation state leak between spawns.
  **Mitigation:** Generation-check every async completion and specify a complete visual
  reset before reuse; add delayed-load regression coverage.
- **Risk:** Throttling or budgeting on-demand combat would regress PR #91 intent.
  **Mitigation:** Keep `ensurePresentationActive()` immediate and treat it as a separate
  measured path, not as proximity work to be queued.

---

### P4 — Reduce terrain tessellation

**Impact:** Moderate | **Effort:** Trivial | **Addresses:** RC-6

#### Problem

Meadow terrain uses 112×112 base divisions (~25K triangles before cutout-driven samples)
for a mostly-flat ground plane with a tiling texture.

#### Specification

**Files:** `src/rendering/environment/WorldGeometry.ts`, `src/data/balance.json`,
`src/config.ts`

Reduce meadow divisions from 112 to 48, and non-meadow X/Z divisions from 28/20 to
20/16 as an initial profiling candidate:

```typescript
// Current: WorldGeometry.ts:53-55
const xDivisions = Math.max(1, Math.round((meadow ? 112 : 28) * terrainSize.width / layout.visualSize.width));
const zDivisions = Math.max(1, Math.round((meadow ? 112 : 20) * terrainSize.depth / layout.visualSize.depth));

// Candidate:
const xDivisions = Math.max(1, Math.round((meadow ? 48 : 20) * terrainSize.width / layout.visualSize.width));
const zDivisions = Math.max(1, Math.round((meadow ? 48 : 16) * terrainSize.depth / layout.visualSize.depth));
```

Add corresponding tunables. The implementation must read these values from config;
the literals above illustrate only the current and candidate defaults:

```json
"terrainDivisions": { "meadow": 48, "defaultX": 20, "defaultZ": 16 }
```

#### Acceptance Criteria

- [ ] Meadow base grid is reduced from ~25K to ~4.6K triangles, with cutout samples
      reported separately.
- [ ] Portrait screenshots show no unacceptable faceting, shoreline/rift regression,
      or cutout-edge misalignment.
- [ ] Device traces show a proportional reduction in terrain construction cost.
- [ ] `npm run check` passes.

#### Risks & Mitigations

- **Risk:** Visible faceting on terrain slopes or cutout boundaries.
  **Mitigation:** Start at 48 and increase to 64 if captures require it. Retain the
  exact cutout-boundary sampling in `axisSamples()` regardless of base division count.

---

### P5 — Increase prefetch/mount distances together with P1

**Impact:** Moderate | **Effort:** Trivial (config-only) | **Addresses:** RC-1 mitigation

#### Problem

Current thresholds (prefetch=35 m, mount=20 m) provide limited time to amortize a new
chunk at the base hero speed of 7.6 m/s. Increasing mount distance **without** P1 would merely move
the same concentrated build earlier, so P5 should land with P1 rather than as an
isolated config change.

#### Specification

**File:** `src/data/balance.json`

```json
"visualStreaming": {
  "destinationPrefetchMeters": 50,
  "destinationMountMeters": 30,
  "destinationUnmountMeters": 40,
  "enemyActivateMeters": 46,
  "enemyDeactivateMeters": 54,
  "enemyActivationBudgetPerFrame": 2
}
```

#### Acceptance Criteria

- [ ] Dev stats show neighbor prefetch/build starting earlier.
- [ ] P1's amortized build completes before the chunk is needed in normal movement;
      no visible pop-in or boundary freeze is introduced.
- [ ] Mount=30/unmount=40 hysteresis prevents residency flicker.
- [ ] Memory with the extra residency time remains within the measured mobile budget.
- [ ] PR #91's enemy activation budget is unchanged.

#### Risks & Mitigations

- **Risk:** More chunks remain resident for longer.
  **Mitigation:** Measure the combined mounted + cold-cache memory after P2 and tune
  distances/capacity together rather than assuming a fixed resident-chunk count.

---

### P6 — Reduce bloom resolution on mobile

**Impact:** Moderate | **Effort:** Low | **Addresses:** RC-5

#### Problem

`UnrealBloomPass` receives full-sized composer targets and performs its blur chain at
that resolution. This is a per-frame GPU cost that can compound with mount spikes.

#### Specification

**Files:** `src/rendering/PostStack.ts`, `src/data/balance.json`, `src/config.ts`

Render only the bloom chain at a tunable fraction of the composer resolution, starting
at 0.5. The bloom is subtle (strength 0.4, threshold 0.85), so half resolution is a
candidate to validate visually, not an assumption of zero visual impact.

```typescript
setSize(width: number, height: number, pixelRatio: number): void {
  this.composer.setPixelRatio(pixelRatio);
  this.composer.setSize(width, height);
  const bloomScale = 0.5;
  this.bloomPass.setSize(
    Math.max(1, Math.floor(width * pixelRatio * bloomScale)),
    Math.max(1, Math.floor(height * pixelRatio * bloomScale)),
  );
}
```

`EffectComposer.setSize()` calls `setSize()` on its passes, so the bloom override must
remain **after** the composer call. Add `visualStreaming.bloomResolutionScale` (initial
value 0.5) and read it in `setSize()`; the literal in the snippet illustrates the default
and must not remain hard-coded.

#### Acceptance Criteria

- [ ] Resize/rotation restores the intended bloom resolution after every composer resize.
- [ ] Portrait before/after captures show no unacceptable bloom or grade difference.
- [ ] Device measurements isolate the GPU saving; half-resolution bloom means roughly
      4× fewer bloom texels, **not** a 4× whole-frame improvement.
- [ ] Reduced quality mode remains unaffected when bloom is disabled.
- [ ] `npm run check` passes.

#### Risks & Mitigations

- **Risk:** A later composer resize overwrites the custom bloom size.
  **Mitigation:** Apply the bloom size after every composer resize and test rotation,
  viewport changes, and context restoration.

---

### P7 — Raise asset cache budget only if traces show eviction thrashing

**Impact:** Low–Moderate | **Effort:** Trivial (config-only) | **Addresses:** RC-3

#### Problem

The 64 MB cache may be tight when single GLBs are up to 8.5 MB, but eviction thrashing
is a hypothesis until cache traces show repeated eviction and reactivation of the same
assets.

#### Specification

**File:** `src/data/balance.json`

First capture cache entries, estimated bytes, unused bytes, evictions, and subsequent
reactivations during repeated boundary crossings. If the same needed assets are being
evicted, test:

```json
"assetCacheBudgetMiB": 96
```

Treat 96 MB as a measurement candidate, not an automatic production increase.

#### Acceptance Criteria

- [ ] Traces demonstrate reduced eviction/reload cycles at the larger budget.
- [ ] Runtime CPU/GPU memory is measured on the target device and remains acceptable.
- [ ] Download payload remains within the project's separate <500 MB requirement; the
      runtime asset cache must not be conflated with download payload.
- [ ] Repeated crossings do not re-request/re-parse assets solely because of avoidable
      cache eviction. Service-worker hits must be distinguished from network downloads.

#### Risks & Mitigations

- **Risk:** A larger cache consumes memory without improving frame pacing.
  **Mitigation:** Keep 64 MB if traces do not show thrashing; tune from measured working
  set size rather than largest-file size alone.

---

## Implementation Order

Each code phase should be a separate PR with a `package.json` version bump per
`AGENTS.md`. Device measurement is an entry criterion, not a final afterthought.

### Phase 1 — Establish the post-PR #91 baseline and safe quick wins

- Capture dev traces for chunk builds, cache evictions, and residual enemy-view lifecycle.
- **P4** — Reduce terrain tessellation after screenshot comparison.
- **P7** — Change the asset cache budget only if eviction traces justify it.

### Phase 2 — Fix the primary mount spike

- **P1** — Amortize chunk building with cancellation and dev timing.
- **P5** — Increase prefetch/mount distances in the same PR, validated against P1 traces.

### Phase 3 — Avoid paying for the same build repeatedly

- **P2** — Add bounded cold-chunk retention with explicit asset/hook ownership.

### Phase 4 — Address measured residual costs

- **P3 Stage 1** — Review enemy-view counters; implement Stage 2 bounded reuse only if
  the traces show a material remaining spike.
- **P6** — Reduce bloom resolution after visual and GPU measurement.

---

## Balance Schema

### Existing PR #91 Field to Preserve

```json
"enemyActivationBudgetPerFrame": 2
```

### Proposed Resulting Shape

This example combines the existing fields with the candidates above. It is not a request
to change every value unconditionally; P3 and P7 remain evidence-gated.

```json
"visualStreaming": {
  "assetCacheBudgetMiB": 96,
  "destinationPrefetchMeters": 50,
  "destinationMountMeters": 30,
  "destinationUnmountMeters": 40,
  "enemyActivateMeters": 46,
  "enemyDeactivateMeters": 54,
  "enemyActivationBudgetPerFrame": 2,
  "coldCacheChunks": 2,
  "buildBatchSizes": { "props": 20, "scatters": 30 },
  "terrainDivisions": { "meadow": 48, "defaultX": 20, "defaultZ": 16 },
  "bloomResolutionScale": 0.5
}
```

If P3 Stage 2 is justified, add separately:

```json
"enemyViewCacheCapacity": 4
```

The withdrawn `enemySyncIntervalHz` proposal is intentionally absent. Extend
`VISUAL_STREAMING` in `src/config.ts` only for values consumed through that config
object, and avoid introducing import cycles into renderer-neutral data/domain modules.

---

## Verification Plan

### Automated

- [ ] `npm run check` passes after each code phase: build, code-review regressions,
      review-fix regressions, minion validation, and release validation.
- [ ] Add focused regression coverage for chunk-build cancellation, cold-cache
      retain/release and hook balance, and any approved enemy-view reuse generation
      reset. Documentation-only revisions do not require a version bump.

### Manual (desktop + mobile viewport 390×844)

- [ ] Walk back and forth across the A01→A02 boundary 5 times; after a chunk is cold
      cached, later crossings do not rebuild it (P2).
- [ ] Walk slowly toward a boundary; device traces show amortized build work and the
      completed chunk mounts without a partial-visual pop-in (P1/P5).
- [ ] Enter an area with many nearby spawns; proximity activation remains capped at 2
      per frame, nearest first, and combat activation remains immediate (PR #91/P3).
- [ ] Stand near the enemy activation/deactivation hysteresis threshold; record view
      constructions/disposals before deciding whether P3 Stage 2 is justified.
- [ ] Monitor dev stats for FPS, calls, triangles, mixers, geometries, textures,
      resident/cold chunks, pending loads, cache bytes, and build timings.
- [ ] Test Full and Reduced quality, resize/rotation, WebGL context loss/restore, and
      background/foreground recovery.

### Real Device

- [ ] Profile on the minimum target (iPhone 12 class or the project's current minimum).
- [ ] Record frame pacing during initial area entry and repeated boundary crossings
      before and after each phase, using the same route and quality settings.
- [ ] Record runtime memory alongside FPS; do not use desktop emulation as proof.
- [ ] Document results in `1-graphics.md` per project convention.

---

## Non-Goals

- No engine migration; stay on Three.js.
- No streaming architecture redesign; keep chunk-based residency.
- No gameplay rule, collision, progression, or save-schema changes.
- No new asset pipeline or GLB authoring changes.
- No reverting PR #91's effect pooling, DOM write avoidance, lightweight HUD
  projections, respawn throttling, or persistence coalescing.
- No unbounded pre-warming of all 131 enemy views and no global 5 Hz enemy-sync
  throttle in the current plan.
- No delaying on-demand combat presentation to satisfy a proximity budget.
- `StreamedGlbVisualProvider` park/resume support remains future work; its existing
  dispose/recreate path is the initial P2 fallback.
