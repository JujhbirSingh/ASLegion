"""Orient and scale NASA's "Space Shuttle (D)" orbiter model for the app.

    blender -b -P prepare_shuttle.py -- <shuttle_d.glb> <out.glb>

Source units are inches with the nose along +X and the top along -Y. The result is in
metres, centred, with the nose along glTF +Y and the top along glTF +Z.
"""
import math
import sys

import bpy
from mathutils import Matrix, Vector

src, out = sys.argv[sys.argv.index("--") + 1:]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
corners = [o.matrix_world @ Vector(c) for o in meshes for c in o.bound_box]
centre = sum(((Vector(f(c[i] for c in corners) for i in range(3))) for f in (min, max)), Vector()) / 2
fix = Matrix.Rotation(-math.pi / 2, 4, "Y") @ Matrix.Scale(0.0254, 4) @ Matrix.Translation(-centre)
for o in meshes:
    world = fix @ o.matrix_world
    o.parent = None
    o.matrix_world = Matrix.Identity(4)
    o.data.transform(world)
for o in [o for o in bpy.context.scene.objects if o.type != "MESH"]:
    bpy.data.objects.remove(o)
bpy.ops.export_scene.gltf(filepath=out, export_format="GLB", export_yup=True, export_animations=False)
