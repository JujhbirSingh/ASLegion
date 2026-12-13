// Orbit, visibility and link calculations. No drawing and no state, so every function can be tested on its own.
// Lengths are metres, angles degrees unless a name says otherwise, times are milliseconds since 1970 UTC.
import { gstime, jday, json2satrec, sgp4, type OMMJsonObject, type SatRec } from "satellite.js";

export type Omm = OMMJsonObject;
export interface Site { lat: number; lon: number; alt: number }
export interface Window { from: number; to: number; peak: number; peakEl: number; range: number; openStart: boolean; openEnd: boolean }

const A = 6378137, F = 1 / 298.257223563, E2 = F * (2 - F);
export const EARTH_RADIUS = A;
const MU = 398600.8;                     // km³/s², the WGS 72 value SGP4 elements are made with
const OMEGA = 7.292115146706979e-5;      // rad/s
const C = 299792458, BOLTZMANN_DB = -228.6;
const RAD = Math.PI / 180;

/** Greenwich mean sidereal angle. UTC stands in for UT1, which differs by less than 0.9 s (about 400 m at the equator). */
export const siderealAngle = (ms: number) => {
  const d = new Date(ms);
  return gstime(jday(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds() + (ms - Math.floor(ms / 1000) * 1000) / 1000));
};

export const record = (o: Omm) => json2satrec(o);
const DAY = 86400000, UNIX_JD = 2440587.5;
export const epochMs = (r: SatRec) => (r.jdsatepoch - UNIX_JD) * DAY;

/** Turns a position and velocity from TEME, the frame of SGP4, to Earth-fixed axes. Polar motion (about 10 m) is left out. */
export function temeToFixed(p: { x: number; y: number; z: number }, v: { x: number; y: number; z: number }, theta: number, out: Float64Array | number[], o = 0) {
  const c = Math.cos(theta), s = Math.sin(theta);
  const x = c * p.x + s * p.y, y = -s * p.x + c * p.y;
  out[o] = x; out[o + 1] = y; out[o + 2] = p.z;
  out[o + 3] = c * v.x + s * v.y + OMEGA * y;
  out[o + 4] = -s * v.x + c * v.y - OMEGA * x;
  out[o + 5] = v.z;
}

/** Earth-fixed position (m) and velocity relative to the turning Earth (m/s). False when the elements cannot be propagated to this time. */
export function stateAt(r: SatRec, ms: number, theta: number, out: Float64Array | number[], o = 0): boolean {
  const s = sgp4(r, (ms - epochMs(r)) / 60000);
  if (!s || !s.position || !s.velocity || typeof s.position === "boolean" || !Number.isFinite(s.position.x)) return false;
  temeToFixed(s.position, s.velocity as never, theta, out, o);
  for (let i = 0; i < 6; i++) out[o + i] *= 1000;
  return true;
}

export function ecef(g: Site): [number, number, number] {
  const la = g.lat * RAD, lo = g.lon * RAD, n = A / Math.sqrt(1 - E2 * Math.sin(la) ** 2);
  return [(n + g.alt) * Math.cos(la) * Math.cos(lo), (n + g.alt) * Math.cos(la) * Math.sin(lo), (n * (1 - E2) + g.alt) * Math.sin(la)];
}
export function geodetic(x: number, y: number, z: number): Site {
  const p = Math.hypot(x, y);
  let la = Math.atan2(z, p * (1 - E2)), n = A;
  for (let i = 0; i < 6; i++) { n = A / Math.sqrt(1 - E2 * Math.sin(la) ** 2); la = Math.atan2(z + E2 * n * Math.sin(la), p); }
  const alt = Math.abs(la) < 1 ? p / Math.cos(la) - n : z / Math.sin(la) - n * (1 - E2);
  return { lat: la / RAD, lon: Math.atan2(y, x) / RAD, alt };
}

