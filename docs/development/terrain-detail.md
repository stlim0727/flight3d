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

## Limitations

- One generic grain for all ground; material layers (grass, soil, rock, snow) and
  detail normals are #1319.
- One integrated GPU at device pixel ratio 1, as for the baseline.
- `Terrain.js` (the generic, non-streamed terrain) keeps its own offset
  anti-tiling; `RasterRegionSurface`'s procedural detail is now visible only while
  Lukla's streamed imagery loads.
