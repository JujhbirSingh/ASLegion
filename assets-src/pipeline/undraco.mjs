// Writes a copy of a Draco-compressed GLB with plain buffers, using the decoder that ships with Three.js.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const [, , from, to, three] = process.argv;
const src = readFileSync(`${three}/examples/jsm/libs/draco/draco_decoder.js`, "utf8");
const mod = { exports: {} };
new Function("module", "exports", "require", "__dirname", "__filename", src)(mod, mod.exports, createRequire(import.meta.url), ".", "draco_decoder.js");
const d = await mod.exports();
const b = readFileSync(from), n = b.readUInt32LE(12), j = JSON.parse(b.subarray(20, 20 + n)), bin = b.subarray(28 + n);
const parts = [bin]; let size = bin.length;
const put = (arr) => { while (size % 4) { parts.push(Buffer.alloc(1)); size++; } const u = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength); j.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: u.length }); parts.push(u); size += u.length; return j.bufferViews.length - 1; };
for (const m of j.meshes) for (const p of m.primitives) {
  const x = p.extensions?.KHR_draco_mesh_compression;
  if (!x) continue;
  const v = j.bufferViews[x.bufferView], raw = bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);
  const buf = new d.DecoderBuffer(), dec = new d.Decoder(), g = new d.Mesh();
  buf.Init(new Int8Array(raw), raw.length);
  if (!dec.DecodeBufferToMesh(buf, g).ok()) throw new Error("Draco data could not be read");
  const idx = new Uint32Array(g.num_faces() * 3), face = new d.DracoInt32Array();
  for (let i = 0; i < g.num_faces(); i++) { dec.GetFaceFromMesh(g, i, face); for (let k = 0; k < 3; k++) idx[i * 3 + k] = face.GetValue(k); }
  Object.assign(j.accessors[p.indices], { bufferView: put(idx), byteOffset: 0, componentType: 5125, count: idx.length });
  for (const [name, id] of Object.entries(x.attributes)) {
    const a = dec.GetAttributeByUniqueId(g, id), f = new d.DracoFloat32Array(), c = a.num_components();
    dec.GetAttributeFloatForAllPoints(g, a, f);
    const out = new Float32Array(g.num_points() * c);
    for (let i = 0; i < out.length; i++) out[i] = f.GetValue(i);
    Object.assign(j.accessors[p.attributes[name]], { bufferView: put(out), byteOffset: 0, componentType: 5126, count: g.num_points(), normalized: false });
  }
  delete p.extensions;
}
for (const k of ["extensionsUsed", "extensionsRequired"]) if (j[k]) { j[k] = j[k].filter((e) => e !== "KHR_draco_mesh_compression"); if (!j[k].length) delete j[k]; }
while (size % 4) { parts.push(Buffer.alloc(1)); size++; }
j.buffers = [{ byteLength: size }];
let t = Buffer.from(JSON.stringify(j)); t = Buffer.concat([t, Buffer.alloc((4 - (t.length % 4)) % 4, 32)]);
const h = Buffer.alloc(20); h.writeUInt32LE(0x46546c67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(28 + t.length + size, 8); h.writeUInt32LE(t.length, 12); h.writeUInt32LE(0x4e4f534a, 16);
const c = Buffer.alloc(8); c.writeUInt32LE(size, 0); c.writeUInt32LE(0x004e4942, 4);
writeFileSync(to, Buffer.concat([h, t, c, ...parts]));
