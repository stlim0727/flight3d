# Render quality budgets

Quality selection and framebuffer sizing live in `src/config/renderQuality.js`.
A valid saved quality always wins. With no valid saved value, a coarse primary
pointer or a positive reported device memory of at most 4 GiB selects
`performance`; other devices start at `balanced`. These are conservative hints,
not GPU benchmarks. The settings selector remains the manual override.

| Preset | Maximum DPR | Maximum physical pixels |
| --- | --- | --- |
| high | 2 | 3840 × 2160 |
| balanced | 1.5 | 2560 × 1440 |
| performance | 1 | 1280 × 720 |
| ultraLow | 0.75 | 1280 × 720 |

Tiers also own the world mesh density, so switching to `performance` is not just
a shader change:

| Preset | Terrain segments | Water segments |
| --- | --- | --- |
| high | 256 | 180 |
| balanced | 192 | 144 |
| performance | 128 | 96 |
| ultraLow | 64 | 64 |

A quality change rebuilds the terrain and sea geometry synchronously and lets the
foliage layer rebuild its road meshes against the new grid. The sea keeps a fixed
200 m camera snap step at every tier.

## Terrain ground-layer detail

Streamed terrain's [ground layers](terrain-detail.md) are gated per preset by
`terrainMaterialDetail`, compiled into the tile shader as `TERRAIN_MATERIAL_DETAIL`:

| Preset | `terrainMaterialDetail` | Taps per layer (2 layers) | Normals | Rock side projections |
| --- | --- | --- | --- | --- |
| high | `hex` | 3 (hex tiling) | yes | yes |
| balanced | `pair` | 2 (rotated, mixed by noise) | yes | no |
| performance | `single` | 1 (rotated) | no | no |
| ultraLow | `off` | 0 | no | no |

Each preset compiles one tile program per imagery path and ground-layer level
(`open-world-terrain-standard-hex`, `-standard-pair`, `-performance-single`,
`-ultralow-off`, plus the `-sea-palette` and far-sun-shadow variants a region
already had). Startup still warms only the current preset's programs, so startup
compile work does not grow; `high` and `balanced` no longer share a program.

**Budget.** GPU time added by the ground layers, over the same views with no
layers (stage 0 of #1298), may be at most 15 % of the frame on `high`, 10 % on
`balanced` and 7.5 % on `performance`; `ultraLow` runs no layer code. Measure with
`scripts/capture-terrain-detail-baseline.mjs` (see
[terrain-detail.md](terrain-detail.md#stage-3-per-preset-gating-1320) for results).
On the Intel Arc 140V at 1600 × 900 the finished #1298 branch, against `main`
without it and with the near-camera silhouette patch on, adds −11 to +4 % on
`balanced`, −7 to +9 % on `high` and +6 to +10 % on `performance`
([final integration cost](terrain-detail.md#final-integration-cost-2026-12-06)).
`performance` exceeds its budget on four of six views (+7.7 to +9.5 %, about
+1.2 ms); this is accepted for now.

**Quality changes.** A preset change swaps shader defines, and the next draw would
link every new program on the main thread: up to 3.6 s for the streamed-terrain
programs on ANGLE D3D11. The simulator now holds the scene draw instead
(`QualityShaderWarmup` in `src/core/sceneShaderWarmup.js`): the first frame after
the change starts `compileVisibleScene`, which links through
`KHR_parallel_shader_compile`, and draws resume once it settles or after
`QUALITY_SHADER_HOLD_MS` (4 s). The last frame stays on screen and the simulation,
HUD and input keep running. The `quality-change` `frame_transition` event reports
the hold as `shaderHoldMs`.

The drawing ratio is the minimum of device DPR, the preset DPR cap, and
`sqrt(maxPixels / (CSS width * CSS height))`. Startup, manual quality changes,
and viewport resizing use the same calculation. CSS canvas size and DOM HUD
resolution are unchanged. Large screens can render below DPR 1 to stay within
the preset's budget. A smaller viewport restores the allowed detail. On a
1440 × 900 desktop, `performance` now draws at 0.84 DPR (1214 × 759) while
`balanced` stays at 1.

The F-16 uses 85% of the usual Balanced drawing ratio. Performance and Ultra
Low also cap its drawing ratio at 85% of device DPR. Balanced and lower tiers
use a simpler tinted canopy in cockpit view. At Coastal, F-16 views using
those tiers above 500 m over the
field omit the local airport lights from lit shaders. They return below 400 m
or when the player switches aircraft or quality. The runway emitters and
instrument indications remain visible.

For example, balanced quality on a 3840 × 2160 CSS viewport at DPR 2 previously
allocated a 5760 × 3240 framebuffer. It now uses 2560 × 1440: about 80% fewer
pixels. A touch-first 390 × 844 viewport at DPR 3 starts at DPR 1 rather than
1.5: about 56% fewer pixels. These are framebuffer work reductions, not measured
FPS gains; CPU-bound scenes may not speed up.

Run `node --test tests/renderQualityBudget.test.js` for budget boundaries,
capability defaults, saved choices, and resize transitions. Browser acceptance
must verify actual drawing dimensions, saved selection after reload, and DOM
size through hardware Chrome after the GPU preflight.

The B738 also streams its [lite cockpit interior](cockpit-assets.md) on first
entry at Performance or Ultra Low. Runtime adaptation, GPU calibration, and
compressed texture variants are separate work. Do not infer GPU capacity from these startup hints
or lower quality in response to isolated loading/compilation stalls.

Ultra Low keeps the current geographic terrain tile and airport-edge cutouts at
full mesh resolution. Other streamed tiles reduce triangles while sharing their
boundary samples, imagery, and full-resolution height queries. At low altitude,
the detailed building tiles beneath the aircraft and camera remain visible,
along with any loaded building tile within 200 m horizontally. Distant buildings
are left to the aerial imagery by day. Night overview lights keep their existing
coverage. The building collision index is independent of render visibility.
Local 3D city buildings apply the same Ultra Low cap: every archetype already
collapses to its plain far box, and instances more than 2,200 m from the camera
are skipped entirely. The collision `buildingData` is unchanged, so an aircraft
can never reach a culled building's envelope without the camera being inside
that radius. Switching back to a higher preset restores every instance.

Performance uses detailed procedural buildings within 1000 m and near tree
geometry within 400 m, with the existing tree hysteresis. Streamed building
tiles beneath the aircraft and camera or within 550 m horizontally keep their
detail. Farther city tiles use the existing silhouettes and night lights.
