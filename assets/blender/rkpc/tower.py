"""Original RKPC prototype. All dimensions in metres, Z up."""
import math
from pathlib import Path
import bpy

source = Path(__file__).resolve().parent
output = source.parents[2] / "public/scenery/airports/RKPC"
output.mkdir(parents=True, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
materials = {}


def material(name, color, metallic=0, roughness=0.6):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    shader = mat.node_tree.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = (*color, 1)
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    materials[name] = mat
    return name


stone = material("Ivory cladding", (.78, .76, .68))
metal = material("Graphite", (.065, .095, .13), .48)
glass = material("Blue glazing", (.035, .16, .23), .32, .18)
trim = material("Sea green", (.025, .39, .41), .25)
red = material("Signal red", (.9, .045, .018))


def part(name, finish):
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(materials[finish])
    return obj


def drum(name, finish, bottom, top, radius, upper=None, x=0, y=0):
    bpy.ops.mesh.primitive_cone_add(vertices=24, radius1=radius,
                                    radius2=radius if upper is None else upper,
                                    depth=top-bottom, location=(x, y, (bottom+top)/2))
    return part(name, finish)


def ribs(name, finish, count, bottom, top, radius, width, depth, flare=0):
    for i in range(count):
        angle = math.tau*i/count
        x, y = math.cos(angle), math.sin(angle)
        bpy.ops.mesh.primitive_cube_add(size=1, location=(radius*x, radius*y, (bottom+top)/2))
        obj = part(name, finish)
        obj.dimensions = (depth, width, math.hypot(top-bottom, flare))
        obj.rotation_euler = (0, math.atan2(flare, top-bottom), angle)


drum("Base", metal, 0, 1, 9.6)
drum("Operations", glass, 1, 5, 9)
ribs("Pier", stone, 24, 1, 5, 9, .62, .6)
drum("Canopy", stone, 5, 5.7, 9.6)
drum("Core", glass, 5.7, 36, 7.3)
ribs("Cladding", stone, 12, 5.7, 36, 7.32, 3, .7)
for z in range(9, 36, 4):
    drum("Spandrel", metal, z, z+.36, 7.45)
drum("Crown", stone, 36, 40, 7.8, 10.4)
drum("Belt", trim, 40, 40.6, 10.5)
drum("Gallery", metal, 40.6, 41, 11.5)
ribs("Baluster", metal, 48, 41, 42.2, 11.35, .08, .08)
bpy.ops.mesh.primitive_torus_add(major_segments=48, minor_segments=6,
                                major_radius=11.35, minor_radius=.065, location=(0, 0, 42.2))
part("Handrail", metal)
drum("Cab", glass, 41, 47, 8.8, 10.8)
ribs("Mullion", metal, 24, 41, 47, 9.8, .19, .22, 2)
drum("Eaves", metal, 47, 47.4, 11.6)
drum("Fascia", stone, 47.4, 48.6, 11.6, 11)
drum("Roof", trim, 48.6, 49, 11)
for x in (-6, 6):
    drum("Mast", metal, 49, 54.5, .16, .08, x=x)
    drum("Marker", red, 54.5, 55, .2, x=x)

bpy.ops.wm.save_as_mainfile(filepath=str(source / "tower.blend"), compress=True)
# Batch by material only in the exported scene. Retain editable parts in Blender.
for name, mat in materials.items():
    bpy.ops.object.select_all(action='DESELECT')
    for obj in bpy.context.scene.objects:
        if obj.active_material == mat:
            obj.select_set(True)
            bpy.context.view_layer.objects.active = obj
    bpy.ops.object.join()
    bpy.context.object.name = name
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
bpy.ops.export_scene.gltf(filepath=str(output / "tower.glb"), export_format='GLB', export_yup=True)