/** Direction and distance from a place to a point, against the local horizon of the ellipsoid. */
export function look(site: Site, p: ArrayLike<number>, o = 0) {
  const s = ecef(site), la = site.lat * RAD, lo = site.lon * RAD;
  const d = [p[o] - s[0], p[o + 1] - s[1], p[o + 2] - s[2]];
  const e = -Math.sin(lo) * d[0] + Math.cos(lo) * d[1];
  const n = -Math.sin(la) * Math.cos(lo) * d[0] - Math.sin(la) * Math.sin(lo) * d[1] + Math.cos(la) * d[2];
  const u = Math.cos(la) * Math.cos(lo) * d[0] + Math.cos(la) * Math.sin(lo) * d[1] + Math.sin(la) * d[2];
  const range = Math.hypot(e, n, u);
  return { el: Math.asin(u / range) / RAD, az: ((Math.atan2(e, n) / RAD) + 360) % 360, range };
}

/** Sizes of the orbit from its mean elements. Heights are above the equatorial radius. */
export function shape(o: Omm) {
  const n = (Number(o.MEAN_MOTION) * 2 * Math.PI) / 86400, a = Math.cbrt(MU / (n * n)), e = Number(o.ECCENTRICITY);
  return { period_s: 86400 / Number(o.MEAN_MOTION), semiMajor_m: a * 1000, apogee_m: (a * (1 + e)) * 1000 - A, perigee_m: (a * (1 - e)) * 1000 - A };
}

/** Course over the ground and speed, from an Earth-fixed state. */
export function motion(s: ArrayLike<number>) {
  const g = geodetic(s[0], s[1], s[2]), la = g.lat * RAD, lo = g.lon * RAD;
  const e = -Math.sin(lo) * s[3] + Math.cos(lo) * s[4];
  const n = -Math.sin(la) * Math.cos(lo) * s[3] - Math.sin(la) * Math.sin(lo) * s[4] + Math.cos(la) * s[5];
  const vx = s[3] - OMEGA * s[1], vy = s[4] + OMEGA * s[0];
  return { ...g, course: ((Math.atan2(e, n) / RAD) + 360) % 360, groundSpeed: Math.hypot(s[3], s[4], s[5]), orbitalSpeed: Math.hypot(vx, vy, s[5]) };
}

// ---------- windows

/** Intervals in which `value` is at least zero. `value` returns null where it cannot be calculated. */
export function intervals(value: (ms: number) => number | null, from: number, to: number, step: number): [number, number][] {
  const out: [number, number][] = [];
  const root = (a: number, b: number, rising: boolean) => {
    for (let i = 0; i < 24 && b - a > 50; i++) { const m = (a + b) / 2, v = value(m) ?? -1; if ((v >= 0) === rising) b = m; else a = m; }
    return (a + b) / 2;
  };
  let t0 = from, v0 = value(from) ?? -1, start: number | null = v0 >= 0 ? from : null;
  for (let t = from + step; t0 < to; t += step) {
    const t1 = Math.min(t, to), v1 = value(t1) ?? -1;
    if (v0 < 0 && v1 >= 0) start = root(t0, t1, true);
    if (v0 >= 0 && v1 < 0 && start !== null) { out.push([start, root(t0, t1, false)]); start = null; }
    t0 = t1; v0 = v1;
  }
  if (start !== null) out.push([start, to]);
  return out;
}

/** Scan step short enough not to skip a pass of this orbit. */
const stepFor = (r: SatRec) => Math.min(120000, Math.max(15000, ((2 * Math.PI) / r.no) * 60000 / 180));

