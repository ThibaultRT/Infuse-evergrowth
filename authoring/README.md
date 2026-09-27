# World authoring workspace

The game world is authored as renderer-neutral TypeScript under `src/data/world/`.
Those layouts are the only source of placement transforms. The renderer and the
pure collision compiler consume the same named placements.

## Local development library

Run:

```bash
npm run authoring:assets:capture -- another-example
npm run authoring:assets:audit -- another-example
```

The capture command validates the prototype shape, preserves all public assets and
their relative dependencies, copies reference renders/source/provenance, backs up
the prior local Three.js Editor source, and writes SHA-256 plus byte size for every
captured file.

While the source folder exists, the audit verifies both capture integrity and exact
source parity. After `another-example/` is deliberately deleted, the same audit
continues to verify every preserved file against the captured SHA-256 inventory.

```text
authoring/local/world-development/
├─ source-assets/another-example-public-assets/
├─ references/
│  ├─ Layout.png
│  ├─ general-layout.png
│  ├─ iphone-preview.png
│  ├─ world-layout.glb
│  └─ prototype-source/
├─ provenance/
│  ├─ ASSET-LICENSES.md
│  └─ upstream-license-files/
├─ legacy-three-editor-source/
└─ inventory.json
```

`authoring/local/` is ignored by Git. Never flatten raw glTF trees or use this
directory from production code. Keep irreplaceable local creative sources backed up
outside the repository.

## Runtime promotion

`src/data/world/world-assets.json` maps semantic asset keys to captured sources or
already-tracked project assets and their normalized runtime filenames. Promote the
active catalog with:

```bash
npm run authoring:assets:promote -- --all
npm run authoring:assets:verify
```

Source `.gltf` dependency trees are repacked as self-contained GLBs. Only assets
referenced by accepted layouts belong under `public/assets/world/`; the generated
manifest records source/runtime hashes. Do not copy full packs into `public/`.
For a project-owned asset that is already under `public/`, use
`sourceRoot: "public"` with matching source and runtime paths. Promotion then
records and verifies the existing file without creating a duplicate.

## Preview, validation and debug GLB

```bash
npm run authoring:viewer
npm run authoring:world:validate
npm run authoring:world:capture
```

The browser preview uses the production `WorldBuilder` and
`WorldCollisionCompiler`. It provides chunk visibility, asset resolver switching,
stable-name search/picking, collider/spawn/gate-clearance overlays, camera presets,
statistics, and validation.

The capture command uses an installed Chromium browser to write:

```text
authoring/generated/captures/general-layout.png
authoring/generated/captures/iphone-12-area-a01.png
authoring/generated/captures/iphone-12-area-a02.png
authoring/generated/captures/iphone-12-area-a03.png
authoring/generated/debug/assembled-world-debug.glb
```

World validation remains human-led and manual-first. Browser smoke tests are tools for a human reviewer, not a requirement that an AI agent play the game live during world generation. Prefer deterministic validators, inspection, and manual playtesting over token-heavy live gameplay sessions.

The assembled GLB contains stable prop names and `COLLIDER_*` helpers. It is for
inspection in Three.js Editor or other glTF tools and never ships as the runtime
world. If `A03_Corner_SW` needs a 90-degree rotation, change that named entry in its
typed layout and regenerate; edits made inside the debug GLB do not round-trip.

Wall runs use physical `from`/`to` boundaries plus the unscaled GLB
`moduleLength`. The generator applies placement scale, derives the required count,
and aligns modules edge-to-edge; split runs can align directly to either side of a
gate while `startIndex` keeps stable sequential debug names. Area layouts may use
named `terrainCutouts` to lower overlapping terrain beneath a shared water surface
without changing the river or bridge elevation.

Legacy area floors use named `terrainRegions` to stop primary geometry at shared
playable seams while retaining the larger chunk bounds for streaming. Transition
regions are material-matched underlays: they fill a neighbour that has not mounted
yet, but use depth bias so mounted primary ground always wins without coplanar
flicker. Adjacent transition owners partition the river at world X=36.

