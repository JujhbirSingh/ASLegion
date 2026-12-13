// Builds a drawable model from the same outline the solver uses: a body of revolution with optional fins.
// glTF axes: +y towards the nose. Cesium turns that into +z, the same as the prepared models.
import type { Fins, Unit } from "../types";

const SEG = 36;

export function buildModel(u: Unit, colour: string): object {
  const outline = (u.outline ?? []).map(([x, r]) => [x - u.x0, r] as const);
  const len = u.length_m ?? outline[outline.length - 1]?.[0] ?? 1;
  const band = Math.min(len * 0.09, (u.diameter_m ?? 1) * 0.7);
  const body: number[][] = [], stripe: number[][] = [];
  const pts = [...outline];
  // Split the outline at the top of the coloured band
  for (let i = 1; i < pts.length; i++) {
    const [x0, r0] = pts[i - 1], [x1, r1] = pts[i];
    if (x0 < band && x1 > band) { pts.splice(i, 0, [band, r0 + ((r1 - r0) * (band - x0)) / (x1 - x0)]); break; }
  }
  for (let i = 1; i < pts.length; i++) ringWall(pts[i][0] <= band + 1e-6 ? stripe : body, pts[i - 1], pts[i]);
  disc(stripe, pts[0], -1);
  disc(body, pts[pts.length - 1], 1);
  if (u.fins && u.diameter_m) finPlates(stripe, u.fins, u.diameter_m / 2);
  return gltf([{ verts: body, colour: "#eef2f3" }, { verts: stripe, colour }].filter((g) => g.verts.length));
}

type P = readonly [number, number];
const at = ([x, r]: P, a: number) => [r * Math.cos(a), x, r * Math.sin(a)];

function ringWall(out: number[][], a: P, b: P) {
  const dx = b[0] - a[0], dr = b[1] - a[1], m = Math.hypot(dx, dr) || 1;
  const n = (t: number) => [(dx / m) * Math.cos(t), -dr / m, (dx / m) * Math.sin(t)];
  for (let i = 0; i < SEG; i++) {
    const t0 = (i / SEG) * 2 * Math.PI, t1 = ((i + 1) / SEG) * 2 * Math.PI;
    const q = [[at(a, t0), n(t0)], [at(b, t0), n(t0)], [at(b, t1), n(t1)], [at(a, t1), n(t1)]];
    for (const k of [0, 1, 2, 0, 2, 3]) out.push([...q[k][0], ...q[k][1]]);
  }
}
function disc(out: number[][], p: P, dir: number) {
  for (let i = 0; i < SEG; i++) {
    const t0 = (i / SEG) * 2 * Math.PI, t1 = ((i + 1) / SEG) * 2 * Math.PI;
    for (const v of [[0, p[0], 0], at(p, dir > 0 ? t1 : t0), at(p, dir > 0 ? t0 : t1)]) out.push([...v, 0, dir, 0]);
  }
}
function finPlates(out: number[][], f: Fins, r: number) {
  const le = f.position_m + f.root_chord_m, th = Math.max(0.01, f.root_chord_m * 0.02);
  const shape = [[r, f.position_m], [r, le], [r + f.span_m, le - f.sweep_m], [r + f.span_m, le - f.sweep_m - f.tip_chord_m]];
  for (let i = 0; i < f.count; i++) {
    const a = (i / f.count) * 2 * Math.PI, c = Math.cos(a), s = Math.sin(a);
    for (const side of [1, -1]) {
      const v = shape.map(([y, x]) => [y * c - side * th * s, x, y * s + side * th * c]);
      const order = side > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
      for (const k of order) out.push([...v[k], -side * s, 0, side * c]);
    }
  }
}

function linear(hex: string) {
  return [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
}

function gltf(groups: { verts: number[][]; colour: string }[]) {
  const total = groups.reduce((n, g) => n + g.verts.length, 0);
  const data = new Float32Array(total * 6);
  let o = 0;
  const bufferViews: object[] = [], accessors: object[] = [], primitives: object[] = [], materials: object[] = [];
  groups.forEach((g, i) => {
    const start = o * 4, n = g.verts.length;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const v of g.verts) { data.set(v, o); o += 6; for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], Math.fround(v[k])); hi[k] = Math.max(hi[k], Math.fround(v[k])); } }
    bufferViews.push({ buffer: 0, byteOffset: start, byteLength: n * 24, byteStride: 24, target: 34962 });
    accessors.push({ bufferView: i, byteOffset: 0, componentType: 5126, count: n, type: "VEC3", min: lo, max: hi }, { bufferView: i, byteOffset: 12, componentType: 5126, count: n, type: "VEC3" });
    materials.push({ pbrMetallicRoughness: { baseColorFactor: [...linear(g.colour), 1], metallicFactor: 0, roughnessFactor: 0.75 }, doubleSided: true });
    primitives.push({ attributes: { POSITION: i * 2, NORMAL: i * 2 + 1 }, material: i, mode: 4 });
  });
  const bytes = new Uint8Array(data.buffer);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives }], materials, accessors, bufferViews,
    buffers: [{ byteLength: bytes.length, uri: `data:application/octet-stream;base64,${btoa(bin)}` }],
  };
}

/** Prepared models for the demo parts: file, size they were built for, and distance from the part's base to the model's origin. */
const PREPARED: Record<string, { url: string; length: number; diameter: number; mid: number }> = {
  "sls:1": { url: "/models/side_booster.glb", length: 52.7, diameter: 3.7, mid: 26.42 },
  "sls:2": { url: "/models/stage_2.glb", length: 44.6, diameter: 8.4, mid: 22.3 },
  "sls:3": { url: "/models/stage_3.glb", length: 18.5, diameter: 8.4, mid: 9.15 },
  "sls:4": { url: "/models/stage_4.glb", length: 11.7, diameter: 8.4, mid: 5.66 },
  "sls:5": { url: "/models/stage_5.glb", length: 6.3, diameter: 5.1, mid: 2.81 },
  "sls:6": { url: "/models/stage_6.glb", length: 14.1, diameter: 5, mid: 6.72 },
};
/** A prepared model is only used while the part keeps the size it was made for. */
export const preparedModel = (u: Unit) => {
  const p = u.appearance ? PREPARED[u.appearance] : undefined;
  return p && u.length_m && u.diameter_m && Math.abs(u.length_m / p.length - 1) < 0.02 && Math.abs(u.diameter_m / p.diameter - 1) < 0.02 && !u.fins ? p : null;
};
