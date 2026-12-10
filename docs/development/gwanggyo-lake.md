# Gwanggyo Lake Park water (#1170)

Procedural lake water for the two reservoirs of Gwanggyo Lake Park, Suwon.
Stage 1 (#1442) fixes the source data, the views and the Before baseline; later
stages replace the tinted ground with one flat water surface per lake.

## Source data

Overture `base.pmtiles` 2026-11-18, `water` layer (from OpenStreetMap), maximum
zoom 13. Both lakes are tagged `class: reservoir` with names:

| Lake | Overture name (OSM id) | Outer-ring bounding box | Area | Rings |
| --- | --- | --- | --- | --- |
| Woncheon (원천호수) | 원천저수지 (way 480950645) | 37.2759–37.2857 N, 127.0600–127.0653 E | ~330,000 m² | 1 |
| Sindae (신대호수) | 신대저수지 (relation 10744610) | 37.2836–37.2935 N, 127.0690–127.0780 E | ~243,000 m² | 7 (6 island holes) |

Smaller unnamed `water`/`river` polygons sit beside both lakes (feeder streams
and ponds); they are not part of either lake.

## Current behaviour

`OpenWorldTerrain.readWaterMask` fills these polygons into a 256 × 256 mask per
zoom-11 tile (about 61 m per sample here). Wet vertices get the sea tint, and
`getWaterLevel` returns the DEM height at each wet point. Terrarium z14 DEM
heights inside each lake vary by more than 14 m, so the flight model sees a
sloping lake:

| Lake | DEM inside the lake (min / p10 / median / p90 / max) | Shore DEM p10 |
| --- | --- | --- |
| Woncheon | 37.3 / 40.2 / 42.4 / 47.0 / 51.1 m | 43.1 m |
| Sindae | 51.2 / 54.2 / 57.1 / 60.9 / 65.6 m | 53.8 m |

## Capture

`scripts/capture-gwanggyo-lake.mjs` starts the existing `suwon` cruise, freezes
the aircraft and renders three fixed views (overhead ~650 m above ground, low
oblique ~150 m, surface skim ~25 m). It records CPU and GPU frame time, draw
calls and triangles per view (`RUNS` repeats for the run-to-run spread), saves
each canvas, and samples `getWaterLevel` on a 40 m grid inside both lakes. Run
it with a hardware GPU (see [browser GPU policy](browser-gpu.md)), once with
`LABEL=before` on the base commit and once with `LABEL=after` on the change.

## One level per lake (stage 2, #1443)

`src/environment/lakeSurfaces.js` keeps every `lake`, `pond` and `reservoir`
polygon of the water tiles as a whole lake, merged across z11 tiles by its
Overture id. Its level is the 10th percentile of the DEM along the mapped
shoreline (vertices on a tile clip are skipped). Inside the polygon
`OpenWorldTerrain.sample` and `waterMaskAt` report that level as water, and the
tile mesh levels the bed to it, which also keeps the native-DEM refinement off
those blocks. When a later tile moves a lake's level by more than 0.1 m, tiles
already built for that lake are rebuilt. Rivers and other water are unchanged.

## Lake surface (stage 3, #1444)

`src/environment/LakeWater.js` triangulates each registered lake piece from
the mapped polygon (islands are holes) at its lake's level, so the shoreline
follows the map rather than the ~120 m terrain grid. All pieces of a loaded
terrain tile share one mesh (one draw call per tile, not per pond), and a
released tile takes its water with it. The bed under the water is graded to
`LAKE_BED_DEPTH_M` (1.5 m) below the level on the coarse grid and, through
`entry.lakeGrade`, on the near-camera native-DEM blocks too; without the
latter the native reservoir floor rose through the surface in square blocks.
Vertices within one grid cell outside the polygon share triangles with the bed,
so their bank is capped `LAKE_SHORE_LIFT_M` (0.3 m) above the level; otherwise
the DEM bank cut through the water in teeth along the shore. Lake grading alone
does not hold a block to the coarse grid. `sample` and
`sampleContact` still report the level.
The shader reuses the sea's `oceanSurfaceColor`, ripple filter and height
fog with darker, greener colours and short weak ripples only (no swell, no rim),
and `updateOpenWorldTerrain` copies the sea's clock, sun and haze uniforms into
it each frame. `ultraLow` gets the flat-normal path and no shadow lookup. A tile
reload replaces its piece's mesh; `OpenWorldTerrain.dispose` releases them all.
Park overlays (`GeographicGreenSpace`) drape on `OpenWorldTerrain.renderHeight`,
the same graded height, so a park polygon ending at the DEM bank does not reach
out over the water.

## Distance and streaming (stage 4, #1445)

Near the camera the four ripples are filtered per pixel as before. Where the
pixel footprint leaves even the 2.4 m ripple under three pixels a cycle, the
shader skips them and uses the roughness the filter would leave
(`LAKE_UNRESOLVED_VARIANCE`): the same plain reflection, cheaper. The filter now
takes the phase change per pixel from the footprint (`k·gradient·dp`), so no
derivative sits inside that branch. Past `LAKE_WATER_FAR_M` (20 km) a tile's
lake mesh is hidden and the graded, water-tinted bed stands in; it shows again
only inside 20 km after being hidden past 22 km, so the edge cannot flicker.

Water lives with its terrain tile: a reloaded tile replaces its lake mesh in
the same frame it swaps the terrain, and a lake's level only moves when a new
tile adds shoreline. `LakeWater.stats` counts mesh builds, level moves under
shown water and the last sync time.

`scripts/capture-gwanggyo-approach.mjs` flies a fixed camera path from ~24 km
south-west at 3000 m (outside the 20 km water range) down to the skim view
while tiles stream, one cold page per run and only a few frames before it
moves, so tiles and lake shores arrive during the flight. Probe points are
picked inside each lake as the registry learns it. Its report lists level changes and water vanishing over each lake centre,
and CPU/GPU frame time on tile-entry frames (a tile or lake mesh arrived, ±2
frames) against the rest.

## Final check (stage 5, #1446)

`scripts/verify-gwanggyo-lake.mjs` renders one fixed view per scene (CPU/GPU
frame time, draw calls, triangles, image) and surveys a 60 m grid of water
points in a box: `getWaterLevel`, the bomb splash height
(`_bombWaterHeight`), the camera floor (`queryGroundHeight`), and whether
`checkWater` calls a ditching 0.2 m over the level and none 3 m over it. The
scenes are Woncheon and Sindae, Sihwa (a reservoir at sea level, the lake
logic's edge case) and the Incheon coast from the `suwon` cruise, and Busan
harbour from the `busan` cruise. Tire smoke reads the same `getWaterLevel`.
Run it, `capture-gwanggyo-lake.mjs` and `capture-gwanggyo-approach.mjs` on the
tree before the lake work and on the current one, alternating.