The A01/A02 woodland bridge has a semantic `walkSurface` profile and a hinged
`gate` definition in its prop catalog entry. Its one placement supplies rendering,
rail and door collision, and the floor used by hero/enemy movement. The 12 m deck
crosses the transition at Y=1.65; 3 m timber approaches descend to each bank.
The adjacent areas derive riverbed/landing terrain cutouts and scatter exclusions
from that transition. No mesh raycasts determine gameplay elevation.

`npm run authoring:world:validate` also checks two-way traversal at 30/60 Hz,
continuous elevation, rail containment, and the progression lock. Run
`npm run authoring:world:smoke-runtime -- --woodland-bridge` for keyboard-driven
portrait captures of the closed gate, opened gate, deck, and both landings.
The capture command also produces `woodland-bridge.png` and
`iphone-12-woodland-bridge.png` using the production builder.

## Greenhaven reference layout

Area A01 follows `Layout.png` within its unchanged 72 × 72 m playable footprint:
a northwest lake cove, west rock escarpment, southern canyon, fountain plaza,
branching stone lanes, a southern village loop, cottage gardens and pine clusters.
The west future exit remains closed by the existing world boundary. Its south exit
now crosses the Area 4 rift through the S2 rib-vault bridge and its bone/iron land gate.

`src/data/world/greenhaven.json` owns the lake/rock footprints, plateau dimensions,
roads, plaza, gardens and scenic bridge dimensions. The pure layout and the Blender
exporter consume this same data. Walkable village ground remains at Y=0; only
impassable lake/cliff ground drops below it. The woodland bridge continues to use
its existing independent floor profile and boss lock.

Rebuild the landscape and nine small asset exports with the installed Blender:

```powershell
& 'C:/Program Files/Blender Foundation/Blender 5.2/blender.exe' --background --python scripts/world-assets/export-greenhaven.py
npm run authoring:assets:promote -- terrain.greenhaven village.rusticFence village.rusticFenceGate village.warmHomeA village.warmHomeB nature.greenhavenPineA nature.greenhavenPineB nature.greenhavenBoulder crossing.greenhavenFutureBridge
```

This saves an editable scene to `authoring/local/greenhaven/greenhaven.blend`.
The landscape uses three vertex-color batches, under 60k triangles / 5 MiB.
Warm-roof homes reuse the existing CC0 geometry and embedded recolored palettes.
Blender MCP was unavailable during this revision; the reproducible background
Blender exporter was used instead.

`authoring:world:validate` checks plateau height, all Area1 spawn/exit reachability,
scatter exclusions and the landscape export budget. `authoring:world:capture`
adds `area1-target-layout.png`. Run
`npm run authoring:world:smoke-runtime -- --greenhaven` to walk the village loop,
check the lake and future boundary, exercise persisted Full/Reduced and 30 FPS
settings, and verify playable loading fallback with the landscape request blocked.
`--greenhaven-shore` checks that the new pines and central fountain use the existing
occlusion fade to keep the followed hero visible.
These are desktop browser checks; a real iPhone performance pass remains necessary.

### Greenhaven foliage dressing

Area 1's small dressing assets reuse Kenney's CC0 Nature Kit (source URL and checksum
in `ASSET-LICENSES.md`). Save the ZIP under
`authoring/local/greenhaven/source/kenney_nature-kit.zip`, then run:

```powershell
& 'C:/Program Files/Blender Foundation/Blender 5.2/blender.exe' --background --python-exit-code 1 --python scripts/world-assets/prepare-greenhaven-dressing.py
node scripts/world-assets/optimize-greenhaven-dressing.mjs --tool-root <gltf-transform-installation>
node scripts/world-assets/promote.mjs nature.greenhavenGrassPatch nature.greenhavenShrubA nature.greenhavenShrubB nature.greenhavenMushrooms nature.greenhavenLog nature.greenhavenStump
npm run authoring:world:capture -- --greenhaven
```

`greenhavenDressing.ts` reserves the actual curved lanes, encounters, homes, plaza,
pit and garden clearings. Grass patches derive from accepted tree transforms.
The six assets use one vertex-color material each, no textures, and less than
160 KiB combined. Runtime batches the small foliage; inspection mode keeps named
editable roots. Tree occlusion stays individual. The focused static capture uses
the runtime builder and never starts gameplay or writes saves. World validation
checks route reachability, curved-road/rift clearance, budgets and batch transforms.

