// Run from the frontend folder:  npm test
// Reference positions and passes were calculated with Skyfield, a separate Python library that also applies polar motion and UT1.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as m from "../src/orbit/math.ts";

const ref = JSON.parse(readFileSync(new URL("./skyfield.json", import.meta.url), "utf8")) as {
  sats: { omm: m.Omm; points: { ms: number; r: number[]; v: number[]; el: number; az: number; range: number }[]; passes: [number, number][] }[];
};
const site = { lat: 32.99, lon: -106.97, alt: 1400 };
const gap = (a: ArrayLike<number>, b: number[], k = 0) => Math.hypot(a[k] - b[0], a[k + 1] - b[1], a[k + 2] - b[2]);

test("positions match Skyfield in Earth-fixed axes", () => {
  for (const s of ref.sats) for (const p of s.points) {
    const out = new Float64Array(6);
    assert.ok(m.stateAt(m.record(s.omm), p.ms, m.siderealAngle(p.ms), out));
    assert.ok(gap(out, p.r) < 500, `${s.omm.OBJECT_NAME}: ${gap(out, p.r).toFixed(0)} m`);
    assert.ok(gap(out, p.v, 3) < 1, `${s.omm.OBJECT_NAME}: ${gap(out, p.v, 3).toFixed(2)} m/s`);
    const l = m.look(site, out);
    assert.ok(Math.abs(l.el - p.el) < 0.03 && Math.abs(l.range - p.range) < 600, `${l.el} ${p.el}`);
  }
});

test("passes rise and set when Skyfield says", () => {
  for (const s of ref.sats) {
    const from = Date.UTC(2026, 11, 13, 12), got = m.passes(m.record(s.omm), site, 10, from, from + 864e5);
    const rises = s.passes.filter((p) => p[0] === 0).map((p) => p[1]), sets = s.passes.filter((p) => p[0] === 2).map((p) => p[1]);
    assert.equal(got.length, Math.max(rises.length, sets.length), s.omm.OBJECT_NAME);
    for (const r of rises) assert.ok(got.some((g) => Math.abs(g.from - r) < 1500), `rise ${new Date(r).toISOString()}`);
    for (const r of sets) assert.ok(got.some((g) => Math.abs(g.to - r) < 1500), `set ${new Date(r).toISOString()}`);
  }
});

test("geodetic and Earth-fixed positions are inverse", () => {
  for (const g of [{ lat: 0, lon: 0, alt: 0 }, { lat: 51.5, lon: -120, alt: 550000 }, { lat: -89.9, lon: 10, alt: 3000 }]) {
    const b = m.geodetic(...m.ecef(g));
    assert.ok(Math.abs(b.lat - g.lat) < 1e-9 && Math.abs(b.lon - g.lon) < 1e-9 && Math.abs(b.alt - g.alt) < 1e-3);
  }
});

const states = (ms: number) => { const s = new Float64Array(ref.sats.length * 6); ref.sats.forEach((x, i) => m.stateAt(m.record(x.omm), ms, m.siderealAngle(ms), s, i * 6)); return s; };

test("coverage equals a direct check of every cell and reacts to time and threshold", () => {
  const g = m.grid(5), t = ref.sats[0].points[0].ms, s = states(t);
  for (const el of [0, 25, 60]) {
    const fast = m.coverage(g, s, ref.sats.length, el);
    for (let j = 0; j < g.rows; j++) for (let i = 0; i < g.cols; i++) {
      const c = { lat: 90 - (j + 0.5) * 5, lon: -180 + (i + 0.5) * 5, alt: 0 };
      let n = 0;
      for (let k = 0; k < ref.sats.length; k++) if (m.look(c, s, k * 6).el >= el) n++;
      assert.equal(fast[j * g.cols + i], n);
    }
  }
  const sum = (a: Uint16Array) => a.reduce((x, y) => x + y, 0);
  assert.ok(sum(m.coverage(g, s, 3, 0)) > sum(m.coverage(g, s, 3, 25)));
  assert.notDeepEqual(m.coverage(g, s, 3, 10), m.coverage(g, states(t + 600000), 3, 10));
});

test("two satellites lose sight of each other behind the Earth", () => {
  const r = 7000e3;
  assert.ok(m.grazing([r, 0, 0], [-r, 0, 0]).height < 0);
  const near = m.grazing([r, 0, 0], [r * Math.cos(0.2), r * Math.sin(0.2), 0]);
  assert.ok(Math.abs(near.height - (r * Math.cos(0.1) - m.EARTH_RADIUS)) < 1);
});

test("link budgets follow the textbook and stay empty without inputs", () => {
  // Free-space loss at 1 km and 1 GHz is 92.45 dB.
  assert.ok(Math.abs(m.pathLoss(1000, 1e9) - 92.45) < 0.01);
  const none = { eirp_dbw: null, gt_dbk: null, losses_db: null, bandwidth_hz: null, rate_bps: null, ebn0_db: null };
  const r0 = m.radioBudget({ ...none, bandwidth_hz: 1e6 }, 2e9, 1e6);
  assert.deepEqual([r0.cn0, r0.snr, r0.limit_bps, r0.margin], [null, null, null, null]);
  const r1 = m.radioBudget({ eirp_dbw: 10, gt_dbk: 5, losses_db: 2, bandwidth_hz: 1e6, rate_bps: 1e6, ebn0_db: 4 }, 2e9, 1e6);
  const cn0 = 10 - (20 * Math.log10(1e6) + 20 * Math.log10(2e9) - 147.55) - 2 + 5 + 228.6;
  assert.ok(Math.abs(r1.cn0! - cn0) < 0.02 && Math.abs(r1.margin! - (cn0 - 60 - 4)) < 0.02);

  const o = { wavelength_nm: 1550, power_w: 1, divergence_urad: 20, tx_aperture_m: 0.1, rx_aperture_m: 0.1, pointing_urad: 0, tx_efficiency: 1, rx_efficiency: 1, sensitivity_dbm: -40, air_loss_db: 6, coding_gain_db: null };
  const a = m.opticalBudget(o, 1e6, false), b = m.opticalBudget(o, 1e6, true);
  // The beam is 20 m wide at 1,000 km, so a 0.1 m mirror on the axis collects 2·(0.05/10)² of it: −43.0 dB of 30 dBm.
  assert.ok(Math.abs(a.spot_m! - 20) < 1e-9 && Math.abs(a.received_dbm! - (30 + 10 * Math.log10(2 * 0.005 ** 2))) < 0.01);
  assert.ok(Math.abs(a.received_dbm! - b.received_dbm! - 6) < 1e-9);
  assert.equal(m.opticalBudget({ ...o, power_w: null }, 1e6, false).margin, null);
  assert.equal(m.opticalBudget({ ...o, air_loss_db: null }, 1e6, true).received_dbm, null);
  assert.notEqual(m.opticalBudget({ ...o, air_loss_db: null }, 1e6, false).received_dbm, null);
});
