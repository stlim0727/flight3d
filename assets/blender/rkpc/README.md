# RKPC tower prototype (#1302)

Run `npm run build:airport -- RKPC` with Blender 5.3.1 on PATH or set
`BLENDER_BIN` to its executable. Windows installations under Program Files
are detected automatically. The script regenerates tower.blend and the
public GLB. Edit tower.py for persistent changes. No external media,
textures or third-party geometry are used.

The original design approximates the existing simulator tower. It is not a
survey of Jeju. src/config/rkpcScenery.json uses the airport override frame
in metres relative to the airport reference point horizontally, with absolute
elevation for Y. The model origin lies at ground level. Blender Z becomes
glTF Y. The roof is 49 m above ground and mast tips reach 55 m, matching
the previous collision ceiling of 91 m at 36 m elevation.

Only this untextured tower is supported. Keep the fallback and the original
collision footprint until a replacement is ready. Run
`node --test tests/rkpcScenery.test.js tests/airportCommonPath.test.js`.
