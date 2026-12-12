# Incheon passenger complex

Generate with `npm run build:airport -- RKSI` using Blender 5.3.1. Set
`BLENDER_BIN` to the executable if discovery fails. Edit architecture.py
and src/config/rksiScenery.json before rebuilding. Generation replaces
architecture.blend and public/scenery/airports/RKSI/architecture.glb.

The config maps GLB node names to frozen building rings in
public/scenery/incheon/patch.json. This is the Incheon local projection
(metres east and south of 37.448, 126.455). The exporter maps (x, z) to
Blender (x, -z) and converts Z up to glTF Y up. Do not apply an additional
streamed airport offset. A single closed ring per mapped building is required.

The three shells follow existing Terminal 1, transport center and partial
concourse footprints. The source patch clips the concourse at its edge.
Heights come from the existing estimates. Glass, ribs and skylights are
interpretations, not surveyed architecture. No T2 or hangar footprints
were inferred. Existing tower, gate bridges, pavement, traffic, camera and
collision rings remain under IncheonAirport.

The original shells render while loading, after failure and beyond 3.2 km
at unit zoom. The close model returns inside 2.88 km on approach. Window
lighting uses the existing airport dusk system. The Incheon preset caches
its region, so changing airports hides the group without a second GLB load.

Run `node --test tests/rksiScenery.test.js` for placement, height,
lighting, LOD and fallback checks. For visual checks, use the Incheon
preset at noon and 22:00. The overview camera is (-875, 530, -950)
looking at (-314, 15, -174) with a vertical field of view of 47 degrees.

See [asset credits](../../../public/scenery/airports/RKSI/LICENSE.md).
