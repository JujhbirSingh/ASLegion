import { useState } from "react";
import { number } from "../format";
import { nice } from "./AirChart";

export interface Line { name: string; colour: string; dash?: string; y: (number | null)[] }

/** A small line chart with a crosshair readout. `upright` puts the first quantity, such as height, on the vertical axis. */
export function LineChart({ title, x, xLabel, unit, series, zero, upright, marks = [] }: {
  title: string; x: number[]; xLabel: string; unit: string; series: Line[]; zero?: boolean; upright?: boolean; marks?: { at: number; text: string }[];
}) {
  const [at, setAt] = useState<number | null>(null);
  const W = 360, H = upright ? 260 : 170, L = 46, R = 10, T = 8, B = 34;
  const vals = series.flatMap((s) => s.y).filter((v): v is number => v !== null && Number.isFinite(v));
  if (!vals.length || x.length < 2) return null;
  let lo = Math.min(...vals), hi = Math.max(...vals, ...(upright ? marks.map((m) => m.at) : []));
  if (zero) lo = Math.min(0, lo);
  if (hi - lo < 1e-9) hi = lo + 1;
  const x0 = x[0], x1 = x[x.length - 1];
  const across = (v: number, a: number, b: number) => L + ((v - a) / (b - a)) * (W - L - R), up = (v: number, a: number, b: number) => H - B - ((v - a) / (b - a)) * (H - T - B);
  const px = (i: number, v: number) => (upright ? across(v, lo, hi) : across(x[i], x0, x1)), py = (i: number, v: number) => (upright ? up(x[i], x0, x1) : up(v, lo, hi));
  const ticks = (a: number, b: number, n: number) => { const s = nice((b - a) / n), out: number[] = []; for (let v = Math.ceil(a / s - 1e-9) * s; v <= b + s * 1e-6; v += s) out.push(Math.abs(v) < s * 1e-9 ? 0 : v); return out; };
  const hx = upright ? ticks(lo, hi, 4) : ticks(x0, x1, 5), hy = upright ? ticks(x0, x1, 5) : ticks(lo, hi, 4);
  const path = (s: Line) => { let d = "", pen = false; s.y.forEach((v, i) => { if (v === null || !Number.isFinite(v)) { pen = false; return; } d += `${pen ? "L" : "M"}${px(i, v).toFixed(1)} ${py(i, v).toFixed(1)}`; pen = true; }); return d; };
  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), v = upright ? x0 + ((H - B - ((e.clientY - r.top) / r.height) * H) / (H - T - B)) * (x1 - x0) : x0 + ((((e.clientX - r.left) / r.width) * W - L) / (W - L - R)) * (x1 - x0);
    setAt(x.reduce((b, q, i) => (Math.abs(q - v) < Math.abs(x[b] - v) ? i : b), 0));
  };
  return (
    <figure className="air line">
      <figcaption><strong>{title}</strong> <span className="unit">{unit}</span><br />{at === null ? "Point at the chart for values." : <>{number(x[at])} {xLabel}: {series.map((s) => `${series.length > 1 ? `${s.name} ` : ""}${s.y[at] === null ? "none" : number(s.y[at]!)}`).join(", ")} {unit}</>}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}, from ${number(series[0].y.find((v) => v !== null) ?? 0)} to ${number(series[0].y.findLast((v) => v !== null) ?? 0)} ${unit}`} onPointerMove={move} onPointerLeave={() => setAt(null)}>
        {hx.map((v) => { const X = upright ? across(v, lo, hi) : across(v, x0, x1); return <g key={v}><path className="grid" d={`M${X} ${T}V${H - B}`} /><text x={X} y={H - B + 14} textAnchor="middle">{number(v)}</text></g>; })}
        {hy.map((v) => { const Y = upright ? up(v, x0, x1) : up(v, lo, hi); return <g key={v}><path className="grid" d={`M${L} ${Y}H${W - R}`} /><text x={L - 5} y={Y + 4} textAnchor="end">{number(v)}</text></g>; })}
        <text x={(W + L) / 2} y={H - 4} textAnchor="middle">{upright ? unit : xLabel}</text>
        {marks.map((m) => { const X = across(m.at, lo, hi); return upright ? <g key={m.text}><path className="edge" d={`M${X} ${T}V${H - B}`} /><text x={X - 4} y={T + 12} textAnchor="end">{m.text}</text></g> : null; })}
        {series.map((s) => <path key={s.name} d={path(s)} fill="none" stroke={s.colour} strokeWidth="2" strokeDasharray={s.dash} />)}
        {at !== null && <g><path className="cross" d={upright ? `M${L} ${up(x[at], x0, x1)}H${W - R}` : `M${across(x[at], x0, x1)} ${T}V${H - B}`} />{series.map((s) => s.y[at] !== null && <circle key={s.name} cx={px(at, s.y[at]!)} cy={py(at, s.y[at]!)} r="4" fill={s.colour} stroke="#1d1f20" strokeWidth="2" />)}</g>}
      </svg>
      {series.length > 1 && <p className="key">{series.map((s) => <span key={s.name}><svg width="18" height="8" aria-hidden="true"><path d="M0 4h18" stroke={s.colour} strokeWidth="2.5" strokeDasharray={s.dash} /></svg>{s.name}</span>)}</p>}
    </figure>
  );
}
