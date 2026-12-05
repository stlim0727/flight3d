# Terrain ground detail (#1298)

Streamed terrain (`OpenWorldTerrain`) is coloured by satellite tiles of at most z14,
about 8.5 m per texel at Lukla. Below a few hundred metres those texels cover many
screen pixels and the ground turns into smooth colour blobs. This page describes
the detail added on top of the imagery, stage by stage.

## Stage 1: ground grain (#1318)

`src/environment/terrainDetailShader.js`, installed into every streamed tile
material by `terrainMaterial()` (tile meshes and the Lukla `localMesh`).

- **Colour stays the satellite's.** A 256 px grain texture, centred on 0.5, only
  brightens and darkens the imagery by up to ±22 %
  (`TERRAIN_DETAIL_STRENGTH`). Its mean is 1, so distant colour is unchanged.
- **Laid in terrain metres.** The grain uses the mesh position (`position.xz`, the
  terrain's local frame shared by every tile and the Lukla local surface), one
  repeat per 16 m (`TERRAIN_DETAIL_REPEAT_M`), so it continues across tile, imagery
  level and anchor/streamed boundaries. To keep float32 coordinates small, the
  vertex shader subtracts an anchor near the eye (`terrainDetailAnchor`, updated in
  `OpenWorldTerrain.update`). The anchor only moves by whole lattice periods, so the
  grain on the ground never jumps; `tests/terrainDetailShader.test.js` checks this
  with a port of the shader's lattice maths.
- **Repetition hidden by hex-tiling** (Mikkelsen, "Practical Real-Time Hex-Tiling",
  JCGT 2022). Every hexagon shows the grain under its own random rotation and
  offset; three hexagons are blended across each border with weights sharpened by
  the grain's own height, and the zero-mean grain is blended with a
  variance-preserving sum so borders keep their contrast. Hexagon ids wrap at 32
  (`TERRAIN_DETAIL_HEX_PERIOD`) so the anchor can move without changing them.
- **Fades in where the imagery runs out.** Per pixel the shader measures how many
  screen pixels one satellite texel covers (from `dFdx`/`dFdy` of the imagery UV and
  the size of the imagery currently shown) and fades the grain in between 1 and 4
  pixels per texel. Distant ground, where the satellite tile is already sharp,
  skips the grain samples entirely. This follows resolution, field of view and the
  imagery level (z11 tiles get grain sooner than z14) without distance constants.
  Water-masked tiles get none.
- **Per preset.** `high`/`balanced`: three hex samples. `performance`: one sample
  under a fixed rotation (anchor on multiples of 5 repeats, which that rotation maps
  to whole texture repeats). `ultraLow`: no grain. The final preset table is #1320.
- **Trilinear only.** The grain texture uses anisotropy 1. With the imagery's 8×
  anisotropy the three taps cost about 3 ms more on the balanced views below and
  only sharpened grain at grazing angles.

### Lukla: one surface instead of two

Inside the 44 km Lukla square the anchor mesh and the streamed `localMesh` draw the
same triangles at the same depth (#1317). `OpenWorldTerrain` now pushes the anchor
material slightly behind (`yieldToStreamedImagery`, the shared `applyLogDepthOffset`
bias; polygon offset without a logarithmic depth buffer). The streamed surface wins
wherever its imagery has loaded and the anchor fills in only before then. The
anchor keeps its heights, collision role and far-sun shadow casting.

### Results (2026-12-05)

Same harness, views and hardware as the [baseline](terrain-detail-baseline.md):
`scripts/capture-terrain-detail-baseline.mjs` against the integration branch
before (`feature/1298-terrain-detail`) and after this change, Intel Arc 140V D3D11,
1600 × 900, device pixel ratio 1.

Anchor vs streamed surface on screen (balanced):

| View | Anchor visible before | Anchor visible after |
|---|---|---|
| approach-1km | 5.4 % | 0.03 % |
| approach-300m | 6.4 % | 0.01 % |
| runway-aligned | 0.6 % | 0.05 % |

The pale patches and z-fighting on the right of the 300 m and 1 km views are gone.
The few remaining "anchor" pixels sit on silhouettes where the streamed tile edge
and the anchor differ.

GPU time of `renderScene()`, medians in ms, from runs at the same GPU clock state
(two "before" rounds, one "after" round; see the noise note below):

| View | high before → after | balanced before → after |
|---|---|---|
| approach-3km | 22.1 → 23.7 (+1.6) | 21.7 → 23.4 (+1.7) |
| approach-1km | 23.9 → 25.5 (+1.6) | 23.5 → 25.2 (+1.7) |
| approach-300m | 27.9 → 31.2 (+3.3) | 27.6 → 29.8 (+2.2) |
| runway-aligned | 30.2 → 32.0 (+1.8) | 29.6 → 31.7 (+2.1) |
| ridge-silhouette | 22.0 → 23.4 (+1.4) | 21.8 → 23.0 (+1.2) |

`performance` changed by −0.5 to +1.2 ms and `ultraLow` (no grain) by −1.2 to
+0.1 ms, i.e. within noise.

**Noise.** This laptop GPU's clock state varies between runs: in later rounds the
same "before" views measured 10–20 ms instead of 22–30 ms, and one "after" round
fell into that faster state for half its rows. Only rows from the same state are
compared above; an alternating before/after pair in the fast state gave deltas of
−0.7 to +2.3 ms for `high`/`balanced`. Treat the cost as roughly 1–3 ms (5–12 %) on
this GPU at 1600 × 900 until #1320 measures it per preset.

## Stage 2: material layers and detail normals (#1319)

Stage 2 replaces stage 1's single procedural grain with four scanned ground
layers. The placement, anchor, hex tiling and imagery fade stay as described
above. `RasterRegionSurface`'s procedural noise on the Lukla anchor is removed
and the anchor gets no layers: with a logarithmic depth buffer every fragment
writes `gl_FragDepth`, so early depth rejection is off and the anchor is shaded
even where the streamed surface hides it. With layers on the anchor as well,
`high`/`balanced` cost 5–10 ms more than stage 1 instead of the 0–3 ms below.

- **Layers.** Grass, soil, rock and snow come from Poly Haven aerial scans (CC0,
  [sources and packing](../../public/textures/terrain/README.md)). Each layer
  stores a brightness deviation, a height and a normal at 512², packed into two
  PNGs (2.3 MB + 0.5 MB in `public/`, not in the JS bundle). At runtime they are
  one RGBA `DataArrayTexture` (4 layers, 4 MiB, 5.3 MiB with mips), trilinear,
  anisotropy 1. Repeat sizes follow the scans: 16 m for grass and soil, 64 m for
  rock and snow.
- **Colour stays the satellite's.** Layers only scale the imagery's brightness,
  by up to ±30–50 % per layer (`TERRAIN_GROUND_LAYER_CONTRAST`), around a zero
  mean. Mipmaps fade toward no change.
- **Weights** are smooth functions of inputs the terrain already has
  (`TERRAIN_LAYER_INPUTS`), calibrated on Lukla's streamed imagery:
  - vegetation (grass) from the satellite's excess green, `(2g − r − b)/(r + g + b)`,
    thinned out between 4600 and 5300 m;
  - snow from the altitude (4200 → 5000 m) times the satellite luminance, since
    above the snowline bright pixels are snow and dark ones bare rock;
  - rock on bare ground only, where the mesh is steep (`1 − n.y` 0.08 → 0.25) or
    above the vegetation limit. Forested walls below Lukla are as steep as bare
    ones above, so steepness alone would turn forest into rock;
  - soil is the remaining bare ground.

  Each pixel samples only its two strongest layers. Both weights are reduced by
  the third strongest, so a layer that changes rank enters at zero weight. The
  two are blended by height (`exp2(6h)`), so grass fills hollows between rocks
  instead of cross-fading.
- **Rock on cliffs.** On `high`/`balanced`, steep rock adds two level side
  projections (triplanar), so strata stay horizontal instead of stretching down
  the slope.
- **Detail normals.** The layer normals perturb the shading normal through a
  surface gradient (`surfaceGradientShader.js`; Mikkelsen 2020): the world-space
  height gradient is projected onto the surface, with no tangent frame. The
  relief fades out while one screen pixel goes from 0.2 to 0.8 m of ground
  (`TERRAIN_DETAIL_RELIEF_FOOTPRINT_M`), on top of the imagery fade. Relief
  smaller than a pixel would only alias.
- **Per preset.** `high`/`balanced`: hex tiling with three taps per layer plus the
  rock side projections. `performance`: one tap per layer under a fixed rotation and no
  triplanar. `ultraLow`: no layers.

Geometry, DEM heights, collision and imagery UVs are unchanged: only material and
shader code changed.

### Results (2026-12-05)

Same harness and hardware as stage 1. The new `snowline` view and the
detail-energy measurement are described in the
[baseline page](terrain-detail-baseline.md).

- **Layers are readable.** In `runway-aligned` and `ground-20m`, fields and the
  village read as soil and the slopes as grass. In `snowline`, rock shows on the
  ridges, and snow appears above the snowline where the imagery is bright. A
  debug render of the weights shows the same split.
- **Distant colour matches.** At 1000 m the mean luma shifts by −0.38 %
  (balanced) and −0.33 % (performance) against the same frame without layers.
- **Normals vanish with distance.** Mean absolute luma change from the normal
  detail, central ninth of the frame, 35° down at the ground:

  | Distance | balanced normal | balanced brightness | performance normal | performance brightness |
  |---|---|---|---|---|
  | 20 m | 1.82 | 7.4 | 2.06 | 5.5 |
  | 35 m | 1.74 | 6.3 | 1.75 | 5.7 |
  | 250 m | 0.54 | 3.7 | 0.46 | 3.7 |
  | 1000 m | 0 | 2.1 | 0 | 2.1 |

  Far/near normal energy is 0 (`verify-material-surfaces` asks for < 20 %).

- **Cost.** GPU time of `renderScene()`, medians in ms, two alternating
  after/before rounds against the integration branch (stage 1). Ranges are the
  two rounds' deltas:

  | View | high before → after | balanced before → after | performance Δ | ultraLow Δ |
  |---|---|---|---|---|
  | approach-3km | 23.8 → 25.6 (+1.4…+2.4) | 23.4 → 24.3 (+0.5…+1.4) | +0.6…+1.0 | −1.0…+0.7 |
  | approach-1km | 25.8 → 27.4 (+0.9…+2.4) | 25.8 → 26.4 (+0.4…+0.7) | +0.5…+0.7 | −1.4…+0.8 |
  | approach-300m | 31.1 → 31.3 (−0.8…+1.1) | 30.6 → 32.0 (+0.5…+2.4) | +0.7…+0.9 | −1.5…+0.3 |
  | runway-aligned | 33.3 → 34.4 (+0.7…+1.4) | 32.5 → 33.9 (−0.3…+3.0) | +0.4…+0.5 | −1.7…−1.0 |
  | ridge-silhouette | 23.6 → 24.1 (−0.1…+1.0) | 23.3 → 23.7 (+0.1…+0.6) | +0.2…+1.0 | −1.0…−0.3 |
  | snowline | 25.7 → 26.6 (+0.4…+1.4) | 25.0 → 26.5 (+1.4…+1.5) | +0.6…+0.9 | −1.0…−0.9 |

  Roughly +0–3 ms on `high`/`balanced` and under +1 ms on `performance` over
  stage 1. `ultraLow` gets slightly cheaper because the anchor lost its
  procedural noise. Same GPU clock caveat as stage 1.
- **Size.** Textures: 2.9 MB in `public/textures/terrain` (two PNGs, sources,
  README), fetched once at startup, not in the bundle. JS bundle: +7 KB
  (+1.9 KB gzip). GPU memory: 5.3 MiB for the layer array with mips; stage 1's
  256² grain texture is gone.

## Limitations

- One integrated GPU at device pixel ratio 1, as for the baseline.
- Snow needs both altitude and bright imagery; it shows only near the ground, where
  the layers have faded in. From cruise altitude the satellite alone draws the snow.
- Trilinear filtering without anisotropy blurs the layers at grazing angles
  (`runway-aligned` far field); anisotropy cost ~3 ms in stage 1.
- Hex and height blending keep the mean only approximately: up to ~1.4 % luma near
  the ground on `performance`, under 0.4 % elsewhere.
- Weight thresholds were read off Lukla only; other regions may need their own
  inputs.
- `Terrain.js` (the generic, non-streamed terrain) keeps its own offset
  anti-tiling.
- The final per-preset table is #1320.