export function passes(r: SatRec, site: Site, minEl: number, from: number, to: number): Window[] {
  const s = new Float64Array(6);
  const at = (t: number) => (stateAt(r, t, siderealAngle(t), s) ? look(site, s) : null);
  // A low pass can rise and set between two steps, so peaks between steps are searched as well.
  const step = stepFor(r);
  const spans = intervals((t) => { const l = at(t); return l ? l.el - minEl : null; }, from, to, step);
  for (let t = from + step; t < to - step; t += step) {
    const a = at(t - step)?.el ?? -90, b = at(t)?.el ?? -90, c = at(t + step)?.el ?? -90;
    if (b < minEl && b > a && b >= c && b > minEl - 12) {
      const m = peak((x) => at(x)?.el ?? -90, t - step, t + step);
      if ((at(m)?.el ?? -90) >= minEl) spans.push(...intervals((x) => { const l = at(x); return l ? l.el - minEl : null; }, t - step, t + step, (m - t + step) || step));
    }
  }
  return spans.sort((a, b) => a[0] - b[0]).map(([a, b]) => {
    const m = peak((x) => at(x)?.el ?? -90, a, b), l = at(m)!;
    return { from: a, to: b, peak: m, peakEl: l.el, range: l.range, openStart: a === from, openEnd: b === to };
  });
}
function peak(f: (t: number) => number, a: number, b: number) {
  // The highest of a coarse set first, because long windows can hold several peaks.
  const n = Math.min(60, Math.max(4, Math.round((b - a) / 60000)));
  let best = a, top = -Infinity;
  for (let i = 0; i <= n; i++) { const t = a + ((b - a) * i) / n, v = f(t); if (v > top) { top = v; best = t; } }
  let lo = Math.max(a, best - (b - a) / n), hi = Math.min(b, best + (b - a) / n);
  for (let i = 0; i < 30 && hi - lo > 100; i++) { const x = lo + (hi - lo) / 3, y = hi - (hi - lo) / 3; if (f(x) < f(y)) lo = x; else hi = y; }
  return (lo + hi) / 2;
}

/** Lowest height of the straight line between two points above a sphere of the equatorial radius. */
export function grazing(a: ArrayLike<number>, b: ArrayLike<number>, i = 0, j = 0) {
  const d = [b[j] - a[i], b[j + 1] - a[i + 1], b[j + 2] - a[i + 2]], dd = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
  const f = Math.min(1, Math.max(0, -(a[i] * d[0] + a[i + 1] * d[1] + a[i + 2] * d[2]) / (dd || 1)));
  return { height: Math.hypot(a[i] + f * d[0], a[i + 1] + f * d[1], a[i + 2] + f * d[2]) - A, range: Math.sqrt(dd) };
}

export interface PairLimits { maxRange: number; clearance: number; maxSlew: number | null }
/** How fast the direction to the other satellite turns, seen without the Earth's rotation, in degrees per second. */
export function slew(a: ArrayLike<number>, b: ArrayLike<number>) {
  const inertial = (s: ArrayLike<number>) => [s[3] - OMEGA * s[1], s[4] + OMEGA * s[0], s[5]];
  const va = inertial(a), vb = inertial(b), d = [0, 1, 2].map((k) => b[k] - a[k]), v = [0, 1, 2].map((k) => vb[k] - va[k]);
  const w = [d[1] * v[2] - d[2] * v[1], d[2] * v[0] - d[0] * v[2], d[0] * v[1] - d[1] * v[0]];
  return Math.hypot(...w) / (d[0] ** 2 + d[1] ** 2 + d[2] ** 2) / RAD;
}
export function pairAt(a: SatRec, b: SatRec, t: number) {
  const x = new Float64Array(6), y = new Float64Array(6), th = siderealAngle(t);
  if (!stateAt(a, t, th, x) || !stateAt(b, t, th, y)) return null;
  return { ...grazing(x, y), slew: slew(x, y) };
}
export function pairWindows(a: SatRec, b: SatRec, lim: PairLimits, from: number, to: number) {
  const ok = (t: number) => {
    const p = pairAt(a, b, t);
    if (!p) return null;
    return Math.min((p.height - lim.clearance) / 1e5, (lim.maxRange - p.range) / 1e5, lim.maxSlew === null ? Infinity : lim.maxSlew - p.slew);
  };
  return intervals(ok, from, to, Math.min(stepFor(a), stepFor(b))).map(([p, q]) => {
    let least = Infinity, most = 0;
    for (let i = 0; i <= 40; i++) { const g = pairAt(a, b, p + ((q - p) * i) / 40); if (g) { least = Math.min(least, g.range); most = Math.max(most, g.range); } }
    return { from: p, to: q, least, most, openStart: p === from, openEnd: q === to };
  });
}

// ---------- coverage

