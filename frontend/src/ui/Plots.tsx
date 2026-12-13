import { useEffect, useMemo, useRef, useState } from "react";
import type { PlaybackClock } from "../clock";
import { number, partColour, quantity, tplus } from "../format";
import { partIndex, trackById, valueAt } from "../sampling";
import type { Compared, Quantity, SimResult, Track } from "../types";
import { nice } from "./AirChart";
import { useClock } from "./useClock";

const GROUPS: [string, string][] = [["motion", "Motion"], ["air", "Air"], ["propulsion", "Mass and thrust"], ["loads", "Loads"], ["attitude", "Attitude"], ["heat", "Heating"]];
/** Which channel an observed quantity can be laid over, and the factor to its unit. */
const OVERLAY: Partial<Record<Quantity, string>> = { altitude: "alt_m", speed: "speed", vertical_speed: "climb", north_speed: "vn", east_speed: "ve", mass: "mass", pitch: "pitch_deg", yaw: "yaw_deg", dynamic_pressure: "q_pa", mach: "mach" };

export function Plots({ result, clock, selected, onSeek, onClose }: { result: SimResult; clock: PlaybackClock; selected: string | null; onSeek: (t: number) => void; onClose: () => void }) {
  const [group, setGroup] = useState("motion");
  const [span, setSpan] = useState<"flight" | "object">("flight");
  const [table, setTable] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const options = result.tracks.filter((x) => x.kind !== "fragment");
  const [shown, setShown] = useState<string[]>(["vehicle"]);
  useEffect(() => { setShown((s) => { const ok = s.filter((id) => trackById(result, id)); return ok.length ? ok : ["vehicle"]; }); }, [result]);
  useEffect(() => { if (selected && trackById(result, selected)) setShown((s) => (s.includes(selected) ? s : [...s.slice(-3), selected])); }, [selected, result]);
  const tracks = shown.map((id) => trackById(result, id)).filter((x): x is Track => !!x);
  const keys = Object.entries(result.channels).filter(([k, c]) => c.group === group && tracks.some((x) => x.ch[k]));
  const focus = trackById(result, selected ?? "vehicle") ?? tracks[0];
  const range: [number, number] = span === "object" ? [focus.start_s, Math.max(focus.end_s, focus.start_s + 1)] : [0, Math.max(...tracks.map((x) => x.end_s), 1)];
  const missing = group === "attitude" && tracks.some((x) => !x.rotation);
  return (
    <section className="drawer glass" aria-label="Plots">
      <header className="drawer-head">
        <div className="segmented small" role="group" aria-label="Quantities">{GROUPS.map(([k, n]) => <button key={k} type="button" aria-pressed={k === group} onClick={() => setGroup(k)}>{n}</button>)}</div>
        <div className="segmented small" role="group" aria-label="Time shown"><button type="button" aria-pressed={span === "flight"} onClick={() => setSpan("flight")}>Whole flight</button><button type="button" aria-pressed={span === "object"} onClick={() => setSpan("object")}>Selected object</button></div>
        <button type="button" className="quiet" aria-pressed={table} onClick={() => setTable(!table)}>{table ? "Show charts" : "Show table"}</button>
        <button type="button" className="close" aria-label="Close plots" onClick={onClose}>×</button>
      </header>
      <div className="legend-row" role="group" aria-label="Objects shown">
        {options.map((x) => {
          const on = shown.includes(x.id);
          return <button key={x.id} type="button" aria-pressed={on} onClick={() => setShown(on ? (shown.length > 1 ? shown.filter((i) => i !== x.id) : shown) : [...shown.slice(-3), x.id])}><i style={{ background: colour(result, x) }} />{x.label}</button>;
        })}
      </div>
      {missing && <p className="hint">Objects flown as point masses have no attitude, so they are missing here.</p>}
      {!keys.length ? <p className="drawer-empty">{group === "heat" ? "Heating needs a nose radius. Enter one under Rocket, Heating and material." : "Nothing to plot for these objects."}</p>
        : table ? <DataTable result={result} tracks={tracks} keys={keys.map(([k]) => k)} range={range} />
        : <div className="charts">{keys.map(([k, c]) => (
          <Chart key={k} id={k} title={c.label} unit={c.unit} note={c.note} tracks={tracks} result={result} range={range} clock={clock} hover={hover} onHover={setHover} onSeek={onSeek}
            points={result.comparison.filter((o) => OVERLAY[o.quantity] === k && tracks.some((x) => x.id === o.flown_by) && o.t_s >= range[0] && o.t_s <= range[1])} />
        ))}</div>}
    </section>
  );
}