## Highwood reference layout

Area A02 follows the northern woodland in `Layout.png`: darker forest soil, more
leafless trees than pines, winding stone trails, timber lookouts, rocky northern
and western edges, and an irregular planted riverbank. Its 144 × 48 m playable footprint,
world root, existing encounters, progression and both gate connections are retained.
`highwood.json` owns the terrain bounds, rock footprints and paths; `highwood.ts`
provides their pure collision and road values. The adjacent transitions own the
water and bridge approaches, including the cutouts in Area A02's visual apron.

`highwoodDressing.ts` reserves the sampled curved paths and encounter clearings,
spaces trees across scatter groups, and arranges understory around accepted trees,
deadwood and named thickets. Shrubs, grass and mushrooms reuse the promoted Kenney
Nature Kit assets; dark logs and stumps reuse the supplied Area 4 wood. Small foliage
uses four runtime instance batches while trees retain individual occlusion fades.
The `shore` profile in `highwood.json` replaces the old row of pebbles with a low wet
shelf and unequal planted pockets. Its visual lip lies over the existing blocked
river margin; bridge openings, river collision and gameplay elevations are unchanged.
The bank borrows the resident forest textures using matching UVs, without adding an
image download or duplicating GPU textures.

Run `scripts/world-assets/export-highwood.py` through Blender MCP, setting `__file__`
to that script's absolute path. Background Blender can run the same script with
`--background --python`. It creates a separate scene and writes an editable local
copy without resetting the open file. Before the first export on a fresh checkout,
download the Quaternius source documented in `ASSET-LICENSES.md` to
`authoring/local/highwood/source/CygapExMf5.glb`; the exporter verifies its SHA-256.
The other source geometry comes from the tracked local KayKit/Kenney archives and
the already-promoted Greenhaven pines.

For a terrain-only revision, run the exporter with `-- --landscape-only`. This
updates just `highwood-landscape.glb` and preserves an editable
`authoring/local/highwood/highwood-landscape.blend`; existing reusable GLBs stay intact.

Promote with:

```bash
npm run authoring:assets:promote -- terrain.highwood nature.highwoodBareA nature.highwoodBareB nature.highwoodBareC nature.highwoodPineA nature.highwoodPineB wilds.timberWatchtower
```

The capture command adds `area2-target-layout.png` and
`iphone-12-highwood-trail.png`. `authoring:world:validate` checks all Area 2
encounters and route destinations remain reachable, walkable ground matches the
simulation floor, and the landscape stays within four draws / 45k triangles / 4 MiB.
`authoring:world:capture -- --highwood` isolates Area 2 and its river transitions
using runtime batching, with overview, trail, both banks, Full/Reduced portrait
captures and missing-asset fallback checks. It writes `highwood-dressing-stats.json`.
`authoring:world:smoke-runtime -- --highwood` walks both crossings and the main trail,
captures portrait views, and checks persisted Reduced/30 FPS and missing-landscape
fallback. These browser checks do not replace real iPhone profiling.

## Fallen Keep reference layout

Area A03 follows the ruined castle in `Layout.png`: shattered ramparts on all four
sides, hollow corner towers, blue gatehouse banner remnants, a roofless keep and
chapel, small destroyed houses, a barracks, and connected stone courts. Its 72 × 72 m
playable footprint, root, existing gate connections and spawn IDs are retained.
A third gate now opens south to Area 4; both new rift crossings require its existing
boss victory. Walking remains at Y=0 away from the authored bridge approaches;
paving is a cosmetic surface dressing.

`src/data/world/fallen-keep.json` owns masonry dimensions, building wall segments,
roads, outer cliff dimensions and seven reserved encounter spots. The Blender
exporter and semantic collision proxies consume those same values. Building
interiors and entrances are open; ruined perimeter walls remain barriers. Corner
placements are calculated from the shared tower pivot so their two arms stay on the
straight-wall axes. A collision-free surface below the eastern cliff continues past
runtime fog to conceal the finite terrain edge at wide landscape viewports.