export interface Grid { step: number; rows: number; cols: number; pos: Float64Array; up: Float64Array }
export function grid(step: number): Grid {
  const rows = Math.round(180 / step), cols = Math.round(360 / step);
  const pos = new Float64Array(rows * cols * 3), up = new Float64Array(rows * cols * 3);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const lat = 90 - (j + 0.5) * step, lon = -180 + (i + 0.5) * step, k = (j * cols + i) * 3;
    pos.set(ecef({ lat, lon, alt: 0 }), k);
    up.set([Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)], k);
  }
  return { step, rows, cols, pos, up };
}

/** Angle at the Earth's centre from a satellite to the edge of the area that sees it above an elevation. */
export function footprintAngle(radius: number, minEl: number) {
  const e = minEl * RAD;
  return Math.acos(Math.min(1, (A * Math.cos(e)) / radius)) - e;
}

/** Number of satellites above `minEl` at the centre of every cell. States hold six numbers per satellite; a NaN position is skipped. */
export function coverage(g: Grid, states: ArrayLike<number>, n: number, minEl: number): Uint16Array {
  const out = new Uint16Array(g.rows * g.cols), sinEl = Math.sin(minEl * RAD);
  for (let k = 0; k < n; k++) {
    const x = states[k * 6], y = states[k * 6 + 1], z = states[k * 6 + 2];
    if (!Number.isFinite(x)) continue;
    const r = Math.hypot(x, y, z);
    if (r <= A) continue;
    // A slightly wide cap picks candidate cells; the exact test on the ellipsoid decides.
    const cap = footprintAngle(r, minEl) / RAD + 1 + g.step;
    const la = Math.asin(z / r) / RAD, lo = Math.atan2(y, x) / RAD;
    const j0 = Math.max(0, Math.floor((90 - la - cap) / g.step)), j1 = Math.min(g.rows - 1, Math.ceil((90 - la + cap) / g.step));
    const c = Math.cos(cap * RAD);
    for (let j = j0; j <= j1; j++) {
      const p = 90 - (j + 0.5) * g.step, cc = Math.cos(la * RAD) * Math.cos(p * RAD);
      const q = cc < 1e-9 ? -1 : (c - Math.sin(la * RAD) * Math.sin(p * RAD)) / cc;
      if (q > 1) continue;
      const half = q <= -1 ? 180 : Math.acos(q) / RAD;
      const i0 = Math.floor((lo - half + 180) / g.step), i1 = Math.min(Math.ceil((lo + half + 180) / g.step), i0 + g.cols - 1);
      for (let i = i0; i <= i1; i++) {
        const cell = j * g.cols + (((i % g.cols) + g.cols) % g.cols), m = cell * 3;
        const dx = x - g.pos[m], dy = y - g.pos[m + 1], dz = z - g.pos[m + 2];
        if ((dx * g.up[m] + dy * g.up[m + 1] + dz * g.up[m + 2]) >= sinEl * Math.hypot(dx, dy, dz)) out[cell]++;
      }
    }
  }
  return out;
}

/** Possible links between satellites in view of each other: shortest first, each satellite with at most `terminals` of them. */
export function network(states: ArrayLike<number>, idx: number[], lim: PairLimits, terminals: number): [number, number, number][] {
  const all: [number, number, number][] = [];
  for (let a = 0; a < idx.length; a++) for (let b = a + 1; b < idx.length; b++) {
    const i = idx[a] * 6, j = idx[b] * 6;
    const dx = states[i] - states[j], dy = states[i + 1] - states[j + 1], dz = states[i + 2] - states[j + 2];
    if (!(dx * dx + dy * dy + dz * dz <= lim.maxRange ** 2)) continue;
    const g = grazing(states, states, i, j);
    if (g.height < lim.clearance) continue;
    if (lim.maxSlew !== null && slew(Array.prototype.slice.call(states, i, i + 6), Array.prototype.slice.call(states, j, j + 6)) > lim.maxSlew) continue;
    all.push([idx[a], idx[b], g.range]);
  }
  all.sort((p, q) => p[2] - q[2]);
  const used = new Map<number, number>();
  return all.filter(([a, b]) => {
    if ((used.get(a) ?? 0) >= terminals || (used.get(b) ?? 0) >= terminals) return false;
    used.set(a, (used.get(a) ?? 0) + 1); used.set(b, (used.get(b) ?? 0) + 1);
    return true;
  });
}

