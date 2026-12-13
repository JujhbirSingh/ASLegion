// Propagates every loaded satellite away from the drawing thread.
import type { SatRec } from "satellite.js";
import * as m from "./math";

let recs: (SatRec | null)[] = [], ids: number[] = [], at = new Map<number, number>();
const grids = new Map<number, m.Grid>();
const rec = (id: number) => { const i = at.get(id); return i === undefined ? null : recs[i]; };

function states(ms: number, only?: number[]) {
  const n = only ? only.length : recs.length, out = new Float64Array(n * 6).fill(NaN), th = m.siderealAngle(ms);
  for (let k = 0; k < n; k++) { const r = recs[only ? only[k] : k]; if (r && !m.stateAt(r, ms, th, out, k * 6)) out.fill(NaN, k * 6, k * 6 + 6); }
  return out;
}
const pick = (list: number[] | null) => (list ? list.map((id) => at.get(id)).filter((i): i is number => i !== undefined) : recs.map((_, i) => i));

const jobs = {
  set({ omms }: { omms: m.Omm[] }) {
    recs = omms.map((o) => { try { const r = m.record(o); return r.error ? null : r; } catch { return null; } });
    ids = omms.map((o) => Number(o.NORAD_CAT_ID));
    at = new Map(ids.map((id, i) => [id, i]));
    return { bad: recs.filter((r) => !r).length };
  },
  span({ from, to }: { from: number; to: number }) { return { from, to, a: states(from), b: states(to) }; },
  path({ id, from, to, step }: { id: number; from: number; to: number; step: number }) {
    const r = rec(id), n = Math.floor((to - from) / step) + 1, t: number[] = [], p: number[] = [], s = new Float64Array(6);
    if (r) for (let i = 0; i < n; i++) { const ms = from + i * step; if (m.stateAt(r, ms, m.siderealAngle(ms), s)) { t.push(ms); p.push(s[0], s[1], s[2]); } }
    return { t, p };
  },
  passes({ id, site, minEl, from, to }: { id: number; site: m.Site; minEl: number; from: number; to: number }) { const r = rec(id); return r ? m.passes(r, site, minEl, from, to) : []; },
  coverage({ ms, minEl, step, only }: { ms: number; minEl: number; step: number; only: number[] | null }) {
    let g = grids.get(step);
    if (!g) grids.set(step, (g = m.grid(step)));
    const idx = pick(only), s = states(ms, idx);
    const counts = m.coverage(g, s, idx.length, minEl);
    let max = 0, covered = 0, area = 0;
    for (let j = 0; j < g.rows; j++) { const w = Math.cos(((90 - (j + 0.5) * step) * Math.PI) / 180); for (let i = 0; i < g.cols; i++) { const c = counts[j * g.cols + i]; max = Math.max(max, c); area += w; if (c) covered += w; } }
    return { ms, step, rows: g.rows, cols: g.cols, counts, max, share: covered / area, satellites: idx.length };
  },
  /** Which of up to eight groups each cell sees, one bit for each group. */
  cover({ ms, minEl, step, groups }: { ms: number; minEl: number; step: number; groups: number[][] }) {
    let g = grids.get(step);
    if (!g) grids.set(step, (g = m.grid(step)));
    const { rows, cols } = g, mask = new Uint8Array(rows * cols), shares: number[] = [];
    let area = 0;
    for (let j = 0; j < rows; j++) area += cols * Math.cos(((90 - (j + 0.5) * step) * Math.PI) / 180);
    groups.forEach((list, b) => {
      const idx = pick(list), counts = m.coverage(g!, states(ms, idx), idx.length, minEl);
      let seen = 0;
      for (let c = 0; c < counts.length; c++) if (counts[c]) { mask[c] |= 1 << b; seen += Math.cos(((90 - (Math.floor(c / cols) + 0.5) * step) * Math.PI) / 180); }
      shares.push(seen / area);
    });
    return { rows, cols, mask, shares };
  },
  /** Who is in view of a place now, and every rise and set in the next minutes. */
  sky({ site, minEl, ms, minutes, only }: { site: m.Site; minEl: number; ms: number; minutes: number; only: number[] | null }) {
    const now: { id: number; el: number; az: number; range: number; until: number | null }[] = [], changes: { t: number; id: number; rises: boolean; visible: number }[] = [];
    const to = ms + minutes * 60000, s = new Float64Array(6), step = 30000;
    const times: number[] = [], thetas: number[] = [];
    for (let t = ms; t <= to; t += step) { times.push(t); thetas.push(m.siderealAngle(t)); }
    for (const i of pick(only)) {
      const r = recs[i];
      if (!r) continue;
      const el = (t: number, th = m.siderealAngle(t)) => (m.stateAt(r, t, th, s) ? m.look(site, s) : null);
      let was: boolean | null = null, last = ms;
      for (let k = 0; k < times.length; k++) {
        const l = el(times[k], thetas[k]), up = !!l && l.el >= minEl;
        if (k === 0 && up) now.push({ id: ids[i], el: l!.el, az: l!.az, range: l!.range, until: null });
        if (was !== null && up !== was) {
          let a = last, b = times[k];
          for (let q = 0; q < 10; q++) { const c = (a + b) / 2; if (((el(c)?.el ?? -90) >= minEl) === up) b = c; else a = c; }
          changes.push({ t: (a + b) / 2, id: ids[i], rises: up, visible: 0 });
          if (!up) { const n = now.find((x) => x.id === ids[i]); if (n && n.until === null) n.until = (a + b) / 2; }
        }
        was = up; last = times[k];
      }
    }
    changes.sort((a, b) => a.t - b.t);
    let n = now.length;
    for (const c of changes) c.visible = n += c.rises ? 1 : -1;
    return { ms, to, now: now.sort((a, b) => b.el - a.el), changes };
  },
  pair({ a, b, lim, from, to }: { a: number; b: number; lim: m.PairLimits; from: number; to: number }) {
    const x = rec(a), y = rec(b);
    return x && y ? { windows: m.pairWindows(x, y, lim, from, to), now: m.pairAt(x, y, from) } : { windows: [], now: null };
  },
  /** Possible links among the satellites within a distance of one of them. */
  network({ centre, reach, lim, terminals, ms, only }: { centre: number; reach: number; lim: m.PairLimits; terminals: number; ms: number; only: number[] | null }) {
    const c = at.get(centre);
    if (c === undefined) return { ms, nodes: [], edges: [], cut: false };
    const all = states(ms), near: [number, number][] = [];
    for (const i of pick(only)) { const d = Math.hypot(all[i * 6] - all[c * 6], all[i * 6 + 1] - all[c * 6 + 1], all[i * 6 + 2] - all[c * 6 + 2]); if (d <= reach) near.push([i, d]); }
    if (!near.some(([i]) => i === c) && Number.isFinite(all[c * 6])) near.push([c, 0]);
    near.sort((p, q) => p[1] - q[1]);
    const cut = near.length > 400, use = near.slice(0, 400).map(([i]) => i);
    return { ms, cut, nodes: use.map((i) => ({ id: ids[i], p: Array.from(all.subarray(i * 6, i * 6 + 3)) })), edges: m.network(all, use, lim, terminals).map(([p, q, r]) => ({ a: ids[p], b: ids[q], range: r })) };
  },
};
export type Jobs = typeof jobs;

self.onmessage = (e: MessageEvent<{ n: number; job: keyof Jobs; arg: never }>) => {
  const { n, job, arg } = e.data;
  try {
    const value = jobs[job](arg) as unknown as Record<string, unknown>;
    const move = Object.values(value ?? {}).filter((v): v is Float64Array => ArrayBuffer.isView(v)).map((v) => v.buffer);
    (self as unknown as Worker).postMessage({ n, value }, move as Transferable[]);
  } catch (x) { (self as unknown as Worker).postMessage({ n, error: String(x) }); }
};
