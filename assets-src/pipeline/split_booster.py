"""Makes one side booster from the booster-pair model: keeps the +x half and moves its axis to x = 0.

    python split_booster.py <stage_1.glb> <side_booster.glb>
"""
import json, struct, sys
import numpy as np

SRC, OUT = sys.argv[1:]
b = open(SRC, "rb").read()
n = struct.unpack("<I", b[12:16])[0]; j = json.loads(b[20:20 + n]); bin_ = b[28 + n:]
def acc(i):
    a = j["accessors"][i]; v = j["bufferViews"][a["bufferView"]]
    dt = {5126: "<f4", 5125: "<u4", 5123: "<u2"}[a["componentType"]]; w = {"SCALAR": 1, "VEC3": 3}[a["type"]]
    o = v.get("byteOffset", 0) + a.get("byteOffset", 0); st = v.get("byteStride")
    sz = np.dtype(dt).itemsize * w
    if st and st != sz:
        return np.stack([np.frombuffer(bin_, dt, w, o + k * st) for k in range(a["count"])])
    return np.frombuffer(bin_, dt, a["count"] * w, o).reshape(-1, w)
out = bytearray(); views, accs, prims = [], [], []
def put(a, target, typ, mm=False):
    while len(out) % 4: out.append(0)
    views.append(dict(buffer=0, byteOffset=len(out), byteLength=a.nbytes, target=target)); out.extend(a.tobytes())
    e = dict(bufferView=len(views) - 1, componentType={"f": 5126, "u": 5125}[a.dtype.kind], count=len(a), type=typ)
    if mm: e.update(min=[float(x) for x in a.min(0)], max=[float(x) for x in a.max(0)])
    accs.append(e); return len(accs) - 1
ext = []
for p in j["meshes"][0]["primitives"]:
    P, N, I = acc(p["attributes"]["POSITION"]), acc(p["attributes"]["NORMAL"]), acc(p["indices"]).reshape(-1, 3).astype("<u4")
    I = I[P[I][:, :, 0].mean(1) > 0]
    if not len(I): continue
    u, inv = np.unique(I, return_inverse=True)
    P, N = P[u].astype("<f4").copy(), N[u].astype("<f4"); ext.append(P)
    prims.append([P, N, inv.reshape(-1, 1).astype("<u4"), p.get("material")])
allp = np.vstack(ext); body = allp[(allp[:, 1] > 20) & (allp[:, 1] < 45)]
cx = 0.5 * (body[:, 0].min() + body[:, 0].max()); print("axis at x =", cx, "extent", allp.min(0), allp.max(0))
pr = []
for P, N, I, m in prims:
    P[:, 0] -= cx
    e = dict(attributes=dict(POSITION=put(P, 34962, "VEC3", True), NORMAL=put(N, 34962, "VEC3")), indices=put(I, 34963, "SCALAR"))
    if m is not None: e["material"] = m
    pr.append(e)
g = {k: v for k, v in j.items() if k in ("asset", "materials", "scene", "scenes", "nodes")}
g["nodes"] = [dict(mesh=0, name="side_booster", translation=j["nodes"][0]["translation"])]; g["scenes"] = [dict(nodes=[0])]; g["scene"] = 0
g.update(meshes=[dict(name="side_booster", primitives=pr)], accessors=accs, bufferViews=views, buffers=[dict(byteLength=len(out))])
js = json.dumps(g, separators=(",", ":")).encode(); js += b" " * (-len(js) % 4); out += b"\0" * (-len(out) % 4)
open(OUT, "wb").write(struct.pack("<III", 0x46546C67, 2, 28 + len(js) + len(out)) + struct.pack("<II", len(js), 0x4E4F534A) + js + struct.pack("<II", len(out), 0x004E4942) + out)
print("ok", len(out))
