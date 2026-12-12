# RKPC airport prototype (#1302)

Run `npm run build:airport -- RKPC` with Blender 5.3.1 on PATH or set
`BLENDER_BIN` to its executable. Windows installations under Program Files
are detected automatically. Edit tower.py or buildings.py for persistent changes. The command regenerates
tower, terminal and hangars as editable Blender sources and public GLBs. No external media,
textures or third-party geometry are used.

The original design approximates the existing simulator tower. It is not a
survey of Jeju. src/config/rkpcScenery.json uses the airport override frame
in metres relative to the airport reference point horizontally, with absolute
elevation for Y. The model origin lies at ground level. Blender Z becomes
glTF Y. The roof is 49 m above ground and mast tips reach 55 m, matching
the previous collision ceiling of 91 m at 36 m elevation.

The terminal uses the previous 450 m by 120 m envelope. Its facade is set
back near the tower. Two maintenance bays west of the tower share a 140 m
by 76 m footprint and one collision volume. These are illustrative locations
in the existing simulator frame. The sign uses Blender's built-in font.
All three GLBs are untextured. Runtime fallbacks preserve gaze targets and
collisions during streaming. Test with
`node --test tests/rkpcScenery.test.js tests/airportCommonPath.test.js`.

## Apron

The four concrete strips in rkpcScenery.json share the airport taxiway
surface and contact queries. JejuApron.js batches the static bridges,
ground vehicles, cones, markings and luminous fittings into three meshes.
These are illustrative apron layouts. Vehicles and bridges do not move.
Bridge bodies, supports, tugs and carts have separate collision volumes.
The cones and painted lines are decorative. Window material names must match
the Blender exports. Existing airport dusk levels drive their emission.
