# Incheon passenger complex

Generate with `npm run build:airport -- RKSI` using Blender 5.3.1. Set
`BLENDER_BIN` to the executable if discovery fails. Edit architecture.py
and src/config/rksiScenery.json before rebuilding. Generation replaces
architecture.blend and public/scenery/airports/RKSI/architecture.glb.

The config maps GLB node names to frozen building rings in
public/scenery/incheon/patch.json. This is the Incheon local projection
(metres east and south of 37.448, 126.455). The exporter maps (x, z) to
Blender (x, -z) and converts Z up to glTF Y up. Do not apply an additional
streamed airport offset. Each building uses one outer ring with optional courtyard rings.

The three shells follow existing Terminal 1, transport center and partial
concourse footprints. The source patch clips the concourse at its edge.
Heights come from the existing estimates. Glass, ribs and skylights are
interpretations, not surveyed architecture. The existing tower, bridges and pavement
remain under IncheonAirport.

Terminal 2 lies beyond the frozen patch. terminal2-source.json stores
the joined WGS84 latitude/longitude rings from OSM relation 9310847 v14.
Map each pair through projectToLocal in src/geospatial/incheon.js to
obtain src/config/rksiTerminal2.json footprint.parts[0] and footprint.holes.
The height assumes 5 m per mapped level (20 m total). Curved skylights
and facade details are artistic approximations. The generator also writes
terminal2.blend and terminal2.glb. Append -- --terminal2-only to the
direct Blender Python invocation to skip regenerating the other buildings.
For a matching T2 view use (-1085, 625, -1120) looking at (-1822, 15, -2220).

The original shells render while loading, after failure and beyond 3.2 km
at unit zoom. The close model returns inside 2.88 km on approach. Window
lighting uses the existing airport dusk system. The Incheon preset caches
its region, so changing airports hides the group without a second GLB load.

Run `node --test tests/rksiScenery.test.js` for placement, height,
lighting, LOD and fallback checks. For visual checks, use the Incheon
preset at noon and 22:00. The overview camera is (-875, 530, -950)
looking at (-314, 15, -174) with a vertical field of view of 47 degrees.

See [asset credits](../../../public/scenery/airports/RKSI/LICENSE.md).