The reserved spots are Gate Court, Ash Court, Chapel, Keep Hall, Smithy, Barracks
and East Court. Their stable `A03_Encounter_*` IDs, centers and clear radii can be
used by future spawn authoring; they do not create enemies or change saves.
The viewer's **Spawns / reserved spots** overlay shows turquoise clearance rings.

Run `scripts/world-assets/export-fallen-keep.py` through Blender MCP with its
absolute path as `__file__`. It creates an isolated scene and writes
`authoring/local/fallen-keep/fallen-keep.blend`. On a fresh checkout, download the
CC0 Castle Kit archive documented in `ASSET-LICENSES.md` to
`authoring/local/fallen-keep/source/kenney_castle-kit.zip` before exporting.
Run `scripts/world-assets/optimize-fallen-keep.ps1` after export for lossless
glTF Transform deduplication and pruning; it does not add runtime dependencies.
Promote the ten exports with:

```bash
npm run authoring:assets:promote -- terrain.fallenKeep ruin.curtainA ruin.curtainB ruin.cornerTower ruin.gate ruin.cottage ruin.barracks ruin.chapel ruin.keepHall ruin.siegeDebris
```

`authoring:world:validate` checks every existing encounter, building interior,
both gate approaches, the reserved clear radii and a 6 MiB / 85k unique triangle
asset budget. `authoring:world:capture` adds `area3-target-layout.png` and
`iphone-12-fallen-keep-court.png`. `authoring:world:smoke-runtime -- --fallen-keep`
walks both gates, the chapel and barracks, checks the south barrier, captures the
eastern wall at a 924 x 453 landscape viewport and camera distance 15, and exercises
saved Reduced/30 FPS and missing-terrain fallback. These browser captures are not a
substitute for real iPhone performance measurements.

### Fallen Keep courtyard dressing

`src/data/world/fallenKeepDressing.ts` owns the short smithy alley walls, staggered
barracks passage, south-facing eastern enemy pocket, and named storage/wreckage
clusters. The pocket contains the existing `area3-uncommon-02` spawn; no spawn IDs,
rewards or gate rules change. Partitions reuse the existing ruined masonry at a
smaller uniform scale, so visual placement and collision remain shared. Small
stones and weeds are cosmetic and collect at walls rather than blocking paths.

The online source review selected CC0 Kenney Castle Kit and KayKit props already
held in the local source library. No new generated model is required. Reproduce
the fitted ballista with `scripts/world-assets/prepare-fallen-keep-dressing.py` in
Blender, then run `node scripts/world-assets/finish-fallen-keep-dressing.mjs
--tool-root <gltf-transform installation root>`. Promote `ruin.ballistaDebris`,
`ruin.barrelStack`, `ruin.crate`, `ruin.crateOpen`, `ruin.lumber`,
`ruin.wheelbarrow`, `ruin.barrel` and `ruin.siegeDebris` together. The finish script
preserves the warm village originals and supplies muted, matte derivatives for
the ruined keep.

`authoring:world:capture -- --fallen-keep` makes a focused overview and four
390×844 portrait captures, including Reduced scale and failed-prop loading checks.
These are static authoring views, not live gameplay trials. The deterministic
validator checks all 55 destinations with the runtime navigation graph, seven
reserved fighting spaces, 3 m clear corridor sections, and a route around the
enemy pocket wall. Manually check movement through all three routes, enemy/minion
chase and return, wall occlusion, an offline revisit, and real iPhone frame pacing.

## Area 4 authoring commands

[area4.md](../area4.md) owns the current design, spatial contract, asset fit,
status, and human review handoff. This section is the command reference for
rebuilding or checking the implemented Area 4 environment. Use only the commands
relevant to the changed component. `AGENTS.md` sets the design and validation scope.

The production viewer uses `WorldBuilder` and `WorldCollisionCompiler`; renderer-
neutral layouts remain authoritative for placement and collision. Local raw sources
and editable Blender scenes are under ignored `authoring/local/area4/`. Generated
captures are under ignored `authoring/generated/captures/`. Promote accepted assets
through `world-assets.json`; check `ASSET-LICENSES.md` for provenance.