const colour = (r: SimResult, x: Track) => { const i = partIndex(r, x); return i === null ? "#ffffff" : partColour(i); };

function Chart({ id, title, unit, note, tracks, result, range, points, clock, hover, onHover, onSeek }: {
  id: string; title: string; unit: string; note: string; tracks: Track[]; result: SimResult; range: [number, number]; points: Compared[]; clock: PlaybackClock; hover: number | null; onHover: (t: number | null) => void; onSeek: (t: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(320);
  useEffect(() => { const o = new ResizeObserver(([e]) => setW(Math.max(200, e.contentRect.width))); o.observe(box.current!); return () => o.disconnect(); }, []);
  const now = useClock(clock, 12);
  const H = 132, L = 46, R = 8, T = 8, B = 20;
  const shape = useMemo(() => {
    const series = tracks.filter((x) => x.ch[id]).map((x) => ({ x, v: x.ch[id] }));
    let lo = Infinity, hi = -Infinity;
    for (const s of series) s.v.forEach((v, i) => { if (v !== null && s.x.t[i] >= range[0] && s.x.t[i] <= range[1]) { lo = Math.min(lo, v); hi = Math.max(hi, v); } });
    for (const p of points) { lo = Math.min(lo, p.observed - p.sigma); hi = Math.max(hi, p.observed + p.sigma); }
    if (!Number.isFinite(lo)) return null;
    const log = (id === "reynolds" || id === "knudsen" || id === "density" || id === "ballistic") && hi > 0;
    if (log) { const floor = hi / 1e8; lo = Math.log10(Math.max(lo, floor)); hi = Math.log10(hi); if (hi - lo < 1) { lo -= 0.5; hi += 0.5; } }
    else { if (lo > 0 && lo < hi * 0.6) lo = 0; if (hi - lo < 1e-9) { hi += Math.abs(hi) * 0.1 || 1; lo -= Math.abs(lo) * 0.1; } }
    const k = log ? 1 : scaleOf(unit, Math.max(Math.abs(lo), Math.abs(hi)))[0];
    const step = log ? Math.max(1, Math.ceil((hi - lo) / 4)) : nice((hi - lo) / k / 4.5) * k;
    const ticks: number[] = [];
    for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6 && ticks.length < 12; v += step) ticks.push(v);
    const x = (t: number) => L + ((t - range[0]) / (range[1] - range[0])) * (W - L - R);
    const y = (v: number) => H - B - (((log ? Math.log10(Math.max(v, 1e-300)) : v) - lo) / (hi - lo)) * (H - T - B);
    const lines = series.map(({ x: tr, v }) => {
      let d = "", pen = false, lastX = -9;
      v.forEach((q, i) => {
        const t = tr.t[i];
        if (q === null || t < range[0] || t > range[1] || (log && Math.log10(Math.max(q, 1e-300)) < lo)) { pen = false; return; }
        const px = x(t);
        // A step back across ±180° is a wrap, not a motion
        if (pen && unit === "deg" && Math.abs(q - (v[i - 1] ?? q)) > 180) pen = false;
        if (pen && px - lastX < 0.4 && i < v.length - 1 && Math.abs(y(q) - y(v[i - 1]!)) < 0.5) return;
        d += `${pen ? "L" : "M"}${px.toFixed(1)} ${y(q).toFixed(1)}`;
        pen = true; lastX = px;
      });
      return { tr, d };
    });
    return { x, y, lines, ticks, log };
  }, [tracks, id, range[0], range[1], W, points, unit]); // eslint-disable-line
  const at = hover ?? now;
  const [k, u] = shape && !shape.log ? scaleOf(unit, Math.max(...shape.ticks.map(Math.abs), 1e-12)) : [1, unit];
  const span = nice((range[1] - range[0]) / Math.max(3, W / 62));
  const inside = at >= range[0] && at <= range[1];
  return (
    <figure className="chart" ref={box}>
      <figcaption><span data-tip={note} tabIndex={0}>{title}{u && <span className="unit"> {u === "deg" ? "°" : u === "deg/s" ? "°/s" : u}</span>}</span></figcaption>
      {shape && <svg width={W} height={H} role="img" aria-label={`${title} against time. ${note}`}
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); const t = range[0] + ((e.clientX - r.left - L) / (W - L - R)) * (range[1] - range[0]); onHover(t >= range[0] && t <= range[1] ? t : null); }}
        onPointerLeave={() => onHover(null)} onClick={() => hover !== null && onSeek(hover)}>
        {shape.ticks.map((v) => <g key={v}><path className="grid" d={`M${L} ${shape.y(shape.log ? 10 ** v : v)}H${W - R}`} /><text x={L - 6} y={shape.y(shape.log ? 10 ** v : v) + 4} textAnchor="end">{shape.log ? number(10 ** v) : trim(v / k)}</text></g>)}
        {Array.from({ length: 20 }, (_, i) => Math.ceil(range[0] / span) * span + i * span).filter((t) => t <= range[1]).map((t) => <text key={t} x={shape.x(t)} y={H - 5} textAnchor="middle">{trim(t)}</text>)}
        {shape.lines.map(({ tr, d }) => <path key={tr.id} d={d} fill="none" stroke={colour(result, tr)} strokeWidth="2" strokeLinejoin="round" />)}
        {points.map((p) => <g key={p.index} className={p.use === "fit" ? "point fit" : "point"}><path d={`M${shape.x(p.t_s)} ${shape.y(p.observed - p.sigma)}V${shape.y(p.observed + p.sigma)}`} /><circle cx={shape.x(p.t_s)} cy={shape.y(p.observed)} r="4.5"><title>{`Measured ${number(p.observed)} ${p.unit} at ${tplus(p.t_s)}`}</title></circle></g>)}
        {inside && <path className={hover === null ? "now-line" : "cross"} d={`M${shape.x(at)} ${T}V${H - B}`} />}
        {inside && shape.lines.map(({ tr }) => { const v = at >= tr.start_s && at <= tr.end_s ? valueAt(tr, id, at) : null; return v !== null && !(shape.log && v <= 0) && <circle key={tr.id} cx={shape.x(at)} cy={shape.y(v)} r="4" fill={colour(result, tr)} stroke="#121212" strokeWidth="2" />; })}
      </svg>}
      <p className="readout">{hover !== null ? `${tplus(at)}: ` : ""}{tracks.filter((x) => x.ch[id] && at >= x.start_s && at <= x.end_s).map((x) => <span key={x.id}><i style={{ background: colour(result, x) }} />{show(valueAt(x, id, at), unit)}</span>)}</p>
    </figure>
  );
}

