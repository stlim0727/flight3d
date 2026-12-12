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

## Distance levels and verification

The stock RKPC tile uses a Three.js LOD centered between the hangars and
terminal. Effective distance is world camera distance divided by zoom.
Outbound thresholds are 1,200 and 3,500 m. Ten percent hysteresis gives
inbound thresholds of 1,080 and 3,150 m. Only visuals switch. The original
facility group retains the gaze anchors, and contact queries use the same
airport-local footprint and altitude descriptors throughout.

Chrome 158, Intel Arc 140V, ANGLE D3D11, 754 x 480. WebGL2 shader probe
returned [255, 0, 0, 255] with error 0. No focus override. In a single-player
Jeju runway start, render a cloned camera looking at airport-local
(60, 45, 260) from normalized direction (-0.22, 0.25, -0.94). Count visible
facility meshes and indexed triangles after each render. These exclude
pavement, runway lights, city geometry and other scene content.

| Distance | Baseline meshes / triangles | LOD meshes / triangles |
| --- | --- | --- |
| 320 m | 17 / 19,918 | 17 / 19,918 |
| 1,650 m | 17 / 19,918 | 2 / 636 |
| 5,200 m | 17 / 19,918 | 2 / 108 |

One 40-frame requestAnimationFrame sample at the runway start measured 26.7
FPS before and 27.2 after. Streaming varied across runs. This short sample
cannot establish an overall FPS gain.

Across four explicit streamer unload/reload cycles, visit all levels using
camera distances of 5,000, 3,300, 2,950, 1,150, 900, 1,600, 4,000 and 400 m.
Each cycle released 21 geometries and remounted one LOD. Renderer counters
were stable at 351 geometries and 58 textures. Attribute and index buffers
totaled 1,241,700 bytes for the original and 58,024 + 9,448 extra bytes for
the two silhouettes. These are buffer sizes, not driver VRAM readings.
The GLBs still load at all distances.

A separate live Jeju approach progressed from 6.9 km through touchdown and
rollout. Four-second samples captured middle detail at 3,088 m and full
detail at 1,052 m, with no crash through simulation second 129.