| Component | Rebuild / focused check |
| --- | --- |
| Bridges and gates | `scripts/world-assets/export-area4-bridges.py`, `scripts/world-assets/optimize-area4-bridges.mjs`, `scripts/world-authoring/validate-area4-bridges.mjs`, capture flag `--area4-bridges` |
| Supplied throne | `scripts/world-assets/prepare-area4-throne.mjs`, capture flag `--area4-throne` |
| Terrain and rift | `scripts/world-assets/export-greenhaven.py -- --landscape-only` and `scripts/world-assets/export-fallen-keep.py -- --landscape-only` if northern landscapes change; capture flag `--area4-terrain` |
| Forest | `scripts/world-assets/prepare-area4-forest.mjs`, `scripts/world-assets/export-area4-forest.py`, `scripts/world-authoring/validate-area4-forest.mjs`, capture flag `--area4-forest` |
| Eastern fence and southern lake | `scripts/world-assets/export-area4-boundaries.py`, `scripts/world-assets/optimize-area4-boundaries.mjs`, `scripts/world-authoring/validate-area4-boundaries.mjs`, capture flag `--area4-boundaries` |

Run a focused capture with `npm run authoring:world:capture -- <flag>`. The
component scripts are reproducible exporters or validators; their options and asset
keys live in the scripts and `src/data/world/world-assets.json`. Use
`npm run authoring:assets:promote -- <asset-keys>` only for changed accepted assets,
then `npm run authoring:assets:verify`. For a changed implementation slice, run
`npm run build`; at slice acceptance run `npm run authoring:world:validate` and
`npm run validate:release`. The scripted runtime smoke command is available for a
human reviewer but is not an AI gameplay-trial requirement.

## Blender tool setup

For live edits, first call Blender MCP `get_objects_summary` and verify the intended
`.blend` is open; the default Camera/Cube/Light scene is not the project asset. MCP
`*_for_cli` tools start a separate background process. If they cannot find Blender,
set `BLENDER_PATH = "C:/Program Files/Blender Foundation/Blender 5.2/blender.exe"`
under `[mcp_servers.blender.env]` in `~/.codex/config.toml` and restart the server.
Until then, run the installed executable directly with
`--background --python-exit-code 1 --python <script>`. A failed background command
does not mean the live Blender session is unavailable.

## Ownership

- `src/data/world/**`: authoritative dimensions, layouts, prop catalog and asset map.
- `src/domain/world/**`: pure transforms, collision values/math/compiler.
- `src/rendering/environment/**`: assets, materials, geometry, builder and providers.
- `authoring/local/**`: ignored raw/reference material; never rewritten by the builder.
- `authoring/generated/**`: ignored reproducible captures and debug output.
- `public/assets/world/**`: tracked curated runtime assets only.

See `three-editor.md` for the spatial and inspection contract and
`ASSET-LICENSES.md` for shipped provenance.
# Minion presentation assets

Run the isolated preparation with:

```powershell
& 'C:/Program Files/Blender Foundation/Blender 5.2/blender.exe' --background --python-exit-code 1 --python scripts/world-assets/prepare-minions.py
node scripts/world-assets/promote.mjs minion.imp landmark.summoningPit minion.impColor1 minion.impColor2 minion.impColor3
node scripts/world-assets/validate-minions.mjs
npm run authoring:world:capture -- --minions
```

The supplied Imp GLB and FBX have a 55-joint rig but no clips. `MinionView` uses a
modest lowered-arm rest correction and procedural cosmetic motion. Real authored
clips can replace that fallback when supplied. The source +Z forward axis matches
the game's actor facing. Color IDs map to the three supplied numbered maps.

`src/data/world/minionPit.ts` is the sole placement/spawn/label transform: Area 1,
world `(6, 0, 4.5)`, yaw 0, 3 m diameter beside the fountain. It deliberately adds
no collision. The static viewer's `?minions` fixture loads only Area 1 and shows all
three variants for review; it never starts simulation or writes saves. Captures
cover 390×844 Full, Reduced, and failed-model fallbacks; residency checks cover
locked, remote, dead and re-entry snapshots. Real-device movement/performance
judgment remains manual. The runtime projected button opens the management panel
when the permanent minion unlock is present.