const show = (v: number | null, unit: string) => quantity(v, unit === "deg" ? "°" : unit === "deg/s" ? "°/s" : unit).replace(" °", "°").replace("°/s", " °/s");
const scaleOf = (unit: string, top: number): [number, string] => {
  const big: Record<string, [number, string]> = { m: [1000, "km"], Pa: [1000, "kPa"], N: [1000, "kN"], "N·m": [1000, "kN·m"], "W/m²": [1000, "kW/m²"], "J/m²": [1e6, "MJ/m²"], kg: [1000, "t"] };
  return big[unit] && top >= 10 * big[unit][0] ? big[unit] : [1, unit];
};
const trim = (v: number) => (Math.abs(v) >= 1e5 ? number(v) : String(+v.toPrecision(4)));

function DataTable({ result, tracks, keys, range }: { result: SimResult; tracks: Track[]; keys: string[]; range: [number, number] }) {
  const rows = Array.from({ length: 41 }, (_, i) => range[0] + ((range[1] - range[0]) * i) / 40);
  const tr = tracks[tracks.length - 1];
  return (
    <div className="table-scroll drawer-table">
      <table><caption>{tr.label}, read from the solver output at even times</caption>
        <thead><tr><th>T+ s</th>{keys.map((k) => <th key={k}>{result.channels[k].label}{result.channels[k].unit && `, ${result.channels[k].unit}`}</th>)}</tr></thead>
        <tbody>{rows.filter((t) => t >= tr.start_s && t <= tr.end_s).map((t) => <tr key={t}><th scope="row">{t.toFixed(1)}</th>{keys.map((k) => { const v = valueAt(tr, k, t); return <td key={k}>{v === null ? "" : number(v)}</td>; })}</tr>)}</tbody>
      </table>
    </div>
  );
}
