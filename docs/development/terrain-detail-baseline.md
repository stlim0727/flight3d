# Terrain detail baseline (#1317)

Stage 0 of [#1298](https://github.com/stlim0727/flight3d/issues/1298): the state of
Lukla terrain rendering before any material-detail change, recorded with fixed
views so later stages can be compared against it.

## How to reproduce

Start Vite, then run the capture against it in a hardware-GPU Chrome:

```sh
npm run dev -- --host 127.0.0.1 --port 5317
APP_URL=http://127.0.0.1:5317 CHROME_PATH=<chrome> GPU_ANGLE=<vulkan|d3d11> \
  node scripts/capture-terrain-detail-baseline.mjs
```

The script refuses software rendering. It writes `baseline.json`, one JPEG per
view and preset, and overlap masks to `review-artifacts/terrain-detail-baseline/`
(gitignored). `QUALITIES`, `VIEWS`, `SAMPLES` and `OUT_DIR` narrow a run;
`ENERGY=0` skips the ground-layer detail check below.

What it does:

- Loads Lukla, applies the `approach` preset, freezes physics, hides the aircraft
  and sets 10:30 local sun. `Math.random` is seeded.
- Drives `simulator.animate()` itself and overrides the camera after
  `CameraSystem.update`, so streaming and rendering follow the fixed camera.
- Waits until streaming is idle for 90 frames: no tile, imagery or detail request
  pending and every wanted detail level loaded and fully blended.
- Measures 120 frames per row after 30 warm-up frames: GPU time of `renderScene()`
  with `EXT_disjoint_timer_query_webgl2`, CPU time of the whole `animate()` call,
  draw calls and triangles.
- Viewport 1600 × 900 at device pixel ratio 1, so `ultraLow` renders at 0.75.
- Times each quality change (#1320) at the settled `approach-1km` view: the
  setter's own time, the longest `animate()` call of the next 90 frames (where a
  build without a shader hold links its new programs) and frames over 50 ms, the
  shader hold where the build has one, and the program count (`qualitySwitches`).
- Records console errors, where three reports shader compile and link failures
  (`consoleErrors`).

## Views

All views are derived from the runway model in `RasterRegionSurface` (heading 058°,
threshold 06 at 2805 m, origin at the runway midpoint). Approach views lie on the
extended centreline on a 4.28° path (the `approach` preset slope) and look at
threshold 06.

| View | Camera |
|---|---|
| `approach-3km` | 3000 m before threshold 06 |
| `approach-1km` | 1000 m before threshold 06 |
| `approach-300m` | 300 m before threshold 06 |
| `runway-aligned` | 20 m past threshold 06, 12 m above the runway, looking 450 m up it |
| `ridge-silhouette` | 1 km approach point, first azimuth whose skyline is 1.5–6 km away and 2–12° above the eye (picked 005°, ridge 5.55 km away at 7.3°) |

Camera clearance above the DEM: 379 m at 3 km, 447 m at 1 km, 143 m at 300 m.

Added with #1319:

| View | Camera |
|---|---|
| `snowline` | nearest ground above 5300 m (searched outward from threshold 06), seen from 600 m down its slope and 150 m above it, so the ground layers are within their fade range |

**Detail energy (#1319).** Per preset except `ultraLow`, one ground point 600 m
short of and 400 m beside threshold 06 is viewed 35° down from 20, 35, 250 and
1000 m. Over the central ninth of the frame the script reports the mean absolute
luma change caused by the normal detail (`terrainDetailRelief` 1 vs 0), by the
brightness layers (`terrainDetailStrength` 1 vs 0), the relative change of the mean
luma, and the 1000 m / 20 m normal-energy ratio. A branch without those uniforms
gets the frames only. The closest view is 20 m because the DEM query and the
rendered surface differ by metres there and a closer camera ends up under the ground.

## Results (2026-12-04)

Hardware: `ANGLE (Intel Arc 140V, Direct3D11)`, headless Chrome on Windows 11,
viewport 1600 × 900, main at `06cd59ec`. All 20 rows settled, no page exceptions
and no disjoint GPU timer results. GPU time is `renderScene()` only (shadow and
main passes); CPU time is the whole script-driven `animate()` call.

| View | Preset | Pixel ratio | GPU median (p95) ms | CPU median ms | Draw calls | Triangles | Imagery level on terrain rays |
|---|---|---|---|---|---|---|---|
| approach-3km | high | 1 | 22.2 (23.5) | 7.7 | 106 | 459k | z13 68%, z14 32% |
| approach-1km | high | 1 | 24.4 (26.6) | 5.5 | 110 | 472k | z13 39%, z14 61% |
| approach-300m | high | 1 | 28.2 (31.2) | 7.8 | 112 | 570k | z13 13%, z14 87% |
| runway-aligned | high | 1 | 29.9 (31.9) | 8.7 | 111 | 569k | z13 7%, z14 93% |
| ridge-silhouette | high | 1 | 21.9 (22.9) | 6.9 | 58 | 466k | z14 100% |
| approach-3km | balanced | 1 | 21.7 (22.2) | 7.4 | 106 | 436k | z12 1%, z13 67%, z14 32% |
| approach-1km | balanced | 1 | 23.4 (25.1) | 5.6 | 110 | 449k | z13 39%, z14 61% |
| approach-300m | balanced | 1 | 27.9 (29.8) | 7.0 | 112 | 547k | z13 13%, z14 87% |
| runway-aligned | balanced | 1 | 30.5 (33.1) | 7.5 | 111 | 546k | z13 7%, z14 93% |
| ridge-silhouette | balanced | 1 | 21.7 (22.7) | 7.0 | 58 | 442k | z14 100% |
| approach-3km | performance | 0.8 | 13.4 (14.7) | 8.5 | 105 | 412k | z11 1%, z12 67%, z13 33% |
| approach-1km | performance | 0.8 | 14.5 (15.3) | 7.5 | 104 | 418k | z12 39%, z13 61% |
| approach-300m | performance | 0.8 | 17.5 (18.2) | 7.0 | 111 | 522k | z12 13%, z13 87% |
| runway-aligned | performance | 0.8 | 18.7 (19.5) | 6.0 | 110 | 521k | z12 7%, z13 93% |
| ridge-silhouette | performance | 0.8 | 13.3 (15.0) | 7.1 | 53 | 413k | z13 100% |
| approach-3km | ultraLow | 0.75 | 9.8 (11.5) | 8.1 | 82 | 311k | z11 1%, z12 99% |
| approach-1km | ultraLow | 0.75 | 10.3 (11.7) | 8.1 | 83 | 312k | z12 100% |
| approach-300m | ultraLow | 0.75 | 13.6 (14.5) | 8.2 | 88 | 331k | z12 100% |
| runway-aligned | ultraLow | 0.75 | 14.8 (15.7) | 7.2 | 89 | 330k | z12 100% |
| ridge-silhouette | ultraLow | 0.75 | 10.1 (11.5) | 7.2 | 24 | 337k | z12 100% |

"Imagery level on terrain rays" is the share of a 32 × 18 grid of view rays that
hit streamed terrain, by the imagery level applied to the tile hit.

### Findings

- **GPU budget is already spent on this GPU.** `high` and `balanced` take 22–30 ms
  of GPU time per frame on these views, above the 16.7 ms of 60 fps, before any
  material detail exists; `performance` takes 13–19 ms. Stage 1–3 changes should be
  compared as deltas against these rows and gated per preset (#1320).
- **`high` and `balanced` render almost the same here.** At device pixel ratio 1
  neither preset is limited by `maxDpr` or `maxPixels`, and both select the same
  imagery (one z14 tile); the remaining differences are shadow map size and
  terrain detail tile counts. On high-DPI displays `high` renders up to 2× pixels.
- **Imagery detail does not follow the view.** The detail tile set comes from the
  distance to the Lukla inset, so every view at a preset uses the same tiles: `high`
  1 × z14, 3 × z13, 3 × z12; `balanced` 1 × z14, 2 × z13, 3 × z12; `performance`
  1 × z13, 3 × z12; `ultraLow` 2 × z12. The tile under threshold 06 receives the
  preset's highest level. Even at z14 (about 8.5 m/px), 87–93% of the terrain seen
  from 300 m or the runway shows as smooth colour blobs.
- **Two Lukla surfaces compete at identical depth.** Inside the 44 km square the
  anchor mesh and each streamed tile's `localMesh` draw the same triangles. Ray
  casts on 280–301 anchor-visible pixels per view found a 0 m distance between them,
  so draw order decides the visible surface:

  | View (balanced) | Streamed `localMesh` visible | Anchor visible | Neither |
  |---|---|---|---|
  | approach-1km | 94.5% | 5.4% | 0.1% |
  | approach-300m | 93.5% | 6.4% | 0.1% |
  | runway-aligned | 99.2% | 0.6% | 0.2% |

  Where the anchor wins it shows as pale, flat patches following tile-clipped
  strips and as speckled z-fighting near the camera (see `overlap-*.png`: green =
  streamed, red = anchor). The anchor's imagery is the bundled 2048 px
  `lukla_satellite.jpg` (about 21 m/px), coarser than the streamed z14 tiles, and
  its procedural detail is mostly hidden.
- **Runway alignment is intact.** In `runway-aligned` at every preset the pavement
  is not covered by terrain and the threshold markings line up with the centreline.

### Decision for stage 1 (#1318)

Draw only the streamed `localMesh` inside the Lukla square and stop drawing the
anchor mesh's colour, keeping the anchor for height queries and any shadow casting
it provides. The streamed surface already covers more than 93% of these views,
carries the sharper z13/z14 imagery and is where the shared detail shader will go.
Removing the second surface also removes the pale patches and z-fighting above.

## Limitations

One integrated GPU (Intel Arc 140V, D3D11) at device pixel ratio 1; no discrete
GPU, Vulkan, high-DPI or mobile rows. Imagery and elevation tiles are fetched from
the live Esri and Terrarium services and can change upstream. CPU time comes from
a script-driven loop, not the browser's own frame pacing. The screen-share grid is
576 rays, not a per-pixel measurement.
