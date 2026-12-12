"""Build the RKSI architectural shells from the repository's frozen OSM rings."""
import json
import sys
from math import ceil, cos, floor, hypot, pi, sin
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[3]
CONFIG = json.loads((ROOT / "src/config/rksiScenery.json").read_text(encoding="utf8"))
PATCH = json.loads((ROOT / "public/scenery/incheon/patch.json").read_text(encoding="utf8"))
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.preferences.filepaths.save_version = 0


def material(name, rgb, roughness, metal):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*rgb, 1)
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Metallic"].default_value = metal
    return mat


materials = [
    material("Pearl aluminium", (.47, .54, .595), .43, .26),
    material("Curtain glass", (.032, .123, .185), .23, .28),
    material("Spandrel", (.045, .17, .22), .42, .34),
    material("Skylight", (.025, .135, .21), .24, .42),
    material("Rib", (.38, .45, .51), .46, .38),
]

# Project onto the long axis of T1. Reverse south for Blender's Y axis.
C, S = .82 / hypot(.82, .572), .572 / hypot(.82, .572)


def build(entry):
    feature = next(f for f in PATCH["features"] if f["id"] == entry["feature"])
    assert len(feature["parts"]) == 1
    h = feature["height"]["meters"]
    edges = []
    # Opposite winding for courtyard walls. Even-odd scanlines cut out both voids.
    for index, ring in enumerate([feature["parts"][0], *feature.get("holes", [])]):
        assert ring[0] == ring[-1]
        plan = [(C*x-S*z, S*x+C*z) for x, z in ring]
        loop = list(zip(plan, plan[1:]))
        if (sum(a*d-b*c for (a, b), (c, d) in loop) > 0) != bool(index):
            loop = [(b, a) for a, b in loop]
        edges.extend(loop)
    verts, faces, slots = [], [], []

    def face(slot, points):
        ids = []
        for u, v, y in points:
            ids.append(len(verts))
            verts.append((C*u+S*v, S*u-C*v, y))
        faces.append(ids)
        slots.append(slot)

    # Roof panels and perimeter walls share breakpoints, including concave bays.
    pitch = entry["pitchM"]
    cuts = {u for (u, v), _ in edges}
    for i in range(floor(min(cuts)/pitch), ceil(max(cuts)/pitch)):
        for fraction in (0, .035, .12, .26, .5, .74, .88, .965):
            cuts.add((i+fraction)*pitch)
    cuts = sorted(cuts)

    def ridge(u):
        return h * (.82 + .016 * (1-cos(2*pi*u/pitch)))

    def at(edge, u):
        (a, b), (c, d) = edge
        return b+(u-a)*(d-b)/(c-a)

    for left, right in zip(cuts, cuts[1:]):
        mid = (left+right)/2
        crossed = [e for e in edges if min(e[0][0], e[1][0]) < mid < max(e[0][0], e[1][0])]
        crossed.sort(key=lambda e: at(e, mid))
        assert len(crossed) % 2 == 0
        span = abs(mid/pitch-round(mid/pitch))
        slot = 4 if span < .035 else 0
        for low, high in zip(crossed[::2], crossed[1::2]):
            outline = []
            for u, first, second in ((left, low, high), (right, high, low)):
                outline.append((u, at(first, u), ridge(u)))
                if abs(at(second, u)-at(first, u)) > .0001:
                    outline.append((u, at(second, u), ridge(u)))
            if len(outline) >= 3:
                face(slot, outline)

    for edge in edges:
        (a, b), (c, d) = edge
        if hypot(c-a, d-b) < .001:
            continue
        steps = ceil(hypot(c-a, d-b)/7)
        fractions = {i/steps for i in range(steps+1)}
        if a != c:
            fractions.update((u-a)/(c-a) for u in cuts if min(a,c) < u < max(a,c))
        fractions = sorted(fractions)

        def point(t, level):
            u = a+(c-a)*t
            return (u, b+(d-b)*t, ridge(u) if level == 1 else level*h)

        for start, end in zip(fractions, fractions[1:]):
            for low, high, slot in ((0,.11,2), (.11,.45,1), (.45,.52,0),
                                    (.52,.76,1), (.76,.795,2), (.795,1,0)):
                face(slot, [point(start, low), point(end, low), point(end, high), point(start, high)])
        # Thin vertical framing, flush to the facade with a small outward reveal.
        length = hypot(c-a, d-b)
        for i in range(steps):
            u,v,_ = point(i/steps, 0)
            x,z = (c-a)/length, (d-b)/length
            face(0, [(u+x*t-z*.12, v+z*t+x*.12, y*h) for t,y in
                     ((0,.1),(.46,.1),(.46,.8),(0,.8))])

    # Raised skylights stay within the existing collision ceiling.
    def lantern(path, width, count, along_pier=False):
        def profile(i, s, lift=0):
            u, v = path(i/count)
            if along_pier:
                u += s*width
            else:
                v += s*width
            return (u, v, h*(.878 + .113*(1-s*s) + lift))

        for i in range(count):
            for j in range(-6, 6):
                a, b = j/6, (j+1)/6
                slot = 0 if j in (-6, 5) else 4 if j in (-1, 0) else 3
                face(slot, [profile(i,a), profile(i,b), profile(i+1,b), profile(i+1,a)])
                face(0, [profile(i,a,.006), profile(i,b,.006),
                         profile(i+.1,b,.006), profile(i+.1,a,.006)])
            for side in (-1, 1):
                a, b = profile(i,side), profile(i+1,side)
                face(2, [a, b, (*b[:2], h*.8), (*a[:2], h*.8)])
        for end in (0, count):
            for j in range(-6, 6):
                a, b = profile(end,j/6), profile(end,(j+1)/6)
                face(2, [a, b, (*b[:2], h*.8), (*a[:2], h*.8)])

    if entry["id"] == "terminal1":
        for offset in (-34, 34):
            lantern(lambda t: (-454+470*t, -340+offset+.001*(470*t-235)**2), 16, 52)
        # Narrow strips along the two projecting piers.
        for side in (-1, 1):
            for i in range(38):
                def pier(k, delta):
                    return (-220+side*(193+.312*k*8)+delta, -390-k*8, h*.87)
                for start, stop, slot in ((0, 1, 3), (0, .09, 0)):
                    face(slot, [pier(i+start,-8), pier(i+start,8),
                                pier(i+stop,8), pier(i+stop,-8)])
    elif entry["id"] == "terminal2":
        # Three bowed daylight bands over the hall and four tapered wing runs.
        for offset, width in ((-57, 15), (0, 24), (57, 15)):
            lantern(lambda t: (-526+578*t, -2832+offset-17*sin(pi*t)), width, 58)
        for u, drift in ((-570, -22), (106, 12)):
            lantern(lambda t: (u+drift*t, -2970-354*t), 7, 36, along_pier=True)
        for u, drift in ((-651, 76), (169, -62)):
            lantern(lambda t: (u+drift*(.65*t+.35*t*t), -2430-230*t), 6, 24, along_pier=True)
    elif entry["id"] == "transport":
        for i in range(48):
            def dome(k, r):
                angle = k*pi/24
                return (-220+41*r*cos(angle), -80+54*r*sin(angle), h*(.995-.15*r*r))
            face(3, [dome(i,0), dome(i+.16,.85), dome(i+1,.85)])
            face(0, [dome(i,.85), dome(i,1), dome(i+1,1), dome(i+1,.85)])
            face(4, [dome(i,0), dome(i,.85), dome(i+.16,.85)])
    else:
        lantern(lambda t: (-310+260*t, -1230), 11, 26)

    mesh = bpy.data.meshes.new(entry["id"])
    mesh.from_pydata(verts, [], faces)
    for mat in materials:
        mesh.materials.append(mat)
    for poly, slot in zip(mesh.polygons, slots):
        poly.material_index = slot
    mesh.update()
    bpy.context.scene.collection.objects.link(bpy.data.objects.new(entry["id"], mesh))


def export(stem):
    for facility in CONFIG["buildings"]:
        build(facility)
    output = ROOT / "public" / CONFIG["asset"]
    output.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(Path(__file__).with_name(stem+".blend")), compress=True)
    bpy.ops.export_scene.gltf(filepath=str(output), export_format="GLB", export_yup=True)


if "--terminal2-only" not in sys.argv:
    export("architecture")
    for obj in list(bpy.context.scene.objects):
        bpy.data.objects.remove(obj, do_unlink=True)

CONFIG = json.loads((ROOT / "src/config/rksiTerminal2.json").read_text(encoding="utf8"))
PATCH = {"features": [CONFIG["footprint"]]}
export("terminal2")
