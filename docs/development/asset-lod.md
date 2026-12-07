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
| `c172.glb` | 2.88 MB / 173,456 | 2.16 MB / 19,734 | 24.7% |

`c172.glb` used to be texture-bound (6.85 MB of 7.91 MB were textures, LOD gain
9.4%, skipped). Since its textures were compressed (see below) it qualifies
like the others. The error budget stops the cockpit well above the 10% ratio
target, because instrument lettering and switch geometry cannot be collapsed
further within 1% of the model size.

`f-16.glb` had a 3.99 MB LOD (24.0%) until its own payload was cut to 0.75 MB
(see "F-16" below); it is now under the 1 MiB threshold and has none.

## Runtime texture payload (C172, F-16)

Issue #1303. The runtime `c172.glb` and `f-16.glb` themselves (not gallery
copies) are rewritten by:

```sh
npm run build:textures            # rewrites every TEXTURE_TARGETS GLB in place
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
re-applied, or added for targets with `draco: true`. A second run leaves the
textures unchanged. The pre-#1303 source is in git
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
remaining 78 MB are fourteen 1024² maps.

### KTX2 prototype (not shipped)

`--format ktx2` writes `KHR_texture_basisu` maps with the KTX-Software `ktx`
CLI (4.4.2; found through `KTX_CLI`, `PATH` or the default Windows install):
ETC1S at quality 255 for colour, emissive and metal/roughness maps, UASTC +
Zstandard for normal maps, full mip chains. ETC1S `--normal-mode` stores X/Y in
RGB/A, which three.js normal mapping does not read, and UASTC RDO above lambda 1
saved under 8% while the 99.9th-percentile normal error grew from 7° to 31°.
Encode from the pre-#1303 source, not the WebP asset, to avoid a second lossy
pass:

```sh
git show 6dc9d814:public/models/c172.glb > .tmp/c172-orig.glb
node scripts/optimize-glb-textures.mjs --format ktx2 --input .tmp/c172-orig.glb --output .tmp/c172-ktx2.glb
```

Same machine and harness as above (`GLTFLoader` + `KTX2Loader`, four fixed
views, medians; absolute times ran higher than the first table on this day, so
compare within a row):

| | WebP (shipped) | KTX2 |
| --- | --- | --- |
| File / textures | 2.88 MB / 1.86 MB | 3.80 MB / 2.79 MB |
| Extra one-time download | none | Basis transcoder, 585 KB (`basis_transcoder.wasm` 527 KB + JS) |
| `parseAsync`, fresh loader | 312 ms | 701 ms (worker and WASM start-up) |
| `parseAsync`, shared loader | 294 ms | 413 ms |
| Texture upload (`initTexture`) | 125 ms | 41 ms |
| Texture VRAM | 78 MB RGBA8 | 19 MB BC7 (all 19 maps transcode to BC7 on D3D11) |
| Mean pixel error vs. source, cockpit / panel | 0.45 / 0.47 | 1.08 / 1.11 |

ETC1S loses most on the photographic G1000 screen maps (posterised sky blue);
the runtime covers both screens with the live PFD/MFD meshes, so in the sim the
visible difference is small. The exterior differs by under 0.5 of 255 per
pixel.

Decision: keep WebP for the C172. KTX2 cuts its texture VRAM by 75% and moves
the 125 ms upload off the first frame, but costs 0.92 MB more per download plus
the transcoder, and a cold load ~0.3 s longer; 78 MB is not a constraint on
desktop GPUs. Revisit KTX2 when a mobile memory profile shows aircraft textures
as the limit. Adopting it would mean one shared `KTX2Loader` (`detectSupport`
with the main renderer) passed to every `GLTFLoader` that can meet a KTX2
asset (`Cessna172.js`, `assets.html`, remote and bandit aircraft), and
serving the transcoder from `public/basis/` like `public/draco/`.

### Rest of the fleet

| Asset | Textures | WebP result | Next step |
| --- | --- | --- | --- |
| `f-16.glb` | 2.55 MB, three 1024² PNG | 5.25 → 0.75 MB with Draco | done, see below |
| `b737-800.glb` | 0.12 MB | — | not worth it |
| `b737-cockpit-medium.glb`, missiles, pilots | none | — | mesh LOD only |

### F-16

`f-16.glb` carried three 1024² PNG maps (2.55 MB) and 2.7 MB of uncompressed
geometry with tangents and four UV sets. Its target sets `draco: true`, so the
same pass adds Draco (gltf-transform defaults: 14-bit positions, 10-bit normals,
12-bit UVs and tangents; edgebreaker), and `src/aircraft/F16.js` now loads it
with a `DRACOLoader`. Concurrent F-16s (player, remote, bandits) share one
decoder pool, disposed when the last load settles. No maps are single-colour
and no nodes are hidden, so nothing is pruned. The source is
`git show 7d2ce050:public/models/f-16.glb`.

Same machine and harness as the C172 tables (raw `GLTFLoader` +
`DRACOLoader`, F16.js mount, five fixed views, median of three):

| | Before | After |
| --- | --- | --- |
| File / textures | 5.25 MB / 2.55 MB PNG | 0.75 MB / 0.36 MB WebP |
| Fetch + `parseAsync` (local, fresh decoder) | 33 + 64 ms | 10 + 117 ms |
| Texture upload (`initTexture` × 3) | 45 ms | 41 ms |
| Triangles per mesh | 30,272 | unchanged |
| Largest position step (Draco, mounted metres) | — | 0.98 mm (airframe) |

The extra parse time is the Draco decode in worker threads plus decoder start-up
(`draco_decoder.wasm`, 188 KB, cached after the first Draco asset); on a real
network the 4.5 MB saved dominates. Chase, three-quarter, top and cockpit views
differ by a mean of 0.02-0.54 of 255 per pixel (under 0.8% of pixels by more
than 8 levels); the downward panel view differs by 2.4, almost all of it soft
shading on the curved instrument glass in the foreground, with panel lettering
unchanged. A browser check of `new F16()` beside three concurrent
`exteriorOnly` copies and one later copy bound all five control surfaces, the
three gear legs, HUD and canopy on each, with no exceptions.

Runtime mesh LOD was not measured here. The player aircraft is always close to
its camera, so its LOD files stay gallery-only; a runtime LOD would only pay
off for many distant copies (multiplayer, bandits, parked aircraft) and needs a
frame-time measurement of such a scene first.

## Gallery entries

`MODEL_CATALOG` in `assets.html` carries one hand-written entry per LOD
(`c172-lod`, `b737-cockpit-medium-lod`). Each copies
its source title, description style, license and camera preset, and states the
source/LOD sizes and triangle counts. After regenerating with different
parameters, update those entries or delete the ones whose variant is skipped.

## Verify

```sh
node --test tests/decimatedGlbAssets.test.js tests/optimizedGlbTextures.test.js tests/cessnaGroundArtifacts.test.js tests/f16.test.js tests/cockpitHud.test.js
```

`decimatedGlbAssets` reads every file in `public/models/lod`, requires a source
of at least 1 MiB with a payload gain of at least 15%, and asserts fewer
triangles with identical node and material names. `optimizedGlbTextures`
requires the runtime C172 to ship only WebP maps with no single-colour map, keep
the nodes and normal/livery/panel maps the runtime uses, and stay unchanged on a
second optimizer run, and the runtime F-16 to ship Draco geometry and WebP maps
with its node names, triangle counts and license metadata intact; it also checks the hidden-node rules and the
WebP/factor conversion on synthetic documents. `cessnaGroundArtifacts` asserts
the mooring assembly is gone from the asset. `f16` and `cockpitHud` decode the
Draco F-16 through `tests/helpers/loadF16Asset.js`. Gallery and cockpit rendering
still need a hardware-GPU browser check.
