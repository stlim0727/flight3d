# Lukla terrain provenance and accuracy

The surrounding terrain uses the public Copernicus GLO-30 **surface** model
(including vegetation/buildings), not a surveyed bare-earth model. There are no
procedural mountain walls, departure trenches, or invented Himalayan ridges.
The temporary pre-load fallback is explicitly unloaded and flat.

## Rebuild

Use Python with `rasterio==1.5.2`, `numpy==2.5.4`, and `Pillow==13.0.0`, then run:

```sh
python -m pip install -r scripts/terrain/requirements.txt
python scripts/terrain/build-lukla.py
```

Downloads are cached in `.cache/terrain`. The builder verifies the source DEM
SHA-256 and records its URL, output checksum, projection, imagery tile checksums,
and independent source checkpoints in `public/terrain/lukla_metadata.json`.
Imagery tiles can change upstream; preserve the cache for byte-identical imagery.
Normal application builds/tests do not need Python or network access.

## Coordinates and resolution

Origin: 27.6868342 N, 86.7294519 E, the midpoint of endpoints of
[OSM runway way 1257098603](https://www.openstreetmap.org/way/1257098603), retrieved
2026-10-19 (endpoint nodes 11687310127 and 11687310128). This is a public-map
alignment reference, **not surveyed threshold coordinates**. The previous origin
27.6878 N, 86.7314 E was near the northeast end rather than the runway midpoint.


The unified world places the Lukla region at `projectToLocal(27.6868342,
86.7294519)` in the Incheon scenery frame. It is no longer staged 260 km south
of Jeju; destination guidance therefore uses the real WGS84 threshold.
Both assets are reprojected to a WGS84 azimuthal equidistant grid centered there.
World X is east; world Z is south. DEM rows run north to south. The 44 km square
contains 1025 × 1025 Float32 little-endian samples at 42.96875 m spacing; the source
is one arc second (nominal 30 m). The main render mesh has 255 segments across
44 km, about 172.5 m between vertices (`segments` in `src/config/regionSurfaces.js`),
with a 10 m local airport mesh. That local tessellation adds no new measured detail.
The simulator streams Esri World Imagery both over the bundled DEM and beyond
its edge. The local terrain and runway terrace retain their geometry and use
the same tile coordinates and imagery detail selection as the surrounding world.
Streamed elevations blend from the local edge to the regional elevation tiles.

Inside the 44 km square the same triangles are drawn twice: by the anchor mesh
(`createRasterSurfaceMaterial`, the bundled 2048 px `lukla_satellite.jpg`, about
21 m/px) and by each streamed tile's `localMesh` (`terrainMaterial`, Esri tiles up
to z14, about 8.5 m/px). The two surfaces have identical depth, so draw order
used to decide which one was visible. The 2026-12 baseline (#1317) measured the
streamed surface on about 94% of the terrain pixels on the 1 km approach view and
the anchor surface on the rest, where it appeared as pale patches and speckled
z-fighting. See [terrain detail baseline](terrain-detail-baseline.md).

Since #1318 `OpenWorldTerrain` pushes the anchor material slightly behind
(`yieldToStreamedImagery`: the shared log-depth bias, or polygon offset without a
logarithmic depth buffer), so the streamed `localMesh` wins wherever its imagery
has loaded and the anchor only shows before then. The anchor keeps its heights,
collision role and far-sun shadow casting.

### Near-camera silhouette patch (#1321)

At 172.5 m between vertices, ridges render as straight chords: from the 1 km
approach the skyline sits up to 18 px (p95 11 px, 1600 × 900) off the DEM's, and
the rendered ground differs from the collision height by a median 6.5 m and up
to 125 m. Rendering all 44 km at DEM spacing fixes both but nearly triples the GPU
time, so only a square around the camera is refined
(`src/environment/terrainSilhouettePatch.js`):

- The square is aligned to the anchor grid (half-width `terrainSilhouettePatchM`
  in `src/config/renderQuality.js`: 9 km on `high`, 7 km on `balanced`, off on
  `performance` and `ultraLow`). It recentres after the eye moves 4 anchor cells
  (690 m) and is built a few milliseconds per frame; the previous square stays
  until the new one is ready. A build runs on while the eye stays inside its
  square's unblended interior, so an aircraft that moves faster than a build
  still gets one.
- Inside it each anchor cell becomes 4 × 4 cells (about 43 m, the DEM spacing)
  with heights from `RasterRegionSurface.renderHeight`, the anchor's own vertex
  rule. Over the outer 8 anchor cells the heights and normals morph back to the
  anchor triangles, so the border meets them without cracks.
- Each streamed tile drops the `localMesh` triangles whose source triangle lies
  inside the square and draws the patch with the same material and imagery
  UVs. Terrace triangles inside the square move to the patch with them.
- The anchor discards its fragments inside the square (`installAnchorPatchHole`)
  once every tile under it draws the patch; it would otherwise show through in
  hollows, where the coarse surface is higher.
- Collision does not change: `getHeight` already reads the DEM bilinearly, so the
  rendered ground now follows the collision surface instead of a chord of it.

## Deliberate approximations

Runway dimensions, heading 058°, 11.76% slope, and 2805–2867 m threshold heights
remain the existing **simulator airport model**, not newly verified survey data.
The new DSM is roughly 20 m below that model near the runway. We do not shift the
regional DEM to hide this difference: only the runway/apron footprint is graded
and smoothly blended to the source within 50 m longitudinally / 30 m laterally
(apron: 20 m). Outside that footprint `getHeight` equals `getNaturalHeight`.
Airport buildings, runway structures, and published airport altitude should be
reconciled against a surveyed airport model separately; this change establishes
traceable regional terrain rather than claiming exact airport reconstruction.

PR #41's render-only recess beneath the asphalt is retained. Collision/gear use
the graded analytical surface. The coarse mesh is lowered under the local mesh
to avoid overlapping surfaces; that is rendering accommodation, not DEM data.

The autonomous circuit is an entertainment scenario, not a real approach route.
Verify it against measured terrain rather than cutting terrain to fit its route.
Check hardware GPU renderer identity, loaded DEM state, approach/overhead/rollout
captures, camera motion, and physics clearance. The historical benchmark's exit
code alone is insufficient: its stage-5 completion predicate misses idle -1.

## Sources and attribution

- [Copernicus public COG source and layout](https://copernicus-dem-30m.s3.amazonaws.com/readme.html)
- [Copernicus product specifications and licence notices](https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM)
- [Esri World Imagery service](https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer)
- [OpenStreetMap copyright / ODbL](https://www.openstreetmap.org/copyright)

produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence
and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA;
all rights reserved

Runway alignment: © OpenStreetMap contributors. Imagery: Esri and its World
Imagery contributors; attribution is available from the linked service.

## Near-surface rendering

The satellite imagery retains its georeferenced UVs. `createRasterSurfaceMaterial()`
in `RasterRegionSurface.js` adds distance-faded, metre-scale procedural color variation and surface-gradient
bump shading. Steep slopes receive stronger rock strata; gentler slopes retain
a grass tint. Three-dimensional local-metre sampling avoids stretched detail on
cliffs and seams between the regional and airport terrace meshes. This detail
is an artistic surface treatment, not additional surveyed geometry: DEM heights,
collision queries, airport grading and mesh density are unchanged. The detail
fades between 250 and 2200 metres to retain the distant satellite appearance.
Because the streamed `localMesh` covers the same triangles and now always wins
the depth test where it has loaded (see Coordinates and resolution), this material
is visible only while the streamed imagery is still loading. The near-surface
detail that reaches the screen is the streamed terrain's ground grain; see
[terrain ground detail](terrain-detail.md).
