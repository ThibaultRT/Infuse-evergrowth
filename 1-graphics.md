# 1 — Graphics validation and performance

## Outcome

Ship the implemented graphical stack with measured evidence on the minimum target: iPhone 12 portrait at 390×844 CSS pixels.

## Device evidence — GitHub Pages stats build

### Source and limitations

The first evidence set is the five-screenshot series `IMG_5249` through `IMG_5253`, captured in the order below from the PR #92 stats-enabled GitHub Pages deployment. The follow-up idle observation was reported separately; its build was not recorded.

The iPhone model, iOS version, network conditions, and device temperature were not recorded. These are overlay snapshots, not continuous frame traces: FPS is a short rolling average, and the screenshots do not establish minimum FPS, frame-time percentiles, actual process memory, or cold-load time. The large stats overlay may itself affect mobile compositing.

### Screenshot measurements

| Capture | FPS | Calls / triangles | Views / mixers | Estimated world MiB / evictions | Notable evidence |
|---|---:|---:|---:|---:|---|
| 1. Boot, Reduced/Smooth | 40 | 281 / 1,062,491 | 29 / 19 | 171 / 0 | A01 build #1: 447 ms, including 417 ms prefetch, 9 ms terrain and 17 ms scatter. Initial transition: 611 ms, including 609 ms prefetch. |
| 2. After killing enemies | 50 | 328 / 1,232,319 | 40 / 14 | 250 / 34 | Maximum 2 activations and 1 disposal; view CPU averaged 0.01 ms/frame. A02 build #1: 19 ms. No large kill spike was perceived. |
| 3. After using Spawn repeatedly | 49 | 301 / 854,106 | 36 / 16 | 236 / 71 | Maximum 7 disposals. A04 build #1: 42 ms, including **18 ms terrain + 23 ms props**. |
| 4. After running through all areas | 38 | 245 / 567,981 | 29 / 1 | 195 / 245 | Settings was open, still Reduced/Smooth. Maximum 18 disposals. Recent transition builds included #2 at 12 ms and #3 at 6 ms. |
| 5. Full/Smooth, repeated A01↔A04 | 50 | 409 / 1,379,014 | 36 / 15 | 236 / 342 | Transition builds reached #3 at 100 ms and #4 at 28 ms, dominated by 99 ms and 27 ms prefetch respectively. |

All five captures showed `loading none` and zero pending enemy model loads. The displayed maximum remained 2 total activations per frame; no capture showed the proximity cap being exceeded. Estimated world assets ranged from 171 to 250 MiB while evictions rose from 0 to 342 and visible transition build counts increased.

The Reduced buffer was 546×1115; Full was 780×1594, approximately **2.04× the pixels**, matching the expected 70% linear scale. This validates the resolution setting, but the captures are not a controlled Full-versus-Reduced GPU comparison: residency, enemies, and post-processing also changed.

**Memory accounting:** the MiB values are estimated decoded world-asset resources, not download payload or total process RAM. Retained chunks can exceed the 64 MiB eviction budget by design. Actual iPhone memory remains unmeasured.

### Follow-up idle observation

Standing idle for roughly 5–10 minutes overall produced **30–55 FPS**, with no reproduction of the earlier sustained 18 FPS while the minion was active. A continuous five-minute no-input interval was not verified, so the automatic minion anti-idle transition was not observed. The earlier idle drop therefore cannot be attributed to the minion alone. Hero auto-combat, rendering/compositing, thermal state, and minion simulation were not isolated.

### Interpretation against the performance plan

- **Combat / P3:** the subjective absence of large kill spikes agrees with the low average view-construction cost and persistent activation cap. Bounded enemy-view reuse is not justified by this evidence. Maxima of 7 and 18 disposals still require maximum disposal-CPU measurements.
- **Area mounting / P1/P5:** the reported short 18 FPS drops during movement were not captured in the stills. A04's 41 ms of measured terrain/props phases and A01's 17 ms scatter phase provide device evidence for amortized building. Prefetch durations include I/O waits and must not be treated as pure CPU time.
- **Repeated mounts / P2:** visible transition build counts #3 and #4 confirm reconstruction. A cold cache is a reasonable bounded experiment, but its memory cost must be measured before choosing capacity.
- **Asset cache / P7:** rising evictions and rebuilds are consistent with churn, but the captures do not prove that the same asset keys were evicted and reactivated. Do not raise the budget solely from these images.
- **Post-processing / P6:** no MSAA or bloom decision is supported yet; a same-scene, same-route comparison is still required.
- **Minions / P9:** the original whole-map candidate restriction is not a valid new standalone proposal because open PR #94 already proposes current-area then next-area targets. PR #94 does not remove the 1.5-second route refresh or whole-graph search, so any further optimization requires fresh measurements after it merges.

### Next measurements required

- Minimum/rolling-low FPS and worst frame time during the same crossings, plus maximum synchronous phase and view-disposal durations.
- Simulation, minion AI, navigation-call count/duration, candidate count, minion area/mode, and hero-versus-minion combat activity.
- Actual device memory and cold-load time; asset-key eviction/reactivation pairs for P7.
- Controlled Full/Reduced and stats-overlay-on/off comparisons on the same scene and route, including Full/30 FPS and Reduced/30 FPS.

## Remaining work

- Record cold-load time, downloaded payload, frame pacing, draw calls, triangles, textures, and active mixers in Full/Smooth, Full/30 FPS, Reduced/Smooth, and Reduced/30 FPS modes.
- Validate combat crowds, both area crossings, gate cinematics, death/resurrection, equipment/inventory, rotation/resize, background/foreground recovery, offline launch, and cosmetic asset failure.
- Profile only after measurement; prioritize shared materials/geometries, fewer transparent layers, reduced mixer/DOM work, frustum culling, and safe pixel-ratio/frame caps.
- Keep Full DPR capped at 2 and Reduced at 70% of that value. Preserve saved quality choices and the development statistics toggle.
- Meet the <=20 second representative initial-load target and <500 MB absolute payload ceiling, while aiming materially lower.

## Completion evidence

A release-validation record names device/browser/network conditions, contains before/after measurements, and notes any accepted limitation. Desktop emulation alone is insufficient. **The current screenshot series is useful baseline evidence but does not yet satisfy this completion requirement.**
