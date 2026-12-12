"""Original, metre-scale RKPC buildings. Blender +Y faces the apron (glTF -Z)."""
from pathlib import Path
from math import atan2, hypot, pi, sin
import bpy
import bmesh

source = Path(__file__).resolve().parent
output = source.parents[2] / "public/scenery/airports/RKPC"
output.mkdir(parents=True, exist_ok=True)


def start():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version = 0


def finish(name, color, metal=0, rough=.55):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    inputs = mat.node_tree.nodes["Principled BSDF"].inputs
    inputs["Base Color"].default_value = (*color, 1)
    inputs["Metallic"].default_value = metal
    inputs["Roughness"].default_value = rough
    return mat


def box(name, mat, center, size, pitch=0):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = center
    obj.scale = size
    obj.rotation_euler.x = pitch
    obj.data.materials.append(mat)


def roof(x, width, depth, eave, rise, mat):
    # Tangent panels follow a shallow barrel vault across the span.
    def point(i):
        t = i / 12
        return depth * (t - .5), eave + rise * sin(pi * t)

    for i in range(12):
        y, z = point(i)
        y1, z1 = point(i + 1)
        box("Standing seam", mat, (x, (y+y1)/2, (z+z1)/2),
            (width, hypot(y1-y, z1-z)+.06, .55), atan2(z1-z, y1-y))
        if width < 10:
            continue
        for side in (-1, 1):
            box("End infill", mat, (x+side*(width/2-1), (y+y1)/2, (eave+min(z,z1))/2-.4),
                (.45, y1-y, min(z,z1)-eave+.8))


def export(name):
    bpy.ops.wm.save_as_mainfile(filepath=str(source / (name + ".blend")), compress=True)
    # Retain individual architectural parts in the source, batch only for the web.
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


start()
ivory = finish("Shell", (.81, .82, .76))
glass = finish("Marine glazing", (.023, .115, .19), .32, .2)
trim = finish("Teal fascia", (.015, .32, .37), .28)
slate = finish("Basalt", (.075, .10, .135), .25)
silver = finish("Roof panels", (.46, .54, .6), .38)
box("Plinth", slate, (0, 0, 1), (426, 103, 2))
box("Curtain wall", glass, (0, 0, 9), (424, 100, 15))
for z in (6, 12, 16):
    box("Floor band", ivory, (0, 0, z), (426, 103, .8))
for x in range(-210, 211, 6):
    box("Mullion", silver, (x, 0, 9), (.32, 101, 14))
for x in range(-210, 211, 30):
    box("Pier", ivory, (x, 0, 8), (1.6, 108, 16))
for x in (-150, -90, 90, 150):
    box("Gate lobby", ivory, (x, 54, 5), (18, 11, 10))
    box("Gate windows", glass, (x, 59.6, 6), (15, .3, 4))
    box("Gate lip", trim, (x, 54, 10), (20, 12, .7))
roof(0, 432, 110, 16.5, 3.2, silver)
for x in range(-195, 196, 30):
    if abs(x) > 60:
        roof(x, 4, 84, 18, 2.4, glass)
for x in (-164, 164):
    for y in (-21, 12):
        box("Plant room", slate, (x, y, 20), (20, 10, 2))
        for dx in (-6, 0, 6):
            box("Vent", silver, (x+dx, y, 21.4), (4, 7, .85))
box("Central hall", glass, (0, 0, 10.3), (110, 110, 20.6))
roof(0, 116, 119, 20.6, 4, ivory)
for x in range(-54, 55, 6):
    box("Atrium ribs", ivory, (x, 0, 10), (.65, 112, 20))
box("Canopy", trim, (0, 56, 8), (114, 8, 1))
box("Sign band", slate, (0, 56, 16), (112, .7, 7))
bpy.context.view_layer.update()
bpy.ops.object.text_add(location=(0, 56.5, 16), rotation=(pi/2, 0, pi))
sign = bpy.context.object
sign.data.body = "JEJU   INTERNATIONAL   AIRPORT"
sign.data.align_x = sign.data.align_y = 'CENTER'
sign.data.size = 5.6
sign.data.extrude = .08
sign.data.materials.append(ivory)
bpy.ops.object.convert(target='MESH')
export("terminal")

start()
steel = finish("Steel", (.52, .61, .66), .28)
door = finish("Sliding doors", (.13, .23, .32), .28)
trim = finish("Teal", (.014, .32, .36))
light = finish("Clerestory", (.54, .79, .83))
for x in (-35, 35):
    box("Maintenance hall", steel, (x, 0, 8), (68, 72, 16))
    roof(x, 69, 75, 16, 4.2, steel)
    box("Header", trim, (x, 36.6, 15), (68, 2, 2))
    for dx in range(-25, 26, 10):
        box("Door", door, (x+dx, 36.4, 7), (9.7, .7, 14))
        box("Lights", light, (x+dx, 36.9, 10), (9, .4, 1.6))
    for dx in range(-30, 31, 10):
        roof(x+dx, 1, 75, 16.35, 4.2, trim)
export("hangars")
