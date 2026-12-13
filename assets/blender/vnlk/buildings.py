"""Original, metre-scale VNLK (Lukla) buildings. Z up, origin at ground level.

Blender +Y becomes glTF -Z. The terminal's +Y facade faces the apron and
runway; the retaining wall's -Y face looks down runway 24 toward 06.
"""
from math import atan2, cos, hypot, pi, sin, tau
from pathlib import Path
from random import Random
import bmesh
import bpy

source = Path(__file__).resolve().parent
output = source.parents[2] / "public/scenery/airports/VNLK"
output.mkdir(parents=True, exist_ok=True)
materials = {}


def start():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version = 0
    materials.clear()


def finish(name, color, metal=0, rough=.75):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    inputs = mat.node_tree.nodes["Principled BSDF"].inputs
    inputs["Base Color"].default_value = (*color, 1)
    inputs["Metallic"].default_value = metal
    inputs["Roughness"].default_value = rough
    materials[name] = mat
    return mat


def link(name, mesh, mat):
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    obj.data.materials.append(mat)
    return obj


def box(name, mat, x0, y0, z0, x1, y1, z1, yaw=0):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    bm.to_mesh(mesh)
    bm.free()
    obj = link(name, mesh, mat)
    obj.location = ((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)
    obj.scale = (x1 - x0, y1 - y0, z1 - z0)
    obj.rotation_euler.z = yaw
    return obj


def solid(name, mat, verts, faces):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    return link(name, mesh, mat)


def prism(name, mat, z0, z1, r0, r1=None, sides=8, x=0, y=0, turn=pi / 8):
    """Closed polygonal frustum; octagons by default, flat face toward +Y."""
    r1 = r0 if r1 is None else r1
    ring = [(cos(turn + tau * i / sides), sin(turn + tau * i / sides)) for i in range(sides)]
    verts = [(x + r0 * c, y + r0 * s, z0) for c, s in ring]
    verts += [(x + r1 * c, y + r1 * s, z1) for c, s in ring]
    faces = [tuple(reversed(range(sides))), tuple(range(sides, 2 * sides))]
    faces += [(i, (i + 1) % sides, sides + (i + 1) % sides, sides + i) for i in range(sides)]
    return solid(name, mat, verts, faces)


def hip_roof(name, mat, x0, y0, x1, y1, eave, rise, thick=.25):
    """Closed hipped roof slab over the footprint, ridge along the long side."""
    w, d = x1 - x0, y1 - y0
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    top = eave + rise
    if w >= d:
        ridge = [(x0 + d / 2, cy, top), (x1 - d / 2, cy, top)]
    else:
        ridge = [(cx, y0 + w / 2, top), (cx, y1 - w / 2, top)]
    eaves = [(x0, y0, eave), (x1, y0, eave), (x1, y1, eave), (x0, y1, eave)]
    soffit = [(x, y, eave - thick) for x, y, _ in eaves]
    verts = eaves + soffit + ridge
    if w >= d:
        slopes = [(0, 1, 9, 8), (2, 3, 8, 9), (1, 2, 9), (3, 0, 8)]
    else:
        slopes = [(1, 2, 9, 8), (3, 0, 8, 9), (0, 1, 8), (2, 3, 9)]
    faces = slopes + [(7, 6, 5, 4)]
    faces += [(i, 4 + i, 4 + (i + 1) % 4, (i + 1) % 4) for i in range(4)]
    return solid(name, mat, verts, faces)


def seams(mat, x0, y0, x1, y1, eave, rise, pitch_step=1.1):
    """Standing seams on the two long (Y-facing) slopes of a hipped roof."""
    w, d = x1 - x0, y1 - y0
    assert w >= d, "seams() expects the ridge along X"
    half = d / 2
    run = hypot(half, rise)
    angle = atan2(rise, half)
    x = x0 + pitch_step / 2
    while x < x1:
        inset = min(x - x0, x1 - x, half)
        length = run * inset / half
        if length > .4:
            for side in (-1, 1):
                y_edge = y0 if side < 0 else y1
                y_mid = y_edge - side * inset / 2
                z_mid = eave + rise * inset / half / 2 + .06
                seam = box("Roof seam", mat, -.05, -length / 2, -.05, .05, length / 2, .05)
                seam.location = (x, y_mid, z_mid)
                seam.rotation_euler.x = -side * angle
        x += pitch_step


def window(frame, glass, x, y, z, w, h, facing, depth=.14):
    """Timber-framed window on a wall plane at y facing +Y (1) or -Y (-1)."""
    out = y + facing * depth
    y0, y1 = sorted((y, out))
    box("Window frame", frame, x - w / 2 - .14, y0, z - .14, x + w / 2 + .14, y1, z + h + .14)
    g0, g1 = sorted((out, out + facing * .03))
    box("Window pane", glass, x - w / 2, g0, z, x + w / 2, g1, z + h)
    box("Window bar", frame, x - .04, g0, z, x + .04, g1 + facing * .02, z + h)
    box("Sill", frame, x - w / 2 - .25, min(y, out + facing * .12), z - .3,
        x + w / 2 + .25, max(y, out + facing * .12), z - .14)


def side_window(frame, glass, x, y, z, w, h, facing, depth=.14):
    """Timber-framed window on a wall plane at x facing +X (1) or -X (-1)."""
    out = x + facing * depth
    x0, x1 = sorted((x, out))
    box("Window frame", frame, x0, y - w / 2 - .14, z - .14, x1, y + w / 2 + .14, z + h + .14)
    g0, g1 = sorted((out, out + facing * .03))
    box("Window pane", glass, g0, y - w / 2, z, g1, y + w / 2, z + h)


def sign(text, mat, location, size, rotation=(pi / 2, 0, pi)):
    bpy.ops.object.text_add(location=location, rotation=rotation)
    obj = bpy.context.object
    obj.name = "Sign lettering"
    obj.data.body = text
    obj.data.align_x = obj.data.align_y = 'CENTER'
    obj.data.size = size
    obj.data.extrude = .03
    obj.data.materials.append(mat)
    bpy.ops.object.convert(target='MESH')
    return obj


def prayer_flags(mats, a, b, sag=.6, spacing=.55):
    """Square flags hung from a sagging line between two points."""
    count = int(hypot(b[0] - a[0], b[1] - a[1]) / spacing)
    heading = atan2(b[1] - a[1], b[0] - a[0])
    for i in range(1, count):
        t = i / count
        x = a[0] + (b[0] - a[0]) * t
        y = a[1] + (b[1] - a[1]) * t
        z = a[2] + (b[2] - a[2]) * t - sag * 4 * t * (1 - t)
        flag = box("Prayer flag", mats[i % len(mats)], -.18, -.01, -.42, .18, .01, 0)
        flag.location = (x, y, z)
        flag.rotation_euler.z = heading


def export(name):
    bpy.ops.wm.save_as_mainfile(filepath=str(source / (name + ".blend")), compress=True)
    # Keep editable parts in the source; batch by material only for the web.
    for mat in list(bpy.data.materials):
        objects = [o for o in bpy.context.scene.objects if o.active_material == mat]
        if not objects:
            continue
        bpy.ops.object.select_all(action='DESELECT')
        for obj in objects:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = objects[0]
        if len(objects) > 1:
            bpy.ops.object.join()
        bpy.context.object.name = mat.name
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.ops.export_scene.gltf(filepath=str(output / (name + ".glb")), export_format='GLB')


def palette():
    return dict(
        stone=finish("Fieldstone", (.30, .27, .23), rough=.95),
        render=finish("Whitewash", (.84, .82, .76), rough=.85),
        roof=finish("Blue roofing", (.035, .20, .52), .35, .45),
        timber=finish("Painted timber", (.33, .085, .05), rough=.7),
        trim=finish("Ochre trim", (.62, .40, .10), rough=.7),
        dark=finish("Slate", (.08, .085, .09), rough=.8),
    )


# ---------------------------------------------------------------- terminal
# 44 m x 24 m envelope (collision halfX 22, halfZ 12, ceiling +18 m).
# The tower facility stands on the flat roof of the east block at x = 8,
# 11 m above the terminal base, so that block's roof slab tops out at 11 m.
start()
m = palette()
glass = finish("Lukla glazing", (.05, .10, .13), .3, .2)
flags = [finish(n, c, rough=.9) for n, c in (
    ("Flag blue", (.05, .18, .65)), ("Flag white", (.9, .9, .88)), ("Flag red", (.7, .05, .04)),
    ("Flag green", (.06, .45, .12)), ("Flag yellow", (.9, .7, .05)))]

# Stone plinth follows the slope: buried uphill (+X), exposed downhill.
box("Plinth", m["stone"], -21.6, -10.4, -2.6, 21.6, 10.4, .6)
box("Apron steps", m["stone"], -6, 10.4, -.4, 6, 11.6, .3)

# West passenger hall: two storeys, hipped roof.
box("Hall walls", m["render"], -21, -9.6, .6, 2.8, 8.6, 7.2)
box("Hall base course", m["stone"], -21.15, -9.75, .6, 2.9, 8.75, 1.6)
for x in (-21, 2.8):
    box("Quoin", m["stone"], x - .3, -9.9, .6, x + .3, -9.3, 7.2)
    box("Quoin", m["stone"], x - .3, 8.3, .6, x + .3, 8.9, 7.2)
box("Floor band", m["trim"], -21.1, -9.7, 3.75, 2.9, 8.7, 4.0)
hip_roof("Hall roof", m["roof"], -22, -10.8, 3.6, 9.8, 7.4, 3.2)
seams(m["roof"], -22, -10.8, 3.6, 9.8, 7.4, 3.2)
box("Eave fascia", m["timber"], -22, -10.85, 7.0, 3.6, 9.85, 7.2)

# East operations block: three storeys, flat roof that carries the tower.
box("Ops walls", m["render"], 2.8, -6.4, .6, 13.4, 6.4, 10.8)
box("Ops base course", m["stone"], 2.7, -6.55, .6, 13.55, 6.55, 1.6)
for y in (-6.4, 6.4):
    box("Quoin", m["stone"], 13.1, y - .3, .6, 13.7, y + .3, 10.8)
box("Ops roof slab", m["dark"], 2.4, -6.8, 10.6, 13.8, 6.8, 11.0)
for x0, y0, x1, y1 in ((2.4, -6.8, 13.8, -6.5), (2.4, 6.5, 13.8, 6.8), (13.5, -6.8, 13.8, 6.8)):
    box("Parapet", m["render"], x0, y0, 11.0, x1, y1, 11.7)
box("Ops floor band", m["trim"], 2.7, -6.5, 3.75, 13.5, 6.5, 4.0)
box("Ops floor band", m["trim"], 2.7, -6.5, 7.15, 13.5, 6.5, 7.4)

# Uphill baggage annex: single storey, lower hipped roof.
box("Annex walls", m["render"], 13.4, -8.4, .6, 21, 7.4, 4.6)
box("Annex base course", m["stone"], 13.4, -8.55, .6, 21.15, 7.55, 1.6)
hip_roof("Annex roof", m["roof"], 13.2, -9.4, 22, 8.4, 4.7, 2.0)

# Apron veranda with a lean-to roof and timber posts.
box("Veranda deck", m["stone"], -20, 8.6, .4, 2.6, 11.2, .7)
for x in range(-19, 3, 4):
    box("Veranda post", m["timber"], x - .14, 10.7, .7, x + .14, 10.98, 3.25)
hip_roof("Veranda roof", m["roof"], -20.6, 8.5, 3.2, 11.8, 3.25, .35, .15)
box("Veranda beam", m["timber"], -20.4, 10.6, 3.05, 3.0, 11.1, 3.3)

# Apron-side doors and windows (+Y); rear windows (-Y).
for x in (-15, -7, 0):
    box("Door frame", m["timber"], x - 1.1, 8.6, .7, x + 1.1, 8.78, 3.1)
    box("Door", m["dark"], x - .85, 8.78, .7, x + .85, 8.84, 2.9)
for x in (-19, -11, -3):
    window(m["timber"], glass, x, 8.6, 1.6, 1.8, 1.3, 1)
for x in range(-19, 3, 4):
    window(m["timber"], glass, x, 8.6, 4.75, 1.8, 1.4, 1)
    window(m["timber"], glass, x, -9.6, 4.75, 1.8, 1.4, -1)
    window(m["timber"], glass, x, -9.6, 1.6, 1.8, 1.3, -1)
for x in (5.4, 8.1, 10.8):
    for z in (1.6, 4.75, 8.15):
        window(m["timber"], glass, x, 6.4, z, 1.7, 1.45, 1)
        window(m["timber"], glass, x, -6.4, z, 1.7, 1.45, -1)
for y in (-3.2, 0, 3.2):
    for z in (4.75, 8.15):
        side_window(m["timber"], glass, 13.4, y, z, 1.6, 1.45, 1)
for y in (-5.5, -1.5, 2.5):
    side_window(m["timber"], glass, -21, y, 4.75, 1.8, 1.4, -1)
box("Annex door", m["dark"], 15, 7.4, .7, 18.4, 7.5, 3.6)
box("Annex lintel", m["timber"], 14.8, 7.4, 3.6, 18.6, 7.55, 3.9)

# Name board between the storeys of the apron facade.
box("Sign board", m["dark"], -18.4, 8.6, 3.55, -.6, 8.78, 4.35)
sign("TENZING-HILLARY AIRPORT  LUKLA", m["render"], (-9.5, 8.8, 3.95), .58)

# Prayer flags strung from the ridge to the operations parapet.
box("Flag mast", m["timber"], -9.15, -.15, 10.3, -8.85, .15, 13.6)
prayer_flags(flags, (-9, 0, 13.4), (3.2, -6.6, 11.7), .5)
prayer_flags(flags, (-9, 0, 13.4), (-21.6, 9.4, 7.5), .4)
export("terminal")

# ---------------------------------------------------------------- tower
# Radius within the 4.5 m collision cylinder; roof at the 16 m facility height.
# The facility's runtime beacon light sits just above the 22.9 m mast tip.
start()
m = palette()
glass = finish("Tower glazing", (.04, .14, .19), .35, .12)
red = finish("Signal red", (.85, .04, .02), rough=.5)
prism("Tower base", m["stone"], -.3, 1.2, 3.95)
prism("Shaft", m["render"], 1.2, 10.9, 3.7, 3.55)
prism("Shaft band", m["trim"], 5.6, 5.85, 3.66)
for i in range(4):
    a = pi / 2 + tau * i / 4
    x, y = 3.46 * cos(a), 3.46 * sin(a)
    for z in (2.6, 7.0):
        slit = box("Shaft window", glass, -.45, -.08, z, .45, .08, z + 1.4, a + pi / 2)
        slit.location = (x, y, z + .7)
        frame = box("Shaft window frame", m["timber"], -.6, -.05, z - .15, .6, .05, z + 1.55, a + pi / 2)
        frame.location = (x * .983, y * .983, z + .7)
prism("Gallery", m["dark"], 10.9, 11.25, 4.45)
for i in range(16):
    a = tau * i / 16
    post = box("Rail post", m["timber"], -.04, -.04, 11.25, .04, .04, 12.25)
    post.location = (4.0 * cos(a), 4.0 * sin(a), 11.75)
prism("Handrail", m["timber"], 12.2, 12.3, 4.06, sides=16, turn=0)
prism("Cab sill", m["render"], 11.25, 11.7, 3.7)
prism("Cab", glass, 11.7, 14.7, 3.75, 4.1)
for i in range(8):
    a = pi / 8 + tau * i / 8
    mul = box("Mullion", m["timber"], -.09, -.09, 11.7, .09, .09, 14.7)
    mul.location = (3.95 * cos(a), 3.95 * sin(a), 13.2)
    mul.rotation_euler = (-.12 * sin(a), .12 * cos(a), 0)
prism("Eaves", m["timber"], 14.7, 15.0, 4.45)
prism("Roof", m["roof"], 15.0, 16.0, 4.45, .55)
prism("Mast", m["dark"], 16.0, 22.5, .09, .06, sides=6)
prism("Marker", red, 22.5, 22.9, .16, .16, sides=6)
for a in (0, pi / 2):
    box("Antenna arm", m["dark"], -1.1, -.03, 19.4, 1.1, .03, 19.48, a)
export("tower")

# ---------------------------------------------------------------- wall
# 45 m dry-stone retaining wall across the runway 24 head. The core stays in
# the 1.75 m collision half-depth; coursed facing stones dress the -Y face.
start()
m = palette()
tones = [finish("Fieldstone light", (.42, .38, .32), rough=.95),
         finish("Fieldstone grey", (.33, .32, .30), rough=.95), m["stone"]]
rng = Random(1302)
box("Wall core", m["stone"], -22.5, -1.35, -2.6, 22.5, 1.5, 5.6)
z = -.6
while z < 5.6:
    course = min(rng.uniform(.38, .56), 5.6 - z)
    x = -22.5 + rng.uniform(0, .5)
    box("Facing stone", rng.choice(tones), -22.5, -1.45, z, x, -1.35, z + course - .04)
    while x < 22.5:
        length = min(rng.uniform(.7, 1.4), 22.5 - x)
        proud = rng.uniform(.1, .22)
        if length > .2:
            box("Facing stone", rng.choice(tones), x + .03, -1.35 - proud, z + .02,
                x + length - .03, -1.35, z + course - .02)
        x += length
    z += course
x = -22.5
while x < 22.5:
    length = min(rng.uniform(.9, 1.6), 22.5 - x)
    if length > .2:
        box("Cap stone", rng.choice(tones), x + .02, -1.6, 5.6, x + length - .02, 1.6,
            5.6 + rng.uniform(.28, .4))
    x += length
export("wall")
