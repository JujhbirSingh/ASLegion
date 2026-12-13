// Reads solver output at any time by interpolating between its samples.
import type { SimResult, Track, Vec3 } from "./types";

/** Index i and fraction f so that the value at t is between samples i and i+1. At a repeated time the later sample wins. */
export function locate(ts: ArrayLike<number>, t: number): [number, number] {
  const n = ts.length;
  if (n < 2 || t < ts[0]) return [0, 0];
  if (t >= ts[n - 1]) return [n - 2, 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (ts[m] <= t) lo = m; else hi = m;
  }
  return [lo, (t - ts[lo]) / (ts[hi] - ts[lo])];
}

const lerp3 = (a: number[], i: number, f: number): Vec3 =>
  [0, 1, 2].map((k) => a[i * 3 + k] + (a[(i + 1) * 3 + k] - a[i * 3 + k]) * f) as Vec3;

export interface Pose { pos: Vec3; quat: [number, number, number, number]; cg: Vec3 }

export function poseAt(tr: Track, t: number): Pose {
  if (tr.t.length < 2) return { pos: tr.pos.slice(0, 3) as Vec3, quat: [0, 0, 0, 1], cg: tr.cg[0] };
  const [i, f] = locate(tr.t, t);
  const pos = lerp3(tr.pos, i, f);
  const cg = [0, 1, 2].map((k) => tr.cg[i][k] + (tr.cg[i + 1][k] - tr.cg[i][k]) * f) as Vec3;
  if (!tr.quat) return { pos, cg, quat: alongPath(tr, i, pos) };
  const q = [0, 1, 2, 3].map((k) => tr.quat![i * 4 + k] + (tr.quat![(i + 1) * 4 + k] - tr.quat![i * 4 + k]) * f);
  const m = Math.hypot(...q) || 1;
  return { pos, cg, quat: [q[0] / m, q[1] / m, q[2] / m, q[3] / m] };
}

/** Point masses have no attitude. They are drawn pointing along their path, and labelled so. */
function alongPath(tr: Track, i: number, pos: Vec3): [number, number, number, number] {
  let d = [0, 1, 2].map((k) => tr.pos[(i + 1) * 3 + k] - tr.pos[i * 3 + k]);
  let n = Math.hypot(...d);
  if (n < 0.5) { d = pos; n = Math.hypot(...d); }
  const [x, y, z] = d.map((v) => v / n);
  // Shortest rotation taking (1, 0, 0) to the direction
  const q = [0, -z, y, 1 + x];
  const m = Math.hypot(...q);
  return m < 1e-6 ? [0, 0, 1, 0] : [q[0] / m, q[1] / m, q[2] / m, q[3] / m];
}

/** Thrust and mass flow stop at once, so the value is held across a step down to zero. */
export function valueAt(tr: Track, key: string, t: number): number | null {
  const a = tr.ch[key];
  if (!a) return null;
  if (a.length < 2) return a[0] ?? null;
  const [i, f] = locate(tr.t, t);
  const p = a[i], q = a[i + 1];
  if (p === null || q === null) return f > 0.5 ? q : p;
  return key === "thrust" && q === 0 && f < 1 ? p : p + (q - p) * f;
}

export const latLonAt = (tr: Track, t: number) => {
  if (tr.t.length < 2) return { lat: tr.lat[0], lon: tr.lon[0] };
  const [i, f] = locate(tr.t, t);
  return { lat: tr.lat[i] + (tr.lat[i + 1] - tr.lat[i]) * f, lon: tr.lon[i] + (tr.lon[i + 1] - tr.lon[i]) * f };
};

export const trackById = (r: SimResult, id: string) => r.tracks.find((t) => t.id === id);

/** The track whose state describes an object at t: its own, or the one that still carries it. */
export function carrier(r: SimResult, id: string, t: number): Track {
  let tr = trackById(r, id) ?? r.tracks[0];
  while (t < tr.start_s && tr.parent) tr = trackById(r, tr.parent) ?? r.tracks.find((x) => x.spans.some((s) => s.units.includes(tr.parent!))) ?? r.tracks[0];
  return tr;
}

/** Objects flying at t. */
export const flyingAt = (r: SimResult, t: number) => r.tracks.filter((x) => t >= x.start_s && t < x.end_s);

export function statusAt(r: SimResult, id: string, t: number): string {
  const own = trackById(r, id) ?? r.tracks[0];
  const tr = carrier(r, id, t);
  if (t >= tr.end_s && tr.end === "impact") return "On the surface";
  if (t >= tr.end_s && tr.end === "breakup") return "Broken up";
  const up = (valueAt(tr, "climb", t) ?? 0) > 0;
  const what = (valueAt(tr, "thrust", t) ?? 0) > 0 ? "Under thrust" : t <= r.tracks[0].start_s ? "On the pad" : up ? "Coasting upward" : "Falling";
  return tr !== own ? `Still attached. ${what}` : what;
}

/** Colour index of an object: the position of its part in the rocket. The joined vehicle has none. */
export function partIndex(r: SimResult, tr: Track): number | null {
  if (tr.kind === "vehicle") return null;
  const part = tr.fragment?.part ?? tr.group.split(".f")[0];
  const order = [...new Set(r.parts.map((p) => p.part))];
  return order.indexOf(part);
}
