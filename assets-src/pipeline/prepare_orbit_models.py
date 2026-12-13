"""Cuts and scales the models used by the Apollo 9 and Starship replays.

Sources, in assets-src/dl:
  saturn_v.glb, lunar_module.glb, apollo_soyuz.glb   NASA 3D Resources
  starship_block3.glb   "SpaceX Starship Block 3" by Clarence365 on Sketchfab, CC BY 4.0. Split into stages here,
                        with the smallest engine pipes left out.
Every result is in metres, with the nose along +Y and the origin at the middle of its length.
Run:  node undraco.mjs ../dl/lunar_module.glb ../dl/lunar_module_plain.glb ../../frontend/node_modules/three
      python prepare_orbit_models.py
"""
import json
import struct
from pathlib import Path

import numpy as np

HERE = Path(__file__).parent
DL, OUT = HERE.parent / "dl", HERE.parent.parent / "frontend" / "public" / "models"
TYPES = {5126: np.float32, 5123: np.uint16, 5125: np.uint32, 5121: np.uint8}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def matrix(n):
    if "matrix" in n:
        return np.array(n["matrix"], float).reshape(4, 4).T
    t, r = np.eye(4), np.eye(4)
    t[:3, 3] = n.get("translation", [0, 0, 0])
    x, y, z, w = n.get("rotation", [0, 0, 0, 1])
    r[:3, :3] = [[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                 [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]
    return t @ r @ np.diag([*n.get("scale", [1, 1, 1]), 1])


class Source:
    def __init__(self, name):
        b = (DL / name).read_bytes()
        n = struct.unpack("<I", b[12:16])[0]
        self.j, self.b = json.loads(b[20:20 + n]), b[28 + n:]
        self.parts = []                                     # (names from the root down, material, attributes, triangles)
        for r in self.j["scenes"][self.j.get("scene", 0)]["nodes"]:
            self._walk(r, np.eye(4), [])

    def _read(self, i):
        a = self.j["accessors"][i]
        v, n, d = self.j["bufferViews"][a["bufferView"]], WIDTH[a["type"]], np.dtype(TYPES[a["componentType"]])
        o, stride = v.get("byteOffset", 0) + a.get("byteOffset", 0), v.get("byteStride") or n * d.itemsize
        if stride == n * d.itemsize:
            return np.frombuffer(self.b, d, a["count"] * n, o).reshape(-1, n)
        raw = np.frombuffer(self.b, np.uint8, stride * (a["count"] - 1) + n * d.itemsize, o)
        return raw[np.arange(a["count"])[:, None] * stride + np.arange(n * d.itemsize)].copy().view(d).reshape(-1, n)

    def _walk(self, i, m, names):
        n = self.j["nodes"][i]
        m, names = m @ matrix(n), [*names, n.get("name", "")]
        for p in self.j["meshes"][n["mesh"]]["primitives"] if "mesh" in n else []:
            at = {k: self._read(p["attributes"][k]) for k in ("POSITION", "NORMAL", "TEXCOORD_0") if k in p["attributes"]}
            if at.get("TEXCOORD_0") is not None and at["TEXCOORD_0"].dtype != np.float32:
                at["TEXCOORD_0"] = (at["TEXCOORD_0"] / np.iinfo(at["TEXCOORD_0"].dtype).max).astype(np.float32)
            at["POSITION"] = at["POSITION"] @ m[:3, :3].T + m[:3, 3]
            if "NORMAL" in at:
                q = at["NORMAL"] @ np.linalg.inv(m[:3, :3])
                at["NORMAL"] = q / np.maximum(np.linalg.norm(q, axis=1, keepdims=True), 1e-12)
            t = (self._read(p["indices"]).ravel() if "indices" in p else np.arange(len(at["POSITION"]))).astype(np.int64).reshape(-1, 3)
            if np.linalg.det(m[:3, :3]) < 0:
                t = t[:, ::-1]
            self.parts.append((names, p.get("material"), at, t))
        for k in n.get("children", []):
            self._walk(k, m, names)


def cut(parts, axis, lo=-np.inf, hi=np.inf):
    """Keeps what lies between two planes across an axis. Triangles on a plane are cut along it."""
    for limit, sign in ((lo, 1.0), (hi, -1.0)):
        if not np.isfinite(limit):
            continue
        out = []
        for names, mat, at, tri in parts:
            d = sign * (at["POSITION"][:, axis] - limit)
            inside = (d >= 0)[tri]
            k = inside.sum(1)
            keep, new, extra, n = [tri[k == 3]], [], {a: [] for a in at}, len(d)
            for t, ins in zip(tri[(k > 0) & (k < 3)], inside[(k > 0) & (k < 3)]):
                poly = []
                for a, b, ia, ib in ((t[0], t[1], ins[0], ins[1]), (t[1], t[2], ins[1], ins[2]), (t[2], t[0], ins[2], ins[0])):
                    if ia:
                        poly.append(a)
                    if ia != ib:
                        f = d[a] / (d[a] - d[b])
                        for q in at:
                            extra[q].append(at[q][a] * (1 - f) + at[q][b] * f)
                        poly.append(n)
                        n += 1
                new += [(poly[0], poly[i], poly[i + 1]) for i in range(1, len(poly) - 1)]
            if new:
                keep.append(np.array(new, np.int64))
                at = {q: np.vstack([at[q], np.array(extra[q])]) for q in at}
            tri = np.vstack(keep)
            if len(tri):
                out.append((names, mat, at, tri))
        parts = out
    return parts


def move(parts, rot=np.eye(3), scale=1.0, shift=(0, 0, 0)):
    rot = np.asarray(rot, float)
    return [(n, m, {**at, "POSITION": at["POSITION"] @ rot.T * scale + np.asarray(shift, float), **({"NORMAL": at["NORMAL"] @ rot.T} if "NORMAL" in at else {})}, t) for n, m, at, t in parts]


def bounds(parts):
    p = np.vstack([at["POSITION"][np.unique(t)] for _, _, at, t in parts])
    return p.min(0), p.max(0)


def centre(parts):
    lo, hi = bounds(parts)
    return move(parts, shift=-(lo + hi) / 2)


def write(name, groups, credit):
    """groups: (source, parts) pairs. Parts that share a material become one mesh."""
    j = dict(asset=dict(version="2.0", generator="prepare_orbit_models.py", extras=credit), scene=0, scenes=[dict(nodes=[0])], nodes=[dict(mesh=0, name=name)],
             meshes=[dict(primitives=[])], accessors=[], bufferViews=[], buffers=[], materials=[], textures=[], images=[], samplers=[])
    blob, used = bytearray(), set()

    def view(data, target=None):
        while len(blob) % 4:
            blob.append(0)
        j["bufferViews"].append(dict(buffer=0, byteOffset=len(blob), byteLength=len(data), **({"target": target} if target else {})))
        blob.extend(data)
        return len(j["bufferViews"]) - 1

    def accessor(a, kind, target):
        a = np.ascontiguousarray(a)
        j["accessors"].append(dict(bufferView=view(a.tobytes(), target), componentType={"f": 5126, "I": 5125, "H": 5123}[a.dtype.char if a.dtype.char != "L" else "I"], count=len(a) if kind != "SCALAR" else a.size, type=kind,
                                   **(dict(min=a.min(0).tolist(), max=a.max(0).tolist()) if kind == "VEC3" else {})))
        return len(j["accessors"]) - 1

    for src, parts in groups:
        images, textures, samplers = {}, {}, {}

        def image(i):
            if i not in images:
                im = dict(src.j["images"][i])
                v = src.j["bufferViews"][im["bufferView"]]
                im["bufferView"] = view(src.b[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]])
                j["images"].append(im)
                images[i] = len(j["images"]) - 1
            return images[i]

        def texture(i):
            if i not in textures:
                t = json.loads(json.dumps(src.j["textures"][i]))
                if "source" in t:
                    t["source"] = image(t["source"])
                for ext in t.get("extensions", {}).values():
                    if "source" in ext:
                        ext["source"] = image(ext["source"])
                if "sampler" in t:
                    if t["sampler"] not in samplers:
                        j["samplers"].append(src.j["samplers"][t["sampler"]])
                        samplers[t["sampler"]] = len(j["samplers"]) - 1
                    t["sampler"] = samplers[t["sampler"]]
                used.update(t.get("extensions", {}))
                j["textures"].append(t)
                textures[i] = len(j["textures"]) - 1
            return textures[i]

        def fix(o, has_uv):
            if isinstance(o, dict):
                r = {}
                for k, v in o.items():
                    if k.endswith("Texture") and isinstance(v, dict):
                        if has_uv and v.get("texCoord", 0) == 0:
                            r[k] = {**v, "index": texture(v["index"])}
                    else:
                        r[k] = fix(v, has_uv)
                return r
            return [fix(x, has_uv) for x in o] if isinstance(o, list) else o

        for key in sorted({(-1 if m is None else m, tuple(sorted(at))) for _, m, at, _ in parts}):
            same = [(at, t) for _, m, at, t in parts if (-1 if m is None else m, tuple(sorted(at))) == key]
            pos, tri, n = {a: [] for a in key[1]}, [], 0
            for at, t in same:
                ids, back = np.unique(t, return_inverse=True)
                for a in key[1]:
                    pos[a].append(at[a][ids])
                tri.append(back.reshape(-1, 3) + n)
                n += len(ids)
            prim = dict(attributes={a: accessor(np.vstack(v).astype(np.float32), "VEC2" if a == "TEXCOORD_0" else "VEC3", 34962) for a, v in pos.items()},
                        indices=accessor(np.vstack(tri).astype(np.uint32 if n > 65535 else np.uint16), "SCALAR", 34963))
            if key[0] >= 0:
                m = fix(src.j["materials"][key[0]], "TEXCOORD_0" in key[1])
                used.update(m.get("extensions", {}))
                j["materials"].append(m)
                prim["material"] = len(j["materials"]) - 1
            j["meshes"][0]["primitives"].append(prim)
    if used:
        j["extensionsUsed"] = sorted(used)
    j = {k: v for k, v in j.items() if v != []}
    while len(blob) % 4:
        blob.append(0)
    j["buffers"] = [dict(byteLength=len(blob))]
    text = json.dumps(j, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    (OUT / name).write_bytes(struct.pack("<III", 0x46546C67, 2, 28 + len(text) + len(blob)) + struct.pack("<II", len(text), 0x4E4F534A) + text + struct.pack("<II", len(blob), 0x004E4942) + bytes(blob))
    lo, hi = bounds([p for _, ps in groups for p in ps])
    print(f"{name}: {(OUT / name).stat().st_size / 1e6:.1f} MB, {sum(len(t) for _, ps in groups for *_, t in ps)} triangles, size {np.round(hi - lo, 2)} m")


NASA = dict(source="NASA 3D Resources, https://science.nasa.gov/3d-resources/", changes="Cut, scaled and centred")


def saturn():
    """Cuts the Saturn V where its stages parted. 110.6 m is the full height with the escape tower."""
    s = Source("saturn_v.glb")
    lo, hi = bounds(s.parts)
    k = 110.6 / (hi[1] - lo[1])
    c = (lo + hi) / 2
    parts = move(s.parts, shift=(-c[0], -lo[1], -c[2]))
    parts = move(parts, scale=k)
    joints = dict(first=42.1, second=67.0, tower=99.9)      # m above the engines, at the joints drawn on the model
    write("saturn_v.glb", [(s, centre(parts))], NASA)
    write("saturn_v_2.glb", [(s, centre(cut(parts, 1, joints["first"])))], NASA)
    write("saturn_v_2b.glb", [(s, centre(cut(parts, 1, joints["first"], joints["tower"])))], NASA)
    write("saturn_v_3.glb", [(s, centre(cut(parts, 1, joints["second"], joints["tower"])))], NASA)


def apollo():
    """The command and service module from the Apollo-Soyuz model, alone and joined to the lunar module."""
    a, l = Source("apollo_soyuz.glb"), Source("lunar_module_plain.glb")
    csm = cut(a.parts, 0, hi=-0.62)
    lo, hi = bounds(csm)
    cone = cut(a.parts, 0, -3.5, -0.62)
    turn = np.array([[0, -1, 0], [1, 0, 0], [0, 0, 1.0]])   # +X to +Y
    csm = centre(move(csm, turn, 11.03 / (hi[0] - lo[0])))   # 11.03 m with the engine bell
    write("apollo_csm.glb", [(a, csm)], NASA)
    write("apollo_cm.glb", [(a, centre(move(cone, turn, 11.03 / (hi[0] - lo[0]))))], NASA)
    lo, hi = bounds(l.parts)
    lm = centre(move(l.parts, np.diag([1, -1, -1.0]), 7.04 / (hi[1] - lo[1])))   # upside down, 7.04 m tall
    top = bounds(csm)[1][1]
    both = move(lm, shift=(0, top - bounds(lm)[0][1] - 0.25, 0))
    mid = (bounds(both)[1][1] + bounds(csm)[0][1]) / 2
    write("apollo_docked.glb", [(a, move(csm, shift=(0, -mid, 0))), (l, move(both, shift=(0, -mid, 0)))], NASA)


def starship():
    s = Source("starship_block3.glb")
    lo, hi = bounds(s.parts)
    k = 124.4 / (hi[1] - lo[1])                             # m, published height of the whole Block 3 vehicle
    parts = move([p for p in s.parts if not (any("Raptor" in n for n in p[0]) and len(p[3]) in (5054, 246, 288, 1792))], scale=k)
    credit = dict(title="SpaceX Starship Block 3", author="Clarence365, https://sketchfab.com/clarence365", license="CC BY 4.0, http://creativecommons.org/licenses/by/4.0/",
                  source="https://sketchfab.com/3d-models/spacex-starship-block-3-6f6c6f88a3eb4b4d822fdca66733fbb2", changes="Split into stages, scaled and centred, smallest engine pipes left out")
    ship = [p for p in parts if not any("Superheavy" in n for n in p[0])]
    boost = [p for p in parts if any("Superheavy" in n for n in p[0])]
    write("starship_stack.glb", [(s, centre(parts))], credit)
    write("starship_ship.glb", [(s, centre(ship))], credit)


if __name__ == "__main__":
    saturn()
    apollo()
    starship()
