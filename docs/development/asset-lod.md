# GLB gallery LODs, mesh decimation and texture payload

`assets.html` previews every shipped GLB. Assets of 1 MiB or more get a
decimated LOD variant under `public/models/lod/`, listed next to the source in
the gallery with a `LOD` badge. Runtime aircraft and cockpit loaders keep using
the full assets; LOD files exist for the gallery comparison only.

## Generate

```sh
npm run build:lod
```

`scripts/decimate-glb-assets.mjs` scans `public/models/**/*.glb` (skipping
`public/models/lod`), and for every source at or above 1 MiB:

1. welds vertices (tolerance 0.0001) and simplifies with meshoptimizer to 10% of
   the triangles under a 1% relative error budget (`--ratio`, `--error`);
2. keeps `KHR_draco_mesh_compression` when the source is Draco-compressed;
3. writes `public/models/lod/<source path>` with nodes, materials and animations
   intact;
4. deletes the variant unless it cuts the payload by at least 15%
   (`--min-gain`) and removes LODs whose source no longer qualifies.

`--dry-run` reports results without touching disk. Dependencies are
`@gltf-transform/{core,functions,extensions}`, `meshoptimizer` and
`draco3dgltf`.

## Current results

| Source | Source size / tris | LOD size / tris | Payload gain |
| --- | --- | --- | --- |
| `b737-cockpit-medium.glb` | 3.66 MB / 964,844 | 2.23 MB / 357,284 | 39.1% |
| `f-16.glb` | 5.25 MB / 30,272 | 3.99 MB / 11,801 | 24.0% |
| `c172.glb` | 2.88 MB / 173,456 | 2.16 MB / 19,734 | 24.7% |

`c172.glb` used to be texture-bound (6.85 MB of 7.91 MB were textures, LOD gain
9.4%, skipped). Since its textures were compressed (see below) it qualifies
like the others. The error budget stops the cockpit well above the 10% ratio
target, because instrument lettering and switch geometry cannot be collapsed
further within 1% of the model size.

## Runtime texture payload (C172)

Issue #1303. The runtime `c172.glb` itself (not a gallery copy) is rewritten by:

```sh
npm run build:textures            # rewrites public/models/c172.glb in place
npm run build:textures -- --dry-run
npm run build:lod                 # then refresh the gallery LOD
```

`scripts/optimize-glb-textures.mjs` applies, per entry in `TEXTURE_TARGETS`:

1. removes what the loader always hides: the C172 mooring assembly and concrete
   pad (`GROUND_ARTIFACT_NODES` / `GROUND_ARTIFACT_MATERIALS` in
   `src/aircraft/Cessna172.js`; the loader keeps hiding them as a guard);
2. folds single-colour maps into material factors (gltf-transform `prune`,
   sRGB-aware). Maps whose channels span at most 4 levels are first replaced
   by their mean colour (`NEAR_SOLID_TOLERANCE`);
3. converts the remaining PNG/JPEG maps to WebP (`EXT_texture_webp`, decoded
   natively by `GLTFLoader`): lossy q85 for colour, emissive and
   metal/roughness maps; near-lossless (60) for normal maps, because lossy WebP
   is 4:2:0 YUV and bent normals by up to 39° at the 99.9th percentile. Images
   WebP cannot shrink stay as they were.

Node names, materials, animations and vertex attributes are kept; Draco is
re-applied. A second run changes nothing. The pre-#1303 source is in git
history (`git show 6dc9d814:public/models/c172.glb`).

Measured on Intel Arc 140V (ANGLE D3D11, headless Chrome), median of three
loads, both variants under the same lights and cameras:

| | Before | After |
| --- | --- | --- |
| File / textures | 7.91 MB / 6.85 MB (28 maps) | 2.88 MB / 1.86 MB (19 maps) |
| Normal maps | 2.45 MB PNG | 1.40 MB WebP (mean error 0.23°) |
| Fetch + `parseAsync` (local) | 25 + 170 ms | 11 + 122 ms |
| Texture upload (`initTexture` × all) | 139 ms | 95 ms |
| Estimated texture VRAM (RGBA8 + mips) | 122 MB | 78 MB |

Rendered chase, three-quarter, cockpit and panel views differ by a mean of
0.01-0.47 of 255 per pixel, and under 0.8% of pixels by more than 8 levels.

WebP only cuts transfer and decode work: the GPU still holds RGBA8, so the
remaining 78 MB are fourteen 1024² maps. Cutting VRAM further needs
`KHR_texture_basisu` (KTX2: ETC1S for colour, UASTC for normals) with
`KTX2Loader` and the Basis transcoder, which is the next step to measure
before extending this to the rest of the fleet. Among the other aircraft only
`f-16.glb` carries significant textures (2.55 MB in 3 maps, and no Draco);
`b737-cockpit-medium.glb` has no textures, so only mesh LOD applies to it.

## Gallery entries

`MODEL_CATALOG` in `assets.html` carries one hand-written entry per LOD
(`c172-lod`, `f-16-lod`, `b737-cockpit-medium-lod`). Each copies
its source title, description style, license and camera preset, and states the
source/LOD sizes and triangle counts. After regenerating with different
parameters, update those entries or delete the ones whose variant is skipped.

## Verify

```sh
node --test tests/decimatedGlbAssets.test.js tests/optimizedGlbTextures.test.js tests/cessnaGroundArtifacts.test.js
```

`decimatedGlbAssets` reads every file in `public/models/lod`, requires a source
of at least 1 MiB with a payload gain of at least 15%, and asserts fewer
triangles with identical node and material names. `optimizedGlbTextures`
requires the runtime C172 to ship only WebP maps with no single-colour map, keep
the nodes and normal/livery/panel maps the runtime uses, and stay unchanged on a
second optimizer run; it also checks the hidden-node rules and the
WebP/factor conversion on synthetic documents. `cessnaGroundArtifacts` asserts
the mooring assembly is gone from the asset. Gallery and cockpit rendering
still need a hardware-GPU browser check.
