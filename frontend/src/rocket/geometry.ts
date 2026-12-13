// Turns an imported 3D file into pieces with sizes, and stores the piece of a part as a small GLB with its base at zero and its nose along +y.
import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export interface Piece { name: string; geometry: THREE.BufferGeometry }
export type Axis = "+x" | "-x" | "+y" | "-y" | "+z" | "-z";
export const UNITS = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048 } as const;
export type UnitName = keyof typeof UNITS;
const LIMIT = 80e6;

export async function readModel(file: File): Promise<{ pieces: Piece[]; unit: UnitName; axis: Axis; unitNote: string }> {
  if (file.size > LIMIT) throw new Error("The file is larger than 80 MB.");
  const ext = file.name.toLowerCase().split(".").pop() ?? "", data = await file.arrayBuffer();
  let pieces: Piece[], unitNote: string;
  if (ext === "glb" || ext === "gltf") {
    const m = await new GLTFLoader().parseAsync(data, "").catch((e: Error) => { throw new Error(ext === "gltf" ? "The glTF file could not be read. Files that point to separate buffers or images need to be saved as one GLB." : `The GLB file could not be read (${e.message}).`); });
    pieces = [];
    m.scene.updateMatrixWorld(true);
    m.scene.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const g = bare(o.geometry as THREE.BufferGeometry);
      g.applyMatrix4(o.matrixWorld);
      pieces.push({ name: o.name || o.parent?.name || `Piece ${pieces.length + 1}`, geometry: g });
    });
    unitNote = "glTF files are meant to be in metres. Check the size.";
  } else if (["stp", "step", "igs", "iges", "brep", "brp"].includes(ext)) {
    const kind = ext.startsWith("st") ? "step" : ext.startsWith("ig") ? "iges" : "brep";
    const r = await new Promise<{ meshes?: { name: string; position: Float32Array; normal: Float32Array | null; index: Uint32Array }[]; error?: string }>((ok, no) => {
      const w = new Worker(new URL("./cad.worker.ts", import.meta.url), { type: "module" });
      w.onmessage = (e) => { ok(e.data); w.terminate(); };
      w.onerror = () => { no(new Error("The CAD reader stopped before it finished. The file may be too complex for the browser.")); w.terminate(); };
      w.postMessage({ kind, data }, [data]);
    });
    if (r.error || !r.meshes) throw new Error(r.error);
    pieces = r.meshes.map((m, i) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(m.position, 3));
      g.setIndex(new THREE.BufferAttribute(m.index, 1));
      return { name: m.name || `Solid ${i + 1}`, geometry: bare(g) };
    });
    unitNote = kind === "brep" ? "BREP files do not store a unit. Choose the one it was drawn in." : "The unit written in the file was converted to metres. Check the size.";
  } else throw new Error("Choose a GLB, glTF, STEP, IGES or BREP file.");
  if (!pieces.length) throw new Error("The file holds no 3D shape.");
  const s = bounds(pieces).getSize(new THREE.Vector3()), axis: Axis = s.x >= s.y && s.x >= s.z ? "+x" : s.y >= s.z ? "+y" : "+z";
  return { pieces, unit: ext.startsWith("br") ? "mm" : "m", axis, unitNote };
}

/** Positions and normals only, so pieces from any source can be joined. */
function bare(g: THREE.BufferGeometry) {
  const src = g.index ? g.toNonIndexed() : g, out = new THREE.BufferGeometry(), p = src.getAttribute("position"), a = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) { a[i * 3] = p.getX(i); a[i * 3 + 1] = p.getY(i); a[i * 3 + 2] = p.getZ(i); }
  out.setAttribute("position", new THREE.BufferAttribute(a, 3));
  return out;
}
export function bounds(pieces: Piece[]) {
  const b = new THREE.Box3();
  for (const p of pieces) { p.geometry.computeBoundingBox(); b.union(p.geometry.boundingBox!); }
  return b;
}
const TURN: Record<Axis, THREE.Matrix4> = {
  "+y": new THREE.Matrix4(), "-y": new THREE.Matrix4().makeRotationX(Math.PI), "+x": new THREE.Matrix4().makeRotationZ(Math.PI / 2), "-x": new THREE.Matrix4().makeRotationZ(-Math.PI / 2),
  "+z": new THREE.Matrix4().makeRotationX(-Math.PI / 2), "-z": new THREE.Matrix4().makeRotationX(Math.PI / 2),
};
/** Pieces of one part turned so the nose is along +y, in metres, with the base at zero. */
export function fitPart(pieces: Piece[], axis: Axis, scale: number) {
  const g = mergeGeometries(pieces.map((p) => p.geometry.clone()))!;
  g.applyMatrix4(TURN[axis]).scale(scale, scale, scale);
  g.computeBoundingBox();
  const b = g.boundingBox!, s = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3());
  g.translate(-c.x, -b.min.y, -c.z);
  g.computeVertexNormals();
  return { geometry: g, length: s.y, width: Math.max(s.x, s.z) };
}
export async function toGlb(g: THREE.BufferGeometry): Promise<ArrayBuffer> {
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: "#e8eef0", roughness: 0.7, metalness: 0, side: THREE.DoubleSide }));
  return (await new GLTFExporter().parseAsync(m, { binary: true })) as ArrayBuffer;
}