// ---------- link budgets. Every result is null until the inputs it needs are present.

type N = number | null;
const have = (...v: N[]) => v.every((x) => x !== null && Number.isFinite(x));

export const pathLoss = (range: number, hz: number) => 20 * Math.log10((4 * Math.PI * range * hz) / C);
/** Doppler shift seen on the ground for a transmitter moving away at `rate` m/s. */
export const doppler = (hz: number, rate: number) => -hz * (rate / C);

export interface RadioInputs { eirp_dbw: N; gt_dbk: N; losses_db: N; bandwidth_hz: N; rate_bps: N; ebn0_db: N }
export function radioBudget(i: RadioInputs, hz: number | null, range: number) {
  const fspl = have(hz) ? pathLoss(range, hz!) : null;
  const cn0 = fspl !== null && have(i.eirp_dbw, i.gt_dbk, i.losses_db) ? i.eirp_dbw! - fspl - i.losses_db! + i.gt_dbk! - BOLTZMANN_DB : null;
  const snr = cn0 !== null && have(i.bandwidth_hz) && i.bandwidth_hz! > 0 ? cn0 - 10 * Math.log10(i.bandwidth_hz!) : null;
  return {
    fspl, cn0, snr,
    /** Shannon's limit for this bandwidth and signal. No real link reaches it. */
    limit_bps: snr !== null ? i.bandwidth_hz! * Math.log2(1 + 10 ** (snr / 10)) : null,
    margin: cn0 !== null && have(i.rate_bps, i.ebn0_db) && i.rate_bps! > 0 ? cn0 - 10 * Math.log10(i.rate_bps!) - i.ebn0_db! : null,
  };
}

export interface OpticalInputs {
  wavelength_nm: N; power_w: N; divergence_urad: N; tx_aperture_m: N; rx_aperture_m: N; pointing_urad: N; tx_efficiency: N; rx_efficiency: N; sensitivity_dbm: N; air_loss_db: N; coding_gain_db: N;
}
/** Gaussian beam. Divergence is the full angle between the 1/e² points. `through_air` adds the air loss entered for a ground link. */
export function opticalBudget(i: OpticalInputs, range: number, through_air: boolean) {
  const diffraction = have(i.wavelength_nm, i.tx_aperture_m) && i.tx_aperture_m! > 0 ? ((4 / Math.PI) * i.wavelength_nm! * 1e-9) / i.tx_aperture_m! * 1e6 : null;
  const half = have(i.divergence_urad) ? (i.divergence_urad! / 2) * 1e-6 : null;
  const spot = half !== null ? 2 * half * range : null;
  const capture = half !== null && half > 0 && have(i.rx_aperture_m) ? 1 - Math.exp(-2 * (i.rx_aperture_m! / 2) ** 2 / (half * range) ** 2) : null;
  const pointing = half !== null && half > 0 && have(i.pointing_urad) ? Math.exp((-2 * (i.pointing_urad! * 1e-6) ** 2) / half ** 2) : null;
  const complete = capture !== null && pointing !== null && have(i.power_w, i.tx_efficiency, i.rx_efficiency) && i.power_w! > 0 && (!through_air || have(i.air_loss_db));
  const received = complete ? 10 * Math.log10(i.power_w! * 1000 * i.tx_efficiency! * i.rx_efficiency! * capture! * pointing!) - (through_air ? i.air_loss_db! : 0) : null;
  return {
    diffraction_urad: diffraction, spot_m: spot, received_dbm: received, below_diffraction: diffraction !== null && have(i.divergence_urad) && i.divergence_urad! < diffraction * 0.999,
    margin: received !== null && have(i.sensitivity_dbm) ? received - i.sensitivity_dbm! + (i.coding_gain_db ?? 0) : null,
  };
}
