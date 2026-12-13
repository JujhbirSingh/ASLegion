import { useEffect, useMemo, useRef, useState } from "react";
import { useShell, useWorld } from "../shell";
import { Icon, useTall } from "./Glass";
import { fromZone, toZone, zoned } from "../world";

export interface TimeMark { t: number; to?: number; label: string; kind: "pass" | "forecast" | "flight"; onClick?: () => void }
const RATES = [-600, -60, -1, 1, 60, 600, 3600];
const SPANS = [{ h: 3, name: "3 h" }, { h: 12, name: "12 h" }, { h: 48, name: "2 days" }, { h: 168, name: "7 days" }];
const HOUR = 3600000, KEY = { pass: "Pass", forecast: "Forecast hour", flight: "Flight" };

/** Shared date and time for satellites and forecasts. */
export function WorldTimeline({ marks = [], span = 12, note }: { marks?: TimeMark[]; span?: number; note?: string }) {
  const s = useShell(), w = s.world, t = useWorld(w, 250), rail = useRef<HTMLDivElement>(null), box = useRef<HTMLElement>(null);
  useTall(box);
  const [hours, setHours] = useState(span), [centre, setCentre] = useState(t), [width, setWidth] = useState(700);
  useEffect(() => { const o = new ResizeObserver(([e]) => setWidth(e.contentRect.width)); o.observe(rail.current!); return () => o.disconnect(); }, []);
  useEffect(() => setHours(span), [span]);
  const from = centre - (hours * HOUR) / 4, to = from + hours * HOUR, x = (v: number) => (v - from) / (to - from);
  // The window moves on once the playhead leaves its middle part.
  useEffect(() => { const f = x(t); if (f < 0.04 || f > 0.92) setCentre(t); });
  const at = (cx: number) => { const r = rail.current!.getBoundingClientRect(); return from + Math.min(1, Math.max(0, (cx - r.left) / r.width)) * (to - from); };
  const ticks = useMemo(() => {
    const step = ([0.25, 0.5, 1, 2, 3, 6, 12, 24, 48].find((h) => hours / h <= Math.min(12, width / 50)) ?? 72) * HOUR, out: number[] = [];
    const shift = s.place.zone ? Date.parse(`${toZone(from, s.place.zone)}:00Z`) - Math.floor(from / 60000) * 60000 : 0;
    for (let v = Math.ceil((from + shift) / step) * step - shift; v < to; v += step) out.push(v);
    return out;
  }, [from, to, hours, width, s.place.zone]);
  const kinds = (Object.keys(KEY) as TimeMark["kind"][]).filter((k) => marks.some((m) => m.kind === k)), hop = hours > 24 ? HOUR : hours > 6 ? 10 * 60000 : 60000;
  const local = (v: number) => toZone(v, s.place.zone).slice(11, 16);
  return (
    <footer className="timeline world glass" aria-label="Date and time" ref={box}>
      <div className="tl-top">
        <output className="now">{zoned(t, s.place.zone, true)}</output>
        <button type="button" className="link" disabled={w.live} onClick={() => { w.present(); setCentre(Date.now()); }}>{w.live ? "Live" : "Go to now"}</button>
        {kinds.length > 0 && <ul className="tl-key" aria-label="Key">{kinds.map((k) => <li key={k}><i className={`key-${k}`} />{KEY[k]}</li>)}</ul>}
        {note && <span className="scale-note">{note}</span>}
        <input type="datetime-local" aria-label={`Date and time, ${s.place.zone ?? "UTC"}`} value={toZone(t, s.place.zone)} onChange={(e) => { const v = fromZone(e.target.value, s.place.zone); if (Number.isFinite(v)) { w.seek(v); setCentre(v); } }} />
        <label className="drop pick"><span className="sr">Time shown</span><select value={hours} onChange={(e) => { setHours(+e.target.value); setCentre(t); }}>{SPANS.map((p) => <option key={p.h} value={p.h}>{p.name}</option>)}</select><Icon name="chevron" /></label>
      </div>
      <div className="transport">
        <button type="button" className="icon" aria-label="Back one step" title="Back one step" onClick={() => w.seek(w.now() - hop)}><Icon name="back" /></button>
        <button type="button" className="icon big" aria-label={w.playing ? "Pause" : "Play"} title={w.playing ? "Pause" : "Play"} onClick={() => (w.playing ? w.pause() : w.play())}><Icon name={w.playing ? "pause" : "play"} /></button>
        <button type="button" className="icon" aria-label="Forward one step" title="Forward one step" onClick={() => w.seek(w.now() + hop)}><Icon name="next" /></button>
      </div>
      <div className="rail-wrap">
        <div className="rail" ref={rail} onPointerDown={(e) => {
          if (e.button !== 0) return;
          const el = e.currentTarget;
          el.setPointerCapture(e.pointerId);
          w.seek(at(e.clientX));
          const move = (m: PointerEvent) => w.seek(at(m.clientX)), up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up); };
          el.addEventListener("pointermove", move); el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
        }}>
          {marks.filter((m) => (m.to ?? m.t) > from && m.t < to).map((m, i) => (
            <button key={`${m.kind}${m.t}${i}`} type="button" className={`tm ${m.kind}`} aria-label={`${m.label}, ${zoned(m.t, s.place.zone)}`} data-tip={`${m.label}, ${local(m.t)}`} data-side={x(m.t) > 0.6 ? "right" : "left"}
              style={{ left: `${Math.max(0, x(m.t)) * 100}%`, width: m.to ? `${(Math.min(1, x(m.to)) - Math.max(0, x(m.t))) * 100}%` : undefined }} onPointerDown={(e) => e.stopPropagation()} onClick={() => (m.onClick ? m.onClick() : w.seek(m.t))} />
          ))}
          {x(Date.now()) > 0 && x(Date.now()) < 1 && <span className="present" style={{ left: `${x(Date.now()) * 100}%` }} title="The present" />}
          <span className="head" role="slider" tabIndex={0} aria-label="Time" aria-valuemin={from} aria-valuemax={to} aria-valuenow={Math.round(t)} aria-valuetext={zoned(t, s.place.zone)} style={{ left: `${x(t) * 100}%` }}
            onKeyDown={(e) => { const d = { ArrowLeft: -60000, ArrowRight: 60000, PageDown: -HOUR, PageUp: HOUR }[e.key]; if (d) { e.preventDefault(); w.seek(w.now() + d); } }} />
        </div>
        <div className="ticks" aria-hidden="true">{ticks.map((v) => <span key={v} style={{ left: `${x(v) * 100}%` }}>{local(v) === "00:00" ? zoned(v, s.place.zone).split(",")[0] : local(v)}</span>)}</div>
      </div>
      <label className="drop pick speed"><span className="sr">Speed</span><select value={w.rate} onChange={(e) => w.play(+e.target.value)}>{RATES.map((r) => <option key={r} value={r}>{r < 0 ? `x${-r} back` : `x${r}`}</option>)}</select><Icon name="chevron" /></label>
    </footer>
  );
}
