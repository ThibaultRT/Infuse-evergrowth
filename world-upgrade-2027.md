# World upgrade 2027 — atmosphere, terrain, character presentation

## Outcome

Raise world and character presentation to the bar of comparable Unity-made mobile
idle ARPGs (Devour Idle RPG, Butcher Hero, Dark Hunter) while staying on the
Three.js renderer stack. No engine migration, no gameplay-rule changes, no new
save schema, no streaming/collision redesign.

## Why the reference games look "made"

Devour Idle RPG and Butcher Hero share one publisher and engine; all three games
get their look from four reproducible ingredients, none of them Unity-specific:

1. **One coherent asset family** — a single style, texel density and palette across
   heroes, enemies, props and ground.
2. **Baked ambient occlusion** — the Unity lightmapper look; flat-lit real-time
   geometry reads as programmer art.
3. **Heavy atmosphere** — fog matched to the sky, bloom, vignette, colour grading,
   filmic tone mapping.
4. **Flat gameplay ground, painted detail** — cliffs and verticality are props, not
   terrain slopes, so there are no seams or z-fighting to fight.

Current gaps against that bar: no tone mapping or post stack; tiling terrain
without baked AO or macro variation; cutout/seam workarounds in the procedural
grid (irregular-grid normals, polygon-offset underlays for coplanar seams); Area 4
solid-colour blockout ground; mixed character asset families.

## Asset sourcing rules (all phases)

- Base tiling textures come from curated PBR sets (ambientCG, PolyHaven, Kenney or
  licensed hand-painted packs) with provenance in `ASSET-LICENSES.md`.
- One project-wide texel density: 1 m of world = 512 px.
- Generative texture tools are used only for concept art and macro-variation
  masks, never for base tiling colour/normal maps.
- Every promoted GLB follows the area4.md fit contract: metres, +Y up,
  ground-centred pivot, applied transforms, runtime scale 1, named materials, and
  a recorded triangle/material/texture/byte budget.

## Phase 1 — Post-processing and atmosphere (remote code session)

Rendering-only slice. No new assets, no data or gameplay changes.

### Work items

1. **Tone mapping.** `renderer.toneMapping = ACESFilmicToneMapping` with one
   globally tuned exposure. Per-area mood comes from fog and grade, never from
   per-area exposure.
2. **Post stack** (three/examples/jsm, no new dependencies):
   `EffectComposer` with RenderPass → `UnrealBloomPass` (subtle: threshold ~0.85,
   strength 0.3–0.5) → grade/vignette `ShaderPass` → `OutputPass`. Tone mapping and
   sRGB conversion happen once in `OutputPass`; the existing pipeline's explicit
   conversions are removed so they are not applied twice.
3. **Per-area atmosphere table** authored as plain data keyed by area ID (fog
   colour/near/far, grade tint and strength, sky-gradient stops):
   - A01 meadow: current sky family, warm grade.
   - A02 ashwood: desaturated green-grey.
   - A03 fallen keep: cool stone.
   - A04 burned forest: near-black sky/fog with ember tint.
   `syncLighting` consumes the table for the current area. Start with a hard switch
   on area change; add smoothing only if the pop is judged unacceptable.
4. **Sky.** Replace the solid `scene.background` colour with a two-stop gradient
   dome shader; fog colour matches the horizon stop so terrain edges dissolve
   instead of meeting a void.
5. **Shadows.** `PCFSoftShadowMap` with tight directional shadow-camera bounds
   following the hero, updated from the render-loop follow, never from gameplay
   state. Audit the current sun/shadow configuration before adding anything.
6. **Quality modes.** Reduced disables bloom and the grade pass and keeps tone
   mapping, sky and fog; Full enables everything. Existing DPR caps (Full 2,
   Reduced 70%), saved preferences, Smooth/30 FPS and the dev statistics toggle
   are preserved. No new modes.
7. **Composition boundary.** The stack lives in a focused module (for example
   `src/rendering/PostStack.ts`), wired and ordered in `Game.ts`, disposed with the
   renderer. `Game.ts` stays composition-only.

### Constraints

- No `src/domain`, `src/systems`, or save changes; `GameEvents` untouched; the
  simulation stays renderer-independent.
- The WebGL context-loss path must still work: verify the restored context
  rebuilds composer render targets.
