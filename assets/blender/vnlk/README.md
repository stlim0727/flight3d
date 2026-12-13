# VNLK Lukla airport buildings (#1302 workflow)

Run `npm run build:airport -- VNLK` with Blender 5.3.1. Windows installs
under Program Files are detected; otherwise set `BLENDER_BIN`. Edit
buildings.py for persistent changes. The command regenerates terminal,
tower and wall as editable `.blend` sources and
`public/scenery/airports/VNLK/*.glb`. No external media, textures or
third-party geometry are used. The sign uses Blender's built-in font.

## Frame and placement

src/config/vnlkScenery.json holds the facilities that previously lived
inline in airportOverrides.js, plus `asset` and `windowMaterials`.
Positions are metres from the VNLK reference point with absolute
elevation for Y. Each model origin is at ground level. Blender Z becomes
glTF Y, and Blender +Y becomes glTF -Z. The facility's `rotationY` yaws
the whole model.

| GLB | Envelope (local) | Notes |
| --- | --- | --- |
| terminal | ±22 m × ±12 m, roof 13.6 m of 18 m | +Y (Blender) facade and veranda face the apron and runway |
| tower | radius 4.45 m of 4.5 m, roof 16 m | Only the 0.09 m mast and 1.1 m antenna arms exceed 16 m |
| wall | ±22.5 m × ±1.6 m of 1.75 m, 6 m | Coursed facing stones on the runway (-Y) face |

The tower facility stands 11 m above the terminal base. The terminal's
east block therefore ends in a flat roof slab at exactly 11 m, where the
tower sits. The DEM under the terminal varies from −0.8 m to +1.6 m and
the wall ends drop about 2.2 m. Stone plinths therefore extend 2.6 m
below the origin so no edge floats on the slope.

## Runtime

The procedural `vnlk-*` models still build first. They provide gaze
anchors and the fallback while the GLB streams in, after a failed load,
and in Node tests. When the GLB arrives, it replaces only the meshes. The
tower's animated beacon PointLight is kept. Collision descriptors are
unchanged. `Lukla glazing` and `Tower glazing` follow the airport dusk
level, including when the GLB loads after dark. The apron and windsock
remain procedural.

Size: terminal 12 meshes / 6,804 triangles, tower 8 / 828, and wall
3 / 7,884. These are small enough that no LOD is used.

The building designs are illustrative of Lukla's whitewashed stone
buildings with blue roofing. They are not a survey of Tenzing-Hillary
Airport. Prayer flag colours and the sign are decorative.

## Verification

Run `node --test tests/vnlkScenery.test.js tests/lukla.test.js
tests/airportCommonPath.test.js`. The new tests cover envelope fit,
the tower seat on the terminal roof, the beacon after the swap, failed
and late loading, and night glazing.

The in-app Chromium preview used the Lukla runway start
(`?terrain=lukla&aircraft=C172&scenario=runway&fly=1`).
docs/development/vnlk-compare-*.jpg place before and after side by side
from the same frame. The left half hides the GLB scene and shows the
procedural models. Cameras are in the region frame (the DEM grid sits
7.79 m south of the facility frame):

| Image | Camera | Target | Time |
| --- | --- | --- | --- |
| overview | (20, 2858, -40) | (80, 2850, 2) | 11:00 |
| facade | (60, 2847.5, -14) | (74, 2847, 7) | 11:00 |
| tower | (125, 2884, -32) | (80, 2853, 6) | 11:00 |
| wall | (175, 2872, -108) | (224, 2869, -142) | 11:00 |
| night | (20, 2858, -40) | (80, 2850, 2) | 21:00 |

Frame rate was not measured.
