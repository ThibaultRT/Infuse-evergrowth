# Performance Improvement — Area Streaming & Frame Pacing

## Revision Baseline

This revision incorporates [PR #91 — Reduce combat and respawn presentation spikes](https://github.com/ThibaultRT/Infuse-evergrowth/pull/91),
merged as `1f2f717` and released as version `0.92.2`. It supersedes the earlier
version of this document, whose enemy-presentation proposal predated that PR.

It also incorporates [PR #92](https://github.com/ThibaultRT/Infuse-evergrowth/pull/92),
merged as `8239d95`, which delivered the Phase 0 instrumentation, P0 and stats-enabled
GitHub Pages builds, and [PR #93](https://github.com/ThibaultRT/Infuse-evergrowth/pull/93),
merged as `acff284`, which changed minion speed and path-following behavior. Device
observations are recorded in [`1-graphics.md`](../1-graphics.md). Open draft
[PR #94](https://github.com/ThibaultRT/Infuse-evergrowth/pull/94) is **not** part of the
merged baseline; its current-area/next-area candidate targeting is discussed under P9.

This revision also incorporates a technical review of the previous plan. The main
corrections:

- **P4 is withdrawn.** Terrain base divisions stay at their current values. Going
  from 112 to 48 divisions would widen Greenhaven's grid cells from ~0.75 m to
  ~1.75 m while the lake-shore ramp is only ~0.7 m wide, producing a jagged
  shoreline and clipping or floating roads and props, especially in narrow areas.
  Terrain is now measurement-only (RC-6).
- **P6 is reframed.** `UnrealBloomPass` already runs its blur chain at half
  resolution internally; the previous 0.5-size override would have produced quarter
  resolution, not the intended half. The primary GPU candidate is now composer MSAA
  (4× → 2×), with any further bloom reduction treated as an explicit, visually
  validated extra.
- **P2 is simplified.** Cold chunks need neither a `park()`/`resume()` provider API
  nor a prefetch-eviction guard: every built chunk already holds its own
  `retain(layout)`, so cache trimming cannot evict assets under a cold chunk, and
  evicting the prefetch cannot free them either. The cold cache now limits only
  area chunks; transitions are always retained.
- **RC-3/P7 accounting is corrected.** The asset cache budget counts decoded bytes
  (geometry buffers plus decoded textures including mipmaps), not file sizes; the
  ~40 MB GLB file inventory is not comparable with the 64 MB budget.
- **New RC-7 and P0.** First-appearance shader compilation and GPU texture upload
  are now an explicit root cause, addressed in P1 via `renderer.compileAsync()` and
  `renderer.initTexture()`; and the per-placement shared-material `needsUpdate`
  flag is hoisted to model load time as cheap win P0.
- **P1 batching is time-budgeted** (`performance.now()`) instead of fixed 20/30
  batches, and each built batch is appended to `view.root` as it completes so
  cancellation reuses the existing disposal path.

Except for the explicitly linked device observations, the findings below are code-derived
hypotheses, not frame traces. The iPhone screenshots provide baseline evidence but do not
capture minimum FPS, worst-frame duration, actual process memory, or cold-load time.
Device traces remain the acceptance gate for the conditional proposals in this document.

## Problem Statement

On mobile devices, the game exhibits very low FPS or short freezes at specific events:

- **When approaching an area boundary** and the neighbor area's visuals are mounted/spawned.
  The iPhone tester reported short movement drops down to 18 FPS, although the still
  screenshots did not capture that minimum.
- **During one idle session,** 18 FPS was reported for a longer duration. A follow-up
  standing-idle session produced 30–55 FPS and did not reproduce it, so a minion-only
  cause is not established.

The area streaming system (`WorldVisualStreamingManager`) was designed to keep memory
bounded by mounting only nearby chunks. The architecture is sound, but the **chunk
construction cost is not yet amortized or cached**, so mounting can still concentrate
substantial CPU work into a small number of frames.

PR #91 already reduced combat, respawn, HUD, and DOM presentation spikes. PR #92 added
device-readable instrumentation and P0, but did not change world-chunk construction,
chunk remounting, terrain generation, the world asset cache, or post-processing. Those
remain the primary scope of this document.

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

**The budget is decoded-memory accounting, not file size.** The budget is enforced by
`estimatedAssetBytes()` (`WorldAssetResources.ts`), which sums geometry buffers plus
decoded texture bytes including mipmaps. File sizes are not comparable: one 2048² RGBA
texture is ≈22 MB decoded with mipmaps, and a compressed GLB decodes to several times
its download size. Every cache statement below must therefore use the cache snapshot's
`estimatedBytes`, never download sizes.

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
| `src/rendering/environment/WorldAssetResources.ts` | Decoded-byte estimation (`estimatedAssetBytes`) and resource disposal |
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

Each placement also re-prepares shared materials: `WorldAssetLibrary.instantiate()`
clones with `SkeletonUtils.clone`, which shares material references with the cached
source scene, and then sets `texture.colorSpace` and `material.needsUpdate = true` on
every mesh of every placement. Work that only needs to happen once per loaded model is
repeated per placement (see P0).

### RC-2: No build cache — remounting rebuilds from scratch

`WorldChunkView.dispose()` (`WorldBuilder.ts:51-67`) destroys owned geometries and
materials and releases assets. `WorldVisualStreamingManager.unmount()`
(`WorldVisualStreamingManager.ts:114-123`) calls that disposal. When the hero walks back
and forth across a boundary, the same chunk is **fully rebuilt** on each remount.
There is no "keep the built scene graph, just detach/reattach it" path.

### RC-3: Asset cache eviction can amplify remount cost

`WorldAssetLibrary.trim()` (`WorldAssetLibrary.ts:48-57`) evicts least-recently-used
entries when over the 64 MB budget. **The budget counts decoded bytes, not file
sizes**: `estimatedAssetBytes()` sums geometry buffers plus decoded texture bytes
including mipmaps, so a single 2048² RGBA texture is ≈22 MB and the ~40 MB GLB file
inventory says little about how many assets the budget actually holds. With retained
entries that large, repeated boundary crossings can evict assets that are needed again
soon. A later mount may then re-request the file from the network or service-worker
cache and repeat decoding, parsing, and GPU resource creation. The frequency and cost
of this behavior require device traces; the cache budget alone does not prove
thrashing, and neither do file-size comparisons.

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

### RC-5: Post-processing GPU overhead

`PostStack` (`PostStack.ts:53-92`) renders into **HalfFloat composer targets with 4×
MSAA**, then runs `UnrealBloomPass`. The bloom pass already performs its blur chain at
half the composer resolution internally (`UnrealBloomPass.setSize` derives half-sized
render targets), so bloom is cheaper than a full-resolution blur but is still a per-frame
GPU cost that can compound with a CPU mount spike on mobile. The 4× MSAA on full-sized
HalfFloat targets, which is paid for every texel of the main render, is the larger
untested GPU lever. Neither cost has been measured on the target device.

### RC-6: Terrain generation cost (measurement only)

Meadow terrain uses 112×112 base divisions (`WorldGeometry.ts:53-55`). For a mostly-flat
ground plane with a tiling texture, this may be more geometry than needed. The
cutout-aware `axisSamples()` also performs `Set` operations and sorting per build.
However, **this document no longer proposes reducing base divisions** (see withdrawn
P4): the current grid spacing is what the terrain look and feel, shoreline ramps, and
prop placement were authored against, especially in narrow areas. Terrain stays in
scope only as a measured cost inside P1's per-phase timings.

### RC-7: First-appearance shader compilation and GPU upload

Amortizing CPU build work (P1) does not remove the chunk's first visible frame cost:
shader programs compile lazily on first render of each material variant, and textures
upload lazily on first use. Both land on exactly the frame in which the chunk appears,
producing a residual hitch even after cloning and batching are spread out.
`renderer.compileAsync()` and `renderer.initTexture()` exist to move these costs off the
first visible frame, but the warm-up must use a render target configured like the
composer's (HalfFloat, current MSAA samples) so the shader variants that actually run
are the ones compiled ahead of time.

---

## Proposals

P0 is a cheap load-time fix. P1 and P2 address the primary boundary-mount path,
including first-appearance GPU cost. P3 is deliberately conditional after PR #91. P4 is
withdrawn. P5–P7 are secondary optimizations. All proposals preserve the existing
architecture: streaming stays, gameplay/collision remain renderer-independent, PR #91
behavior is retained, and no save schema changes are introduced.

---

### P0 — Hoist shared-material preparation out of instantiate()

**Impact:** Moderate | **Effort:** Trivial | **Addresses:** RC-1 (per-placement overhead)

**Status:** Implemented by PR #92. Regression coverage verifies that shared materials are
prepared once at model load and are not flagged again by each instantiate call.

#### Problem

`WorldAssetLibrary.instantiate()` (`WorldAssetLibrary.ts`) clones the cached model with
`SkeletonUtils.clone`, which **shares material references** with the cached source
scene. The per-clone traverse then sets `texture.colorSpace = THREE.SRGBColorSpace` and
`material.needsUpdate = true` on every mesh of every placement. For ~571 scatter
placements in A01 alone, the same shared materials are re-flagged hundreds of times per
build, and each `needsUpdate` forces a shader-program revalidation on the material's
next render.

#### Specification

**Files:** `src/rendering/environment/WorldAssetLibrary.ts`

1. In `loadModel()`, after the GLTF resolves, traverse the **source scene once** to set
   `texture.colorSpace = THREE.SRGBColorSpace` and `material.needsUpdate = true` for
   every mesh material. This runs once per cached model.
2. Remove the `colorSpace` and `needsUpdate` writes from `instantiate()`'s traverse.
   Keep the per-clone `castShadow`/`receiveShadow` writes, which are object-level
   properties and must remain per placement.
3. Because clones share materials with the prepared source scene, every placement
   inherits the prepared materials. No behavior change is intended beyond doing the
   work once.

#### Acceptance Criteria

- [ ] Visual output is identical: color spaces, lighting, and shadows unchanged.
- [ ] Dev stats show the same program count, with no new recompiles per placement.
- [ ] `npm run check` passes.

#### Risks & Mitigations

- **Risk:** A material mutated after preparation (for example,
  `fitHighwoodBankMaterial`, blockout/dressing paths) relied on `instantiate()`
  flagging `needsUpdate`.
  **Mitigation:** Audit every post-clone material mutation and set `needsUpdate` at the
  mutation site instead.

---

### P1 — Amortize chunk building across frames and pre-compile before first appearance

**Impact:** High | **Effort:** Moderate | **Addresses:** RC-1, RC-7

**Device evidence:** A04 recorded 18 ms terrain + 23 ms props, and A01 recorded 17 ms
scatter. This supports amortization. Initial 417/609 ms prefetch phases are dominated by
I/O waits and are not evidence of equivalent synchronous CPU blocking.

#### Problem

`WorldBuilder.build()` starts all placements together and has no CPU-time budget. Its
`await` points primarily wait for asset I/O; they do not guarantee that terrain
generation, hierarchy cloning, and dressing batching are spread across frames.
Even once that CPU work is amortized, the chunk's first visible frame still pays shader
compilation and GPU texture upload (RC-7), which the current design does not address at
all.

#### Specification

Restructure `WorldBuilder.build()` to yield between phases and process placements under
a **wall-clock time budget**, targeting approximately **8 ms of build work per rendered
frame** on the reference device. The 8 ms figure is a starting budget to validate,
not a claimed current measurement.

**Files:**
- `src/rendering/environment/WorldBuilder.ts`
- `src/rendering/environment/LayoutVisualProvider.ts`
- `src/rendering/environment/WorldVisualStreamingManager.ts`
- `src/data/balance.json`
- `src/config.ts`

1. Add a `nextFrame()` helper that resolves on the next `requestAnimationFrame`, with a
   hidden-document fallback that cannot leave a build pending indefinitely.

2. Replace fixed batch counts with a time-budgeted placement loop. Batch sizes are no
   longer the tuning mechanism; the elapsed-time check is. A hard batch cap remains
   only as a safety guard for pathological cases (for example, a single slow placement
   that would overrun a frame's budget on its own):

   ```typescript
   function nextFrame(): Promise<void> {
     return new Promise(resolve => requestAnimationFrame(() => resolve()));
   }

   private async buildPlacementsBudgeted(
     layout: AnyWorldLayout,
     placements: readonly WorldPropPlacement[],
     mode: WorldBuildMode,
     frameBudgetMs: number,
     batchCap: number,
     isCancelled: () => boolean,
     sink: THREE.Group,
   ): Promise<void> {
     const pending = [...placements];
     while (pending.length) {
       if (isCancelled()) throw new DOMException('Chunk build cancelled', 'AbortError');
       const frameStart = performance.now();
       while (pending.length && performance.now() - frameStart < frameBudgetMs) {
         const batch = pending.splice(0, batchCap);
         const built = await Promise.all(batch.map(p => this.createPlacement(layout, p, mode)));
         sink.add(...built);
       }
       if (pending.length) await nextFrame();
     }
   }
   ```

   Tunables: `visualStreaming.buildFrameBudgetMs` (start 8) and
   `visualStreaming.buildBatchCap` (start 40). Final values come from device traces.

3. Restructure `build()` to prefetch, yield, build terrain, yield, then build props and
   scatters through the budgeted loop, yield, then run dressing batching and
   transition-gate setup.

4. **Append each batch to `view.root` as it is built.** Each batch's placements are
   added to their `landmarks`/`scatter` groups as they complete instead of being
   collected and attached at the end. `WorldChunkView.dispose()` already traverses
   `view.root`, so a cancelled build disposes everything it created through the existing
   path. Nothing becomes visible early: `view.root` joins the scene only when the
   streaming manager mounts the finished chunk (item 7).

5. Terrain generation and dressing batching remain **single blocking steps**. Instrument
   them first (Phase 0 timings); split terrain generation into rows/regions only if the
   timings show it exceeds the frame budget.

6. Pass a cancellation/generation check from `WorldVisualStreamingManager` through
   `LayoutVisualProvider` into `WorldBuilder`. Check it after every await and between
   batches. A cancelled build must dispose everything it already created. Expected
   cancellation must not set `mountFailed`, which is reserved for actual load/build
   failures and would otherwise suppress a later retry.

7. Keep mounting atomic: `WorldVisualStreamingManager.mount()` adds the root only after
   the complete build succeeds. **Amortization spreads CPU work; it does not make the
   chunk appear progressively.** Earlier prefetch/mount timing is handled by P5.

8. **Pre-compile shaders and warm textures before first appearance.** After the build
   completes and before the root is added to the scene:
   - call `renderer.compileAsync(root, camera)` against a render target configured like
     the composer's (HalfFloat, current MSAA samples) so the exact shader variants used
     by the final pass chain compile during the build window;
   - call `renderer.initTexture(texture)` for the chunk's world textures so GPU uploads
     also happen during the build window rather than on the first visible frame.

   Expose this as an optional `prepare()` step on the provider (or an injected warm-up
   callback) invoked by `WorldVisualStreamingManager.mount()` after `create()` resolves
   and before `scene.add(instance.root)`, so the renderer is only touched in the
   rendering layer. This work is itself subject to the frame budget.

9. Add dev-only timing around prefetch, terrain, props, scatters, dressing, and total
   build, surfaced in the dev stats so they are readable on the target device rather
   than only in desktop consoles.

#### Acceptance Criteria

- [ ] Device traces show no single frame exceeding the agreed build-work budget;
      the initial target is ~8 ms, with 16 ms as an upper bound requiring review.
      Terrain and dressing remain known, measured exceptions until item 5 justifies
      splitting them.
- [ ] A chunk may take multiple frames to finish building, but is mounted once, only
      when complete; no partially built props are visible.
- [ ] Traces show the first visible frame of a newly mounted chunk no longer carries a
      shader-compile or texture-upload spike; compile and upload happen during the
      amortized build window (RC-7).
- [ ] Cancellation after the hero moves away disposes partial work (through
      `view.root` disposal) and does not mount a stale chunk.
- [ ] Visual output is identical: same props, positions, materials, and dressing batches.
- [ ] Gate/transition behavior and delayed-load race handling remain correct.
- [ ] Hidden/backgrounded documents cannot leave builds permanently pending.
- [ ] `npm run check` passes.

#### Risks & Mitigations

- **Risk:** The hero moves away during a multi-frame build.
  **Mitigation:** Generation/cancellation checks plus root-level partial-build disposal;
  retain the existing `wanted` re-check in `mount()` as the final guard.
- **Risk:** `requestAnimationFrame` does not fire in a hidden tab.
  **Mitigation:** Use a hidden-document fallback and test background/foreground recovery.
- **Risk:** The time budget is wrong for different devices and asset mixes.
  **Mitigation:** Keep the budget and cap tunable and choose final values from device
  traces.
- **Risk:** Pre-compiling against the wrong render target compiles unused shader
  variants while missing the real ones.
  **Mitigation:** Derive the warm-up target from the composer's configuration
  (HalfFloat type, current MSAA samples) and verify with a first-frame trace after
  each change to `PostStack`.

---

### P2 — Cache built chunks; detach/reattach instead of dispose/rebuild

**Impact:** High | **Effort:** Moderate (reduced: no provider API change) | **Addresses:** RC-2

**Device evidence:** visible transition builds reached #3 and #4 during repeated crossings,
confirming reconstruction. Estimated world assets reached 171–250 MiB, so cold capacity
must remain bounded and memory-measured rather than assumed safe.

#### Problem

Walking back and forth across a boundary destroys and fully rebuilds the same chunk.
Every remount repays terrain generation, placement construction, and dressing batching.

#### Specification

Add a bounded **cold cache** to `WorldVisualStreamingManager`. A cold chunk keeps its
built `VisualChunkInstance` (the existing `{ root, dispose }` shape) while detached from
the scene. Remounting a cold chunk reattaches it without calling
`WorldBuilder.build()` again. **No provider API change is required**: the cold path
reuses the existing instance, the existing `onMounted`/`onUnmounted` hooks, and the
existing `dispose()`.

**Files:**
- `src/rendering/environment/WorldVisualStreamingManager.ts`
- `src/data/balance.json`
- `src/config.ts`

1. On unmount of an eligible chunk, park it cold instead of disposing it:
   - call `onUnmounted(root)` exactly as today;
   - `root.removeFromParent()` but do **not** call `dispose()`;
   - store `{ instance, usedSerial }` in a `coldChunks` map;
   - clear the active `chunk.instance` and update mounted tracking, exactly as the
     current unmount does.
2. On mount, consume a matching cold record first: `scene.add(root)`, call
   `onMounted(root)`, and restore mounted tracking. Do not call the provider's
   `create()`. Final `dispose()` of a cold record happens only on cold eviction or
   teardown.
3. **Eviction policy — areas are limited, transitions are always kept.**
   - **Transitions are always retained** cold: they are small (84×12 m, no spawns), and
     a cheap bridge must never push an expensive area out of the cache.
   - **Only area chunks count against the capacity**, `visualStreaming.coldCacheAreaChunks`
     (start 2 pending memory measurements), evicted least-recently-used among areas.
4. **No prefetch-eviction guard is needed.** Every built chunk already holds its own
   `retain(layout)` (the `WorldChunkView` release callback), and
   `WorldAssetLibrary.trim()` never evicts keys with active users. A cold chunk's
   assets therefore cannot be evicted by cache pressure, and evicting the chunk's
   prefetch or streamed package cannot free assets the cold instance still uses.
   `evictPrefetchIfIdle()` keeps its current shape. Final cold eviction simply calls
   `instance.dispose()`, which releases the chunk's retain exactly once.
5. Gate and occlusion hooks ride the existing symmetric `onUnmounted`/`onMounted`
   calls: the gate view detaches while cold and reattaches on resume, and occlusion
   registration unregisters/registers the same way it does today. Test attach/detach
   counts so a cold chunk is neither left registered nor attached twice on remount.
6. Expose cold IDs/count in the dev residency snapshot. Final
   `Game`/`WorldVisualStreamingManager.dispose()` must dispose every active and cold
   instance.

`StreamedGlbVisualProvider` participates in the cold cache with no changes, since the
cold path stores the same `VisualChunkInstance` it already returns. The previous
revision's optional `park()`/`resume()` provider extension and the associated
`evictPrefetchIfIdle()` cold-guard are dropped as unnecessary.

#### Acceptance Criteria

- [ ] The second and subsequent crossings of a boundary do not rebuild a retained chunk.
- [ ] Cold areas never exceed `coldCacheAreaChunks`; transitions are retained and are
      never evicted by capacity pressure.
- [ ] Asset ref-counting remains balanced: `retain`/`release` pairs and a single
      `dispose()` per instance across repeated park/remount/evict cycles.
- [ ] Gate and occlusion hooks are not duplicated or left registered while cold.
- [ ] Delayed loads, cancellation, context loss/restore, and final disposal remain safe.
- [ ] Dev stats expose cold residency and build counts.
- [ ] Runtime memory remains within the measured mobile budget.
- [ ] `npm run check` passes.

#### Risks & Mitigations

- **Risk:** Cold chunks retain CPU/GPU resources and increase memory.
  **Mitigation:** Measure per-kind cold cost on the target device; transitions are
  cheap, so the tunable cost is the area capacity. Reduce capacity or disable parking
  for heavyweight areas if needed.
- **Risk:** The cold path and the dispose path diverge over time.
  **Mitigation:** The cold path reuses the same hooks and the same `dispose()`; only the
  eviction decision differs. Cover both with regression checks.

---

### P3 — Measure residual enemy-view reconstruction; add only bounded reuse if justified

**Impact:** Conditional | **Effort:** Low for measurement, Moderate for reuse |
**Addresses:** RC-4

**Device evidence:** no large kill spike was perceived, the activation maximum stayed at 2,
and average view-construction cost was low. Stage 2 is not justified yet. Maxima of 7 and
18 disposals remain relevant, but maximum disposal CPU must be measured before acting.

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

### P4 — Withdrawn: no terrain tessellation change

**Impact:** None (withdrawn) | **Effort:** — | **Addresses:** RC-6 (measurement only)

The previous revision proposed reducing meadow divisions from 112 to 48, and non-meadow
X/Z divisions from 28/20 to 20/16. **This change is withdrawn and must not be
implemented.**

- At 112 divisions, Greenhaven's 84 m visual mesh has ~0.75 m grid cells; at 48 it would
  have ~1.75 m cells. The lake-shore ramp is only ~0.7 m wide, so the coarser grid
  produces a jagged shoreline, and roads, walk surfaces, and props authored against the
  current heights start to clip or float, especially in narrow areas.
- The terrain's current look and feel is treated as an invariant; the visual risk is not
  worth an unproven CPU saving.

RC-6 remains **measurement-only**: Phase 0 records terrain generation and dressing
durations alongside the other per-phase build timings. If and only if those timings show
terrain generation is a material frame cost, revisit it with height-preserving approaches
(for example, region-split generation inside P1's frame budget, or caching the generated
geometry via P2) rather than reducing base divisions. Any revisit requires visual
sign-off on narrow areas (Greenhaven lake shore, rift transitions) before implementation.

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

The larger prefetch window also gives P1's build window — including the pre-compile and
texture warm-up from RC-7 — time to finish before the chunk becomes visible.

#### Acceptance Criteria

- [ ] Dev stats show neighbor prefetch/build starting earlier.
- [ ] P1's amortized build, pre-compile, and texture warm-up complete before the chunk
      is needed in normal movement; no visible pop-in or boundary freeze is introduced.
- [ ] Mount=30/unmount=40 hysteresis prevents residency flicker.
- [ ] Memory with the extra residency time remains within the measured mobile budget.
- [ ] PR #91's enemy activation budget is unchanged.

#### Risks & Mitigations

- **Risk:** More chunks remain resident for longer.
  **Mitigation:** Measure the combined mounted + cold-cache memory after P2 and tune
  distances/capacity together rather than assuming a fixed resident-chunk count.

---

### P6 — Reduce composer MSAA; treat any bloom reduction as an explicit extra

**Impact:** Moderate | **Effort:** Low | **Addresses:** RC-5

**Device evidence:** Full and Reduced captures confirmed the expected ~2.04× pixel-count
ratio, but scene residency, enemies and post-processing also changed. They do not support
an MSAA or bloom quality decision.

#### Problem

`PostStack` renders into HalfFloat composer targets with `samples: 4` MSAA, then runs
`UnrealBloomPass`. **The bloom pass already runs its blur chain at half the composer
resolution internally** (`UnrealBloomPass.setSize` derives half-sized render targets), so
the previous revision's 0.5-size override would have moved the chain to quarter
resolution, not the intended half. Bloom remains a per-frame GPU cost, but the larger
untested lever is the 4× MSAA on full-sized HalfFloat targets, which is paid for every
texel of the main render.

#### Specification

**Files:** `src/rendering/PostStack.ts`, `src/data/balance.json`, `src/config.ts`

1. Make the composer render target's MSAA sample count configurable:
   `visualStreaming.composerMsaaSamples` (default 4, candidate 2). The target is created
   in the `PostStack` constructor, so treat a sample-count change as a target rebuild
   followed by `composer.setSize`, not a live mutation.
2. Profile 2× against 4× on the target device with portrait captures: measure GPU frame
   time and check edge quality on thin geometry (gate railings, tree silhouettes, prop
   edges). Resize/rotation and context restore must rebuild with the same sample count.
3. Optionally, and only if the MSAA reduction is insufficient, reduce the bloom chain
   below its built-in half resolution via a `visualStreaming.bloomResolutionScale`
   applied in `PostStack.setSize` after every composer resize (`EffectComposer.setSize`
   calls `setSize` on its passes, so the override must stay after the composer call).
   **Semantics:** 1.0 keeps the built-in half-resolution chain; 0.5 yields a
   quarter-resolution chain. This is a further quality cut beyond the built-in halving,
   so it requires explicit before/after visual comparison at strength 0.4/threshold
   0.85 before landing.

#### Acceptance Criteria

- [ ] 2× MSAA shows acceptable edge quality on portrait captures and a measured GPU
      saving; the sample count is tunable and survives resize/rotation and context
      restore.
- [ ] Any bloom resolution change is evaluated with the built-in half-resolution chain
      in mind: the actual candidate is quarter resolution, and the visual comparison
      must confirm it is acceptable.
- [ ] Reduced quality mode remains unaffected when bloom is disabled.
- [ ] `npm run check` passes.

#### Risks & Mitigations

- **Risk:** 2× MSAA introduces visible aliasing on thin geometry.
  **Mitigation:** Keep the sample count tunable and decide from captures; the fallback
  is the current 4×.
- **Risk:** A later composer resize overwrites a custom bloom size.
  **Mitigation:** Apply the bloom size after every composer resize and test rotation,
  viewport changes, and context restoration.

---

### P7 — Raise asset cache budget only if traces show eviction thrashing

**Impact:** Low–Moderate | **Effort:** Trivial (config-only) | **Addresses:** RC-3

**Device evidence:** evictions rose from 0 to 342 alongside repeated rebuilds, which is
consistent with churn. The captures do not identify same-asset eviction/reactivation pairs,
so they do not yet justify increasing the budget.

#### Problem

The 64 MB budget counts **decoded memory**: `estimatedAssetBytes()` sums geometry
buffers and decoded texture bytes including mipmaps. File sizes are not comparable —
one 2048² RGBA texture is ≈22 MB decoded with mipmaps — so the budget holds
significantly fewer assets than the ~48 MB file inventory suggests, and neither figure
proves or disproves thrashing. Whether eviction is hurting remounts is a hypothesis
until cache traces show repeated eviction and reactivation of the same assets.

#### Specification

**File:** `src/data/balance.json`

First capture the existing cache snapshot — estimated bytes, unused bytes, evictions,
and subsequent reactivations — during repeated boundary crossings. If the same needed
assets are being evicted, test:

```json
"assetCacheBudgetMiB": 96
```

Treat 96 MB as a measurement candidate, not an automatic production increase. Judge the
working set by the snapshot's estimated (decoded) bytes, never by file sizes.

#### Acceptance Criteria

- [ ] Traces demonstrate reduced eviction/reload cycles at the larger budget.
- [ ] Runtime CPU/GPU memory is measured on the target device and remains acceptable.
- [ ] Download payload remains within the project's separate <500 MB requirement; the
      runtime asset cache must not be conflated with download payload.
- [ ] Repeated crossings do not re-request/re-parse assets solely because of avoidable
      cache eviction. Service-worker hits must be distinguished from network downloads.

#### Risks & Mitigations

- **Risk:** A larger cache consumes memory without improving frame pacing.
  **Mitigation:** Keep 64 MB if traces do not show thrashing; tune from the measured
  decoded working set, not file sizes.

---

### P9 — Minion navigation cost: original proposal superseded; measure before optimizing

**Impact:** Unknown | **Effort:** Low for measurement, Moderate for any later optimization |
**Addresses:** the reported sustained idle-FPS hypothesis

#### Status and corrected scope

The original suggestion was to restrict minion polling/target selection to one area instead
of the whole map. **That suggestion is superseded as a standalone proposal.** Open draft
[PR #94](https://github.com/ThibaultRT/Infuse-evergrowth/pull/94) already proposes changing
candidate selection to living targets in the minion's current area, then only the next unlocked area
when the current area is clear. It must not be duplicated by a separate performance PR.

PR #94 reduces the **candidate count**, not the **polling frequency**: the 1.5-second route
refresh and `WorldNavigation.nearestRoute()` graph search remain. Merged PR #93 avoids
replacing an unchanged path, but still computes the candidate route before that check.
Consequently, PR #94 may reduce CPU cost, but its effect is unmeasured and it is not in the
merged baseline at this revision.

The device follow-up produced 30–55 FPS while standing idle with an active minion and did
not reproduce the earlier sustained 18 FPS. A continuous five-minute no-input interval was
not verified, so the anti-idle transition was not observed. The earlier drop cannot be
assigned to the minion alone.

#### Specification

**Stage 1 — instrument before changing behavior:**

1. Add dev-only total/maximum timings for session simulation, runtime updates, minion AI,
   and navigation; record navigation call count, candidate count, and each active minion's
   area/mode relative to the hero.
2. Record worst-frame duration alongside these counters, plus hero auto-attack activity and
   save duration, so remote combat can be distinguished from rendering/compositing cost.
3. Capture the same idle and remote-combat routes on the latest `main` after PR #94 merges.
   Record a continuous no-input interval automatically so the anti-idle transition does not
   require a disruptive input.
4. Compare against the stats overlay hidden as well as visible; the large mobile overlay is
   a possible confound, not a proven cause.

**No production behavior change is authorized by Stage 1.**

**Stage 2 — only if traces show material navigation cost:**

- Avoid computing a replacement route when the existing living target and path remain valid,
  especially while already in attack range. Any change to the 1.5-second interval must be a
  measured, tunable decision rather than an assumed win.
- Evaluate cached target-node lookups or an earlier graph-search exit. Current/next-area
  candidate restriction belongs to PR #94 and is not a new P9 implementation task.
- Preserve cross-area minion simulation, stable kill ownership, sequential area progression,
  combat responsiveness, and the anti-idle safeguard. Do not disable remote simulation merely
  to improve the hero's frame rate.

#### Acceptance Criteria

- [ ] Device traces demonstrate a material CPU/frame-pacing benefit before Stage 2 is approved.
- [ ] PR #94's Area 1 → 2 → 3 → 4 target sequence and all existing minion regressions remain valid.
- [ ] Active minions and engaged enemies continue simulating across unlocked areas without mounted views.
- [ ] Worst-frame and average FPS improve without unacceptable target staleness, stuck movement, or combat delay.
- [ ] `npm run check` passes.

---

## Implementation Order

Each code phase should be a separate PR with a `package.json` version bump per
`AGENTS.md`. Device measurement is an entry criterion, not a final afterthought.

### Phase 0 — Device-readable timing baseline (no behavior change)

**Status:** instrumentation implemented by PR #92; baseline partially captured in
[`1-graphics.md`](../1-graphics.md). Cold counts arrive with P2. Worst-frame, simulation/
navigation, actual-memory and cold-load measurements remain outstanding.

- Add dev-only per-phase build timings (prefetch, terrain, props, scatters, dressing,
  total build) plus the cache snapshot (estimated/unused bytes, evictions) and
  residency/cold counts to the dev stats, readable on the iPhone target rather than
  only in desktop consoles.
- Capture the post-PR #91 baseline: initial area entry, repeated boundary crossings,
  and nearby combat.
- These timings gate every later phase: they decide whether terrain or dressing need
  splitting (P1 item 5) and provide the before/after evidence for each phase.

### Phase 1 — Cheap win

**Status:** P0 implemented by PR #92.

- **P0** — Hoist shared-material preparation to model load. Low risk, no visual change,
  removes per-placement shader revalidation.

### Phase 2 — Fix the primary mount spike

**Status:** next evidence-backed candidate. Start with P1 and worst-frame measurements.
Evaluate P5 in the same device series, but do not increase distances automatically because
estimated world assets already reached 171–250 MiB.

- **P1** — Time-budgeted amortized build with cancellation, progressive root assembly,
  and pre-compile/texture warm-up before first appearance.
- **P5** — Increase prefetch/mount distances in the same PR, validated against P1 traces.

### Phase 3 — Avoid paying for the same build repeatedly

**Status:** follow P1 with a bounded, memory-gated experiment; rebuild counts justify measuring it.

- **P2** — Cold cache with the simplified detach/reattach path: area-only capacity,
  transitions always retained, no provider API change.

### Phase 4 — Address measured residual costs

- **P3 Stage 1** — review enemy-view counters; current evidence does not justify Stage 2.
- **P6** — Composer MSAA 4×→2× only after a controlled device comparison; bloom reduction
  remains a separate visually validated extra.
- **P7** — asset cache budget only after same-asset eviction/reactivation traces show thrashing.
- **P9 Stage 1** — measure minion simulation/navigation after PR #94 merges; the original
  whole-map candidate restriction is superseded and must not be reimplemented.

P4 stays withdrawn regardless of phase; terrain is revisited only through
height-preserving approaches, and only if Phase 0 timings prove terrain generation is a
material cost.

---

## Balance Schema

### Existing PR #91 Field to Preserve

```json
"enemyActivationBudgetPerFrame": 2
```

### Proposed Resulting Shape

This example combines the existing fields with the candidates above. It is not a request
to change every value unconditionally; P3, P6's bloom option, and P7 remain
evidence-gated.

```json
"visualStreaming": {
  "assetCacheBudgetMiB": 64,
  "destinationPrefetchMeters": 50,
  "destinationMountMeters": 30,
  "destinationUnmountMeters": 40,
  "enemyActivateMeters": 46,
  "enemyDeactivateMeters": 54,
  "enemyActivationBudgetPerFrame": 2,
  "coldCacheAreaChunks": 2,
  "buildFrameBudgetMs": 8,
  "buildBatchCap": 40,
  "composerMsaaSamples": 4
}
```

Notes:

- `assetCacheBudgetMiB` stays 64 unless P7 traces justify the 96 candidate.
- `coldCacheAreaChunks` limits only area chunks; transitions are always retained and
  are not counted against it.
- `buildFrameBudgetMs` replaces the previous revision's fixed `buildBatchSizes`;
  `buildBatchCap` is only a pathological-case safety cap.
- `composerMsaaSamples` defaults to the current 4; 2 is the P6 candidate.
- Add `bloomResolutionScale: 0.5` only if the P6 quarter-resolution candidate is
  approved after visual validation.

If P3 Stage 2 is justified, add separately:

```json
"enemyViewCacheCapacity": 4
```

The withdrawn `enemySyncIntervalHz` proposal and the withdrawn `terrainDivisions` change
are intentionally absent. Extend `VISUAL_STREAMING` in `src/config.ts` only for values
consumed through that config object, and avoid introducing import cycles into
renderer-neutral data/domain modules.

---

## Verification Plan

### Automated

- [ ] `npm run check` passes after each code phase: build, code-review regressions,
      review-fix regressions, minion validation, and release validation.
- [ ] Add focused regression coverage for chunk-build cancellation, cold-cache
      retain/release and hook balance, the P0 material-preparation hoist, and any
      approved enemy-view reuse generation reset. Documentation-only revisions do not
      require a version bump.

### Manual (desktop + mobile viewport 390×844)

- [ ] Walk back and forth across the A01→A02 boundary 5 times; after a chunk is cold
      cached, later crossings do not rebuild it (P2).
- [ ] Walk slowly toward a boundary; device traces show amortized build work and the
      completed chunk mounts without a partial-visual pop-in (P1/P5).
- [ ] After an amortized build, the chunk's first visible frame shows no shader-compile
      or texture-upload spike in the frame graph (P1 pre-compile).
- [ ] Enter an area with many nearby spawns; proximity activation remains capped at 2
      per frame, nearest first, and combat activation remains immediate (PR #91/P3).
- [ ] Stand near the enemy activation/deactivation hysteresis threshold; record view
      constructions/disposals before deciding whether P3 Stage 2 is justified.
- [ ] Monitor dev stats for FPS, calls, triangles, mixers, geometries, textures,
      resident/cold chunks, pending loads, cache bytes, and build timings.
- [ ] Compare 2× vs 4× MSAA portrait captures before adopting the P6 candidate; any
      bloom-scale change is compared with the built-in half-resolution chain in mind.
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
- No terrain division or tessellation reduction; the current terrain look and feel,
  especially in narrow areas such as the Greenhaven lake shore, is an invariant
  (P4 withdrawn).
- No new provider lifecycle API: the cold cache reuses the existing
  `VisualChunkInstance`, mount/unmount hooks, and `dispose()` path (P2).
- No reverting PR #91's effect pooling, DOM write avoidance, lightweight HUD
  projections, respawn throttling, or persistence coalescing.
- No unbounded pre-warming of all 131 enemy views and no global 5 Hz enemy-sync
  throttle in the current plan.
- No delaying on-demand combat presentation to satisfy a proximity budget.
- No duplicating PR #94's current/next-area candidate targeting, and no disabling remote
  minion simulation as a performance fix (P9).
