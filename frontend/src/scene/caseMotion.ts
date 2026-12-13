// Where a replayed vehicle is: on a stored orbit where the case has one, otherwise between its path points.
import { Cartesian3, Cartographic, Ellipsoid } from "cesium";
import { siderealAngle } from "../orbit/math";
import type { HistoryCase, OrbitSegment } from "../types";
import { pathAt } from "./geo";

const RAD = Math.PI / 180, GM = 3.986004418e14, OMEGA = 7.292115e-5;

export function segmentAt(c: HistoryCase, t: number): OrbitSegment | null {
  const s = c.orbit?.segments;
  if (!s || t < s[0].t_s || t > s[s.length - 1].until) return null;
  for (let i = s.length - 1; i >= 0; i--) if (s[i].t_s <= t) return s[i];
  return null;
}

/** Earth-fixed position and speed over the turning Earth, in metres and m/s. */
export function onOrbit(s: OrbitSegment, epochMs: number, t: number) {
  const d = t - s.t_s, m = (s.mean_deg + s.mean_rate * d) * RAD, w = (s.perigee_deg + s.perigee_rate * d) * RAD;
  // Turning the node back by the Earth's own turn gives the position over the ground directly.
  const node = (s.node_deg + s.node_rate * d) * RAD - siderealAngle(epochMs + t * 1000), i = s.i_deg * RAD;
  let x = m;
  for (let k = 0; k < 8; k++) x -= (x - s.e * Math.sin(x) - m) / (1 - s.e * Math.cos(x));
  const b = Math.sqrt(1 - s.e * s.e), u = s.a_m * (Math.cos(x) - s.e), v = s.a_m * b * Math.sin(x), k = Math.sqrt(GM / s.a_m) / (1 - s.e * Math.cos(x));
  const du = -k * Math.sin(x), dv = k * b * Math.cos(x);
  const cn = Math.cos(node), sn = Math.sin(node), cw = Math.cos(w), sw = Math.sin(w), ci = Math.cos(i), si = Math.sin(i);
  const P = [cn * cw - sn * sw * ci, sn * cw + cn * sw * ci, sw * si], Q = [-cn * sw - sn * cw * ci, -sn * sw + cn * cw * ci, cw * si];
  const at = new Cartesian3(P[0] * u + Q[0] * v, P[1] * u + Q[1] * v, P[2] * u + Q[2] * v);
  const vx = P[0] * du + Q[0] * dv, vy = P[1] * du + Q[1] * dv, vz = P[2] * du + Q[2] * dv;
  return { at, inertial: Math.hypot(vx, vy, vz), ground: Math.hypot(vx + OMEGA * at.y, vy - OMEGA * at.x, vz) };
}

const epochs = new WeakMap<HistoryCase, number>();
const epoch = (c: HistoryCase) => { let e = epochs.get(c); if (e === undefined) epochs.set(c, (e = Date.parse(c.epoch_utc))); return e; };

export function caseAt(c: HistoryCase, t: number): Cartesian3 {
  const s = segmentAt(c, t);
  if (s) return onOrbit(s, epoch(c), t).at;
  const g = pathAt(c.paths[0].points, t);
  return Cartesian3.fromRadians(g.longitude, g.latitude, g.height);
}
export function caseGeo(c: HistoryCase, t: number): Cartographic { return Ellipsoid.WGS84.cartesianToCartographic(caseAt(c, t)); }
export function caseSpeed(c: HistoryCase, t: number) { const s = segmentAt(c, t); return s ? onOrbit(s, epoch(c), t).inertial : null; }

/** Positions between two times, closer together where the path is short. */
export function caseTrail(c: HistoryCase, from: number, to: number): Cartesian3[] {
  const out: Cartesian3[] = [], first = c.paths[0].points[0].t_s, last = c.paths[0].points[c.paths[0].points.length - 1].t_s;
  let t = Math.max(from, first);
  const end = Math.min(to, last);
  if (end <= t) return out;
  while (t < end) {
    out.push(caseAt(c, t));
    // Steps sit on round times, so the line keeps its shape while the vehicle moves.
    const step = segmentAt(c, t) ? 60 : 10;
    t = (Math.floor(t / step + 1e-6) + 1) * step;
  }
  out.push(caseAt(c, end));
  return out;
}
