# Terrain ground layers

Four aerial scans from Poly Haven, packed for the streamed-terrain ground layers
(#1319, `src/environment/terrainDetailShader.js`):

| Layer | Asset | Author | Scan size | Repeat in game |
|---|---|---|---|---|
| grass | [Aerial Grass Rock](https://polyhaven.com/a/aerial_grass_rock) | Rob Tuytel | 15 m | 16 m |
| soil | [Dirt Aerial 02](https://polyhaven.com/a/dirt_aerial_02) | Rob Tuytel | 20 m | 16 m |
| rock | [Aerial Rocks 02](https://polyhaven.com/a/aerial_rocks_02) | Rob Tuytel | 50 m | 64 m |
| snow | [Snow Field Aerial](https://polyhaven.com/a/snow_field_aerial) | Rob Tuytel | 80 m | 64 m |

[Poly Haven's CC0 license](https://polyhaven.com/license) permits modification,
redistribution in the repository, and commercial web deployment without attribution.
[CC0 1.0 deed](https://creativecommons.org/publicdomain/zero/1.0/).
`sources.json` records each original 1K JPEG (diffuse, OpenGL normal, height):
URL, author, MD5, SHA-256 and byte size. Downloaded 2026-12-05. The originals are
not in the repository; no runtime CDN is used.

## Packed files

`scripts/pack-terrain-ground-layers.mjs` builds both images from the originals
(checked against their MD5). Each image stacks the four layers vertically, layer 0
at the top, 512 × 512 px each, rows flipped so texture v grows toward the scan's top.

- `ground-layers-surface.png` (RGB, 2.3 MB): R is the linear luminance of the
  diffuse map as a deviation from its own mean (127.5 = mean, 0/255 = −100 %/+100 %),
  so the satellite keeps the colour and mips fade to no change. G and B are the
  normal map's x and y, box-filtered to 512 px and renormalised, with the mean slope
  removed so a tiled layer does not tilt the surface.
- `ground-layers-height.png` (grey, 0.5 MB): height stretched between its 0.5th and
  99.5th percentiles, used to blend hex cells and layers.

Neither file has gamma or colour-profile chunks, so browsers decode the bytes
unchanged. In memory they become one RGBA `DataArrayTexture` (512² × 4 layers,
4 MiB, 5.3 MiB with mipmaps), trilinear without anisotropy.
