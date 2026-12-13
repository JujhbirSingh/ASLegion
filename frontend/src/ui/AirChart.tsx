import { useState } from "react";
import { compass, number, quantity } from "../format";
import type { SimResult } from "../types";

const VIEWS = { wind: "Wind", density: "Density", temperature: "Temperature" } as const;
type View = keyof typeof VIEWS;
const TOPS = [30, 120] as const;

/** Air against height at the launch site, with the layers of the atmosphere behind it. */
export function AirChart({ result }: { result: SimResult }) {
  const w = result.weather, c = w.columns[0];
  const [view, setView] = useState<View>("wind");
  const [top, setTop] = useState<number>(30);
  const [at, setAt] = useState<number | null>(null);
  const W = 360, H = 250, L = 34, R = 8, T = 8, B = 34;
  const idx = c.altitude_m.map((_, i) => i).filter((i) => c.altitude_m[i] >= 0 && c.altitude_m[i] <= top * 1000);
  const series: { name: string; colour: string; dash?: string; v: (i: number) => number }[] = view === "wind"
    ? [{ name: "Towards east", colour: "#b89a00", v: (i) => c.wind_east[i] }, { name: "Towards north", colour: "#4f93e6", v: (i) => c.wind_north[i] }]
    : view === "density"
      ? [{ name: "Used here", colour: "#b89a00", v: (i) => Math.log10(c.density[i]) }, { name: "Standard atmosphere", colour: "#a7adb0", dash: "4 3", v: (i) => Math.log10(w.standard_density[i]) }]
      : [{ name: "Temperature", colour: "#b89a00", v: (i) => c.temperature_k[i] }];
  const all = series.flatMap((s) => idx.map(s.v)).filter(Number.isFinite);
  let lo = Math.min(...all), hi = Math.max(...all);
  if (view === "wind") { lo = Math.min(lo, -5); hi = Math.max(hi, 5); }
  if (view === "density") { lo = Math.floor(lo); hi = Math.ceil(hi); }
  const x = (v: number) => L + ((v - lo) / (hi - lo || 1)) * (W - L - R);
  const y = (m: number) => H - B - (m / (top * 1000)) * (H - T - B);
  const step = view === "density" ? Math.max(1, Math.ceil((hi - lo) / 5)) : nice((hi - lo) / 4);
  const ticks = Array.from({ length: 20 }, (_, i) => Math.ceil(lo / step) * step + i * step).filter((v) => v <= hi + 1e-9);
  const i = at !== null ? idx.reduce((a, b) => (Math.abs(c.altitude_m[b] - at) < Math.abs(c.altitude_m[a] - at) ? b : a), idx[0]) : null;
  const layers = w.layers.filter((l) => l.from_m < top * 1000);
  return (
    <figure className="air">
      <div className="row between">
        <div className="segmented small" role="group" aria-label="Quantity">{(Object.keys(VIEWS) as View[]).map((v) => <button key={v} type="button" aria-pressed={v === view} onClick={() => setView(v)}>{VIEWS[v]}</button>)}</div>
        <div className="segmented small" role="group" aria-label="Height shown">{TOPS.map((v) => <button key={v} type="button" aria-pressed={v === top} onClick={() => setTop(v)}>{v} km</button>)}</div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${VIEWS[view]} against height at the launch site`}
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); const v = ((H - B - ((e.clientY - r.top) / r.height) * H) / (H - T - B)) * top * 1000; setAt(v < 0 || v > top * 1000 ? null : v); }} onPointerLeave={() => setAt(null)}>
        {layers.map((l, k) => {
          const y1 = y(Math.min(l.to_m, top * 1000)), y0 = y(l.from_m);
          return <g key={l.name}><rect x={L} y={y1} width={W - L - R} height={y0 - y1} className={k % 2 ? "layer odd" : "layer"}><title>{l.note}</title></rect><text x={W - R - 4} y={y1 + 13} textAnchor="end" className="layer-name">{l.name}</text></g>;
        })}
        {w.profile_top_m < top * 1000 && w.profile_top_m > 0 && <path className="edge" d={`M${L} ${y(w.profile_top_m)}H${W - R}`} />}
        {ticks.map((v) => <g key={v}><path className={view === "wind" && Math.abs(v) < 1e-9 ? "grid zero" : "grid"} d={`M${x(v)} ${T}V${H - B}`} /><text x={x(v)} y={H - B + 14} textAnchor="middle">{view === "density" ? pow(v) : number(v)}</text></g>)}
        {[0, 0.25, 0.5, 0.75, 1].map((k) => <text key={k} x={L - 5} y={y(k * top * 1000) + 4} textAnchor="end">{+(k * top).toFixed(1)}</text>)}
        <text x={(W + L) / 2} y={H - 4} textAnchor="middle">{view === "wind" ? "m/s" : view === "density" ? "kg/m³, each step is a factor of ten" : "K"}</text>
        {series.map((s) => <path key={s.name} d={`M${idx.map((k) => `${x(s.v(k)).toFixed(1)} ${y(c.altitude_m[k]).toFixed(1)}`).join("L")}`} fill="none" stroke={s.colour} strokeWidth="2" strokeDasharray={s.dash} />)}
        {i !== null && <g><path className="cross" d={`M${L} ${y(c.altitude_m[i])}H${W - R}`} />{series.map((s) => <circle key={s.name} cx={x(s.v(i))} cy={y(c.altitude_m[i])} r="4" fill={s.colour} stroke="#1d1f20" strokeWidth="2" />)}</g>}
      </svg>
      {series.length > 1 && <p className="key">{series.map((s) => <span key={s.name}><svg width="18" height="8" aria-hidden="true"><path d="M0 4h18" stroke={s.colour} strokeWidth="2.5" strokeDasharray={s.dash} /></svg>{s.name}</span>)}</p>}
      <figcaption>
        {i === null ? <>Height in km on the left. {w.profile_top_m > 0 && w.profile_top_m < top * 1000 ? `The dashed line marks where the source data end, ${number(w.profile_top_m / 1000)} km.` : ""}</>
          : <>At {quantity(c.altitude_m[i], "m")}: wind {number(Math.hypot(c.wind_east[i], c.wind_north[i]))} m/s towards {compass((Math.atan2(c.wind_east[i], c.wind_north[i]) * 180) / Math.PI)}, {number(c.temperature_k[i])} K, {quantity(c.pressure_pa[i], "Pa")}, {number(c.density[i])} kg/m³.</>}
      </figcaption>
    </figure>
  );
}

export function nice(v: number) {
  const p = 10 ** Math.floor(Math.log10(v || 1));
  return [1, 2, 5, 10].map((k) => k * p).find((s) => s >= v) ?? 10 * p;
}
const pow = (e: number) => `10${[...String(Math.round(e))].map((c) => (c === "-" ? "⁻" : "⁰¹²³⁴⁵⁶⁷⁸⁹"[+c])).join("")}`;
