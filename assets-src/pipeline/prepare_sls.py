"""Split NASA's SLS Block 1 model into six detachable render groups.

Run with Blender 5.x:
  blender -b "<Block 1 (GNC markings).blend>" --disable-autoexec -P prepare_sls.py -- <out_dir> [preview_dir]

Source units are metres with +Z along the rocket axis. NASA's .blend keeps the
engines, intertank fittings, LVSA, service module, ogive and raceways but is missing
the smooth outer skins of the core stage, both boosters and the abort tower. Those
skins are rebuilt here as lathed shells fitted to the remaining parts (core radius
4.2 m from the LVSA base, booster axis x = +/-6.2 m from the attach rings).

Each exported section GLB
has its origin at the section centre on that axis and keeps the rocket axis along
glTF +Y. The station table written to sls_sections.json holds the distance from the
engine exit plane to each section centre, which is what the solver uses to place a
section inside the assembly.
"""
import bpy, bmesh, json, os, sys
from mathutils import Vector

args = sys.argv[sys.argv.index("--") + 1:]
OUT = args[0]
PREVIEW = args[1] if len(args) > 1 else None
os.makedirs(OUT, exist_ok=True)

# Core-axis cut planes (m, source Z). Boosters are grouped by hierarchy instead.
CUTS = [45.4, 63.75, 75.35, 81.6]
LABELS = ["Booster pair", "Aft core", "Forward core", "Upper stage", "Service module", "Crew capsule and abort tower"]
BOOSTER_X = 6.2
MIN_PART = 0.22          # drop fittings smaller than this (m)
TARGET_TRIS = 230_000

deps = bpy.context.evaluated_depsgraph_get()


def ancestry(o):
    names = []
    while o:
        names.append(o.name)
        o = o.parent
    return names


def colour(mat):
    if mat is None:
        return (0.86, 0.86, 0.85)
    c = tuple(round(x, 2) for x in mat.diffuse_color[:3])
    # Pure black and pure white read as holes or glare under the globe's sun.
    if max(c) < 0.05:
        return (0.06, 0.06, 0.065)
    if min(c) > 0.93:
        return (0.88, 0.88, 0.87)
    return c


parts = []
total = 0
for o in bpy.data.objects:
    if o.type != "MESH" or not len(o.data.polygons):
        continue
    bb = [o.matrix_world @ Vector(c) for c in o.bound_box]
    size = max(max(v[i] for v in bb) - min(v[i] for v in bb) for i in range(3))
    if size < MIN_PART:
        continue
    up = ancestry(o)
    booster = any(n.startswith("SRB_") or n.startswith("Dummy_SRB") for n in up)
    if any(n.startswith("Metal_loo") for n in up):
        continue                             # ground-support loops, partly displaced in the source
    if booster:
        mid = sum(bb, Vector()) / 8
        if min(abs(mid.x - BOOSTER_X), abs(mid.x + BOOSTER_X)) > 3.2 or abs(mid.y) > 3.2:
            continue                         # stray part left away from the vehicle
    parts.append((o, booster, size))
    total += sum(len(p.vertices) - 2 for p in o.data.polygons)
print("kept parts", len(parts), "tris", total)

ogive = next(o for o, *_ in parts if o.name.startswith("Ogive"))
_w = [ogive.matrix_world @ v.co for v in ogive.data.vertices]
_top = max(v.z for v in _w)
OGIVE_TOP = max((v.x ** 2 + v.y ** 2) ** 0.5 for v in _w if v.z > _top - 0.15)
print("ogive top radius", OGIVE_TOP, "at", _top)
mats = {}


def shared_material(c):
    if c not in mats:
        m = bpy.data.materials.new("c_%02d_%02d_%02d" % tuple(int(x * 99) for x in c))
        m.use_nodes = True
        b = m.node_tree.nodes["Principled BSDF"]
        b.inputs["Base Color"].default_value = (*c, 1)
        b.inputs["Roughness"].default_value = 0.62
        b.inputs["Metallic"].default_value = 0.0
        mats[c] = m
    return mats[c]


scene = bpy.data.scenes.new("out")
bpy.context.window.scene = scene
sections = [[] for _ in range(6)]


def add(section, mesh, name):
    ob = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(ob)
    sections[section].append(ob)
    return ob