- Dev renderer statistics remain meaningful under the composer.
- `npm run build` (tsc + Vite) stays clean.

### Acceptance evidence

- Before/after portrait screenshots (390×844 emulation) per area in Full and
  Reduced.
- Renderer stats before/after (calls, triangles, active mixers) noting the extra
  passes in Full.
- Manual checks: background/foreground recovery, context loss, resize/rotation,
  quality-preference persistence.
- Real-device measurements belong in the `1-graphics.md` record, not here.

## Phase 2 — Area 4 ground rework (desktop Blender session)

Replace the solid-colour blockout ground with an authored, textured, AO-baked
ground GLB. Walkable ground stays flat at Y=0 per the `area4.md` contract; rift
cutout, banks, lava basins, lake shore and every named placement are unchanged.

### Authoring steps

1. Ask the user for a 2D reference or approved direction before modeling
   (`AGENTS.md` rule).
2. Model in Blender at world scale from `area4-blockout.json` (156 × 60 m visual
   footprint, coordinates per `three-editor.md`). Gentle sculpting only outside
   the playable floor; the playable surface stays Y=0.
3. Texture-paint or splat-paint the ground: charcoal/ash base with ember accents,
   consistent with the existing Area 4 palette and the project texel density.
4. Bake AO into vertex colours and multiply it in the material; verify in
   `npm run authoring:viewer`.
5. Export GLB per the fit contract. Provisional budget pending device profiling:
   ≤40k triangles, ≤4 materials, ≤4 MiB, 1K textures.
6. Promote through `world-assets.json`; provenance in `ASSET-LICENSES.md`; raw
   source under ignored `authoring/local/area4/` with a backup outside Git; keep
   the current blockout ground as the cosmetic-failure fallback.
7. Rift banks, both bridges, gates, throne apron and lava basins keep their
   existing GLBs and named placements. The new ground must not overlap the rift
   opening, bridge decks or the lava-transition plane; it inherits the same
   cutout discipline the procedural mesh had.

### Acceptance

- `npm run authoring:viewer` walk: rift edges, both bridges, both groves, throne,
  lava basins, east fence; no new z-fighting; occlusion fades still work in Full
  and Reduced.
- `npm run authoring:world:build-debug` assembles with the new asset; world and
  release validators pass.
- The manual playtest checklist in `area4.md` still applies unchanged.

## Phase 3 — Areas 1–3 ground quality (after Phase 2 review)

Decide between:

- **A. Keep the procedural heightfield mesh** and add a splat shader
  (4-way blend from a painted splatmap), triplanar mapping on slopes, macro
  variation, and baked-AO vertex colours.
- **B. Repeat the Phase 2 GLB pipeline** per area (greenhaven, highwood, fallen
  keep).

Decide from Phase 2 evidence: authoring cost, payload/load impact, visual gain.
Do not run both in parallel.

## Phase 4 — Character family and animations

1. **Commit to one asset family** for hero, minions and enemies. Decision point
   for the user: Synty POLYGON purchase vs unified Quaternius/KayKit vs a small
   commissioned set. No mixed families within one scene; this decision precedes
   any modeling.
2. **Optional A/B:** `MeshToonMaterial` with a 3-step gradient ramp plus rim light
   versus current standard materials. Decide once from side-by-side captures,
   then apply project-wide.
3. **Animations via Mixamo** (free): idle, walk, run, slash/blunt/pierce attacks,
   hit reaction, death. Retarget in Blender (Blender 4.x retargeting or Rokoko),
   embed clips in the GLBs, and drive them through the existing `AnimationMixer`
   in `AnimatedHumanoidView`.
4. **Upper/lower body split** for attacks (roadmap item 3): author separate
   upper-body and locomotion clips and blend them per body mask so movement
   continues during attacks.
5. **Hit feedback:** emissive flash on hit, brief squash on impact, short
   anticipation frames before swings.
6. Equipment visuals keep deriving from equipment data; no gameplay coupling.

## Non-goals

No engine migration; no streaming or collision redesign; no changes to gameplay
rules, progression or saves; no AI-controlled live gameplay trials.

## Slice rule

One phase = one slice = one PR with a `package.json` version bump per `AGENTS.md`.
Phase 1 runs remotely; Phase 2 needs the desktop Blender workflow; Phase 3
follows Phase 2's decision; Phase 4 starts with the asset-family decision.