for o, booster, size in parts:
    me = o.data.copy()
    cols = [colour(m) for m in o.data.materials] or [colour(None)]
    me.transform(o.matrix_world)
    if o.matrix_world.determinant() < 0:
        me.flip_normals()
    me.materials.clear()
    for c in cols:
        me.materials.append(shared_material(c))
    tris = sum(len(p.vertices) - 2 for p in me.polygons)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0005)
    bm.to_mesh(me)
    bm.free()
    # Decimate dense parts hard, large shells lightly.
    budget = 4000 if size > 8 or tris > 30000 else 700 if size > 2.2 else 160 if size > 0.8 else 40
    if tris > budget:
        tmp = bpy.data.objects.new("tmp", me)
        scene.collection.objects.link(tmp)
        d = tmp.modifiers.new("d", "DECIMATE")
        d.ratio = budget / tris
        bpy.context.view_layer.update()
        me2 = bpy.data.meshes.new_from_object(tmp.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        bpy.data.objects.remove(tmp)
        me = me2
    if booster:
        add(0, me, o.name)
        continue
    zs = [v.co.z for v in me.vertices]
    if not zs:
        continue
    lo, hi = min(zs), max(zs)
    edges = [-1e6] + CUTS + [1e6]
    for k in range(5):
        a, b = edges[k], edges[k + 1]
        if hi <= a + 0.02 or lo >= b - 0.02:
            continue
        if lo >= a - 0.4 and hi <= b + 0.4:      # whole part belongs here
            if not (a <= (lo + hi) / 2 < b):
                continue
            add(k + 1, me, o.name)
            break
        piece = me.copy()
        bm = bmesh.new()
        bm.from_mesh(piece)
        for plane, normal in ((a, -1), (b, 1)):
            if abs(plane) > 1e5:
                continue
            geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
            bmesh.ops.bisect_plane(bm, geom=geom, plane_co=(0, 0, plane), plane_no=(0, 0, normal), clear_outer=True)
        bm.to_mesh(piece)
        bm.free()
        if len(piece.polygons):
            add(k + 1, piece, o.name)

FOAM = (0.62, 0.25, 0.055)
WHITE = (0.82, 0.82, 0.81)
DARK = (0.06, 0.06, 0.065)
STEEL = (0.3, 0.3, 0.32)


def lathe(section, profile, c, cx=0.0, segments=64):
    """Surface of revolution from (z, radius) pairs, listed bottom to top."""
    import math
    verts, faces = [], []
    for z, r in profile:
        for i in range(segments):
            a = 2 * math.pi * i / segments
            verts.append((cx + r * math.cos(a), r * math.sin(a), z))
    for j in range(len(profile) - 1):
        for i in range(segments):
            k = (i + 1) % segments
            faces.append((j * segments + i, j * segments + k, (j + 1) * segments + k, (j + 1) * segments + i))
    me = bpy.data.meshes.new("shell")
    me.from_pydata(verts, [], faces)
    me.materials.append(shared_material(c))
    return add(section, me, "shell")


for cx in (-BOOSTER_X, BOOSTER_X):
    lathe(0, [(0.9, 1.85), (1.6, 1.72), (2.6, 1.35), (3.4, 1.0), (3.4, 0.0)], DARK, cx)
    lathe(0, [(2.1, 0.0), (2.1, 2.62), (2.45, 2.6), (4.9, 1.86)], WHITE, cx)
    lathe(0, [(4.9, 1.86), (46.9, 1.86), (47.6, 1.8), (50.6, 1.12), (52.2, 0.72), (53.1, 0.42), (53.5, 0.16), (53.6, 0.0)], WHITE, cx)
    for z in (12.6, 20.6, 28.7, 36.8, 44.6):      # segment joints
        lathe(0, [(z - 0.16, 1.865), (z - 0.16, 1.9), (z + 0.16, 1.9), (z + 0.16, 1.865)], STEEL, cx)
lathe(1, [(4.6, 0.0), (4.6, 4.05), (4.9, 4.15), (10.2, 4.15), (10.3, 4.2), (45.4, 4.2)], FOAM)
lathe(2, [(45.4, 4.2), (49.2, 4.2), (49.3, 4.16), (62.4, 4.16), (62.5, 4.2), (63.75, 4.2)], FOAM)
lathe(3, [(63.75, 4.2), (64.2, 4.2)], STEEL)
lathe(3, [(72.0, 2.55), (75.35, 2.55)], WHITE)
lathe(4, [(75.35, 2.6), (76.9, 2.6)], WHITE)
lathe(4, [(80.9, 2.55), (81.6, 2.55)], WHITE)
lathe(5, [(81.6, 2.55), (82.2, 2.56)], WHITE)
lathe(5, [(85.5, OGIVE_TOP), (86.3, OGIVE_TOP * 0.74), (87.3, 0.52), (93.9, 0.46), (94.1, 0.5), (95.0, 0.34), (95.7, 0.0)], WHITE, segments=40)

# Close the cut ends so a detached section is not see-through.
cap_mat = shared_material((0.16, 0.16, 0.17))


def cap(section, z, radius):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=48, radius1=radius, radius2=radius, depth=0.12)
    me = bpy.data.meshes.new("cap")
    bm.to_mesh(me)
    bm.free()
    me.transform(__import__("mathutils").Matrix.Translation((0, 0, z)))
    me.materials.append(cap_mat)
    add(section, me, "cap")


def shell_radius(section, z):
    r = 0
    for ob in sections[section]:
        if ob.name.startswith("cap"):
            continue
        for v in ob.data.vertices:
            if abs(v.co.z - z) < 0.7:
                r = max(r, (v.co.x ** 2 + v.co.y ** 2) ** 0.5)
    return r


info = []
exported = []
for k, obs in enumerate(sections):
    zs = [v.co.z for ob in obs for v in ob.data.vertices]
    lo, hi = min(zs), max(zs)
    info.append([lo, hi])
for k in range(1, 6):
    lo, hi = info[k]
    if k > 1:
        cap(k, CUTS[k - 2] + 0.1, min(shell_radius(k, CUTS[k - 2]) * 0.93, 4.0))
    if k < 5:
        cap(k, CUTS[k - 1] - 0.1, min(shell_radius(k, CUTS[k - 1]) * 0.93, 4.0))

BASE = min(i[0] for i in info)
table = []
for k, obs in enumerate(sections):
    bpy.ops.object.select_all(action="DESELECT")
    for ob in obs:
        ob.select_set(True)
    bpy.context.view_layer.objects.active = obs[0]
    if len(obs) > 1:
        bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    ob.name = ob.data.name = "stage_%d" % (k + 1)
    me = ob.data
    for p in me.polygons:
        p.use_smooth = True
    me.set_sharp_from_angle(angle=0.6)
    lo, hi = info[k]
    centre = (lo + hi) / 2
    rad = max((v.co.x ** 2 + v.co.y ** 2) ** 0.5 for v in me.vertices)
    tris = sum(len(p.vertices) - 2 for p in me.polygons)
    table.append({"stage": k + 1, "label": LABELS[k], "station_m": round(centre - BASE, 3),
                  "length_m": round(hi - lo, 3), "max_radius_m": round(rad, 3), "triangles": tris})
    exported.append((ob, centre))
print(json.dumps(table, indent=1))

if PREVIEW:
    import math
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
    sun.data.energy = 3
    sun.rotation_euler = (0.9, 0.3, 0.6)
    scene.collection.objects.link(cam)
    scene.collection.objects.link(sun)
    scene.camera = cam
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = 104
    cam.location = (70, -200, 48)
    cam.rotation_euler = (math.pi / 2, 0, math.atan2(70, 200))
    cam.data.clip_end = 1000
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.display.shading.color_type = "MATERIAL"
    scene.display.shading.light = "STUDIO"
    for m in mats.values():
        m.diffuse_color = m.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value
    scene.render.resolution_x, scene.render.resolution_y = 700, 1400
    scene.render.filepath = os.path.join(PREVIEW, "sls_assembled.png")
    bpy.ops.render.render(write_still=True)
    for i, (ob, _) in enumerate(exported):
        ob.location.z = i * 9 - 22
    cam.data.ortho_scale = 150
    scene.render.filepath = os.path.join(PREVIEW, "sls_exploded.png")
    bpy.ops.render.render(write_still=True)
    for ob, _ in exported:
        ob.location.z = 0

OPTS = dict(export_format="GLB", use_selection=True, export_yup=True, export_apply=True,
            export_texcoords=False, export_animations=False)
for ob, _ in exported:
    ob.location.z = -BASE
    ob.select_set(True)
bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, "sls_assembled.glb"), **OPTS)
for k, (ob, centre) in enumerate(exported):
    bpy.ops.object.select_all(action="DESELECT")
    ob.location.z = -centre
    ob.select_set(True)
    bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, "stage_%d.glb" % (k + 1)), **OPTS)
with open(os.path.join(OUT, "sls_sections.json"), "w") as f:
    json.dump({"length_m": round(max(i[1] for i in info) - BASE, 3), "sections": table}, f, indent=2)
