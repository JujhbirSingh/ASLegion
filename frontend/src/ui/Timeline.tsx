import { useEffect, useMemo, useRef, useState } from "react";
import type { PlaybackClock } from "../clock";
import { clockUtc, elapsed, partColour, tplus } from "../format";
import { trackById } from "../sampling";
import { Icon, useTall } from "./Glass";
import { useClock } from "./useClock";
import type { HistoryCase, HistoryRecord, SimResult } from "../types";

/** What a mark on the timeline stands for. Each has its own shape and colour, and a name in the key. */
export type MarkKind = "event" | "alert" | "landing" | "good" | "point" | "area";
const KINDS: Record<MarkKind, string> = { event: "Event", alert: "Breakup or limit", landing: "Landing", good: "Recovery", point: "Path point", area: "Search area" };

export interface Mark { key: string; t: number; mark: MarkKind; label: string; selected?: boolean; onClick: () => void }
export interface Bar { key: string; from: number; to: number; colour: string; label: string }
export interface Aside { key: string; mark: MarkKind; label: string; selected?: boolean; onClick: () => void }
type Scale = [number, number][];

const interp = (s: Scale, v: number, a: 0 | 1, b: 0 | 1) => {
  const i = Math.max(1, s.findIndex((p) => p[a] >= v));
  const hi = s[i] ?? s[s.length - 1], lo = s[(s[i] ? i : s.length - 1) - 1];
  return lo[b] + ((v - lo[a]) / (hi[a] - lo[a])) * (hi[b] - lo[b]);
};
const clamp = (v: number) => Math.min(1, Math.max(0, v));

export function Timeline(p: {
  clock: PlaybackClock; scale: Scale; marks: Mark[]; bars: Bar[]; before?: Aside[]; after?: Aside[]; format: (t: number) => string; waiting: boolean;
  tickOffset?: number; plan: number | null; planMax: number; note?: string;
  onPlan: (t: number) => void; onPlay: () => void; onPause: () => void; onRestart: () => void; onSeek: (t: number) => void;
}) {
  const { clock, scale } = p;
  const t = useClock(clock, 30);
  const long = clock.end - clock.start > 20000, hop = long ? 60 : 1;
  const rail = useRef<HTMLDivElement>(null), box = useRef<HTMLElement>(null);
  useTall(box);
  const [width, setWidth] = useState(800);
  useEffect(() => {
    const o = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    o.observe(rail.current!);
    return () => o.disconnect();
  }, []);
  const x = (v: number) => clamp(interp(scale, v, 0, 1));
  const timeAt = (clientX: number) => {
    const r = rail.current!.getBoundingClientRect();
    return interp(scale, clamp((clientX - r.left) / r.width), 1, 0);
  };
  const drag = (apply: (t: number) => void, resume = false) => (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const was = resume && clock.playing;
    if (was) clock.pause();
    el.setPointerCapture(e.pointerId);
    apply(timeAt(e.clientX));
    const move = (m: PointerEvent) => apply(timeAt(m.clientX));
    const up = () => {
      el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up);
      if (was) clock.play();
    };
    el.addEventListener("pointermove", move); el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
  };

  // Stack markers that would overlap into up to three rows.
  const placed = useMemo(() => {
    const ends = [-99, -99, -99];
    return [...p.marks].sort((a, b) => a.t - b.t).map((m) => {
      const px = clamp(interp(scale, m.t, 0, 1)) * width;
      let row = ends.findIndex((e) => px - e >= 16);
      if (row < 0) row = ends.indexOf(Math.min(...ends));
      ends[row] = px;
      return { m, px, row };
    });
  }, [p.marks, scale, width]);
  const rows = Math.max(1, ...placed.map((q) => q.row + 1));
  const ticks = useMemo(() => ticksFor(scale, width, p.tickOffset ?? 0, long ? 82 : 58), [scale, width, p.tickOffset, long]);
  const playing = clock.playing || p.waiting;
  const shapes = (Object.keys(KINDS) as MarkKind[]).filter((k) => [...p.marks, ...(p.before ?? []), ...(p.after ?? [])].some((m) => m.mark === k));
  const key = (e: React.KeyboardEvent, at: number, apply: (t: number) => void) => {
    const d = { ArrowLeft: -1, ArrowRight: 1, PageDown: -10, PageUp: 10 }[e.key];
    if (d) { e.preventDefault(); apply(Math.min(clock.end, Math.max(clock.start, at + d * hop))); }
    if (e.key === "Home") { e.preventDefault(); apply(clock.start); }
    if (e.key === "End") { e.preventDefault(); apply(clock.end); }
  };

  return (
    <footer className="timeline glass" aria-label="Playback" ref={box}>
      <div className="tl-top">
        <output className="now">{p.format(t)}</output>
        {!!p.before?.length && <AsideList title="Before" items={p.before} />}
        <ul className="tl-key" aria-label="Key">{shapes.map((k) => <li key={k}><i className={`m ${k}`} />{KINDS[k]}</li>)}</ul>
        {p.note && <span className="scale-note">{p.note}</span>}
        {!!p.after?.length && <AsideList title="Post flight" items={p.after} />}
      </div>
      <div className="transport">
        <Press label="Back to the start" onClick={p.onRestart}><Icon name="restart" /></Press>
        <Press label={`Step back one ${hop === 60 ? "minute" : "second"}`} onClick={() => p.onSeek(t - hop)}><Icon name="back" /></Press>
        {playing ? <Press label="Pause" big onClick={p.onPause}><Icon name="pause" /></Press> : <Press label="Play" big onClick={p.onPlay}><Icon name="play" /></Press>}
        <Press label={`Step forward one ${hop === 60 ? "minute" : "second"}`} onClick={() => p.onSeek(t + hop)}><Icon name="next" /></Press>
      </div>
      <div className="rail-wrap">
        <div className="marks" style={{ height: rows * 15 }}>
          {placed.map(({ m, px, row }) => (
            <button key={m.key} type="button" className={m.selected ? "mark on" : "mark"} data-tip={`${m.label}, ${p.format(m.t)}`} data-side={px > width / 2 ? "right" : "left"}
              aria-label={`${m.label}, ${p.format(m.t)}`} aria-pressed={!!m.selected} style={{ left: px, bottom: row * 15 }} onClick={m.onClick}><i className={`m ${m.mark}`} /></button>
          ))}
        </div>
        <div className="rail" ref={rail} onPointerDown={drag(p.onSeek, true)}>
          {p.bars.map((b) => (
            <span key={b.key} role="img" className="bar" data-tip={b.label} aria-label={b.label} data-side={x(b.from) > 0.5 ? "right" : "left"}
              style={{ left: `${x(b.from) * 100}%`, width: `${(x(b.to) - x(b.from)) * 100}%`, "--c": b.colour } as never} />
          ))}
          <span className="done" style={{ width: `${x(t) * 100}%` }} />
          <span className="head" role="slider" tabIndex={0} aria-label="Playhead" aria-valuemin={clock.start} aria-valuemax={clock.end} aria-valuenow={Math.round(t)}
            aria-valuetext={p.format(t)} style={{ left: `${x(t) * 100}%` }} onKeyDown={(e) => key(e, t, p.onSeek)} />
          {p.plan !== null && (
            <span className="plan" role="slider" tabIndex={0} aria-label="Breakup time" aria-valuemin={0} aria-valuemax={p.planMax} aria-valuenow={Math.round(p.plan)}
              aria-valuetext={p.format(p.plan)} style={{ left: `${x(p.plan) * 100}%` }} onKeyDown={(e) => key(e, p.plan!, (v) => p.onPlan(Math.min(v, p.planMax)))}
              onPointerDown={(e) => { e.stopPropagation(); drag((v) => p.onPlan(Math.min(v, p.planMax)))(e); }}><i className="m alert" /></span>
          )}
        </div>
        <div className="ticks" aria-hidden="true">{ticks.map((v) => <span key={v} className={x(v) < 0.02 ? "edge" : undefined} style={{ left: `${x(v) * 100}%` }}>{p.format(v).replace(/\.0 s$/, " s").replace(/^T(?=[+−-])/, "")}</span>)}</div>
      </div>
      <label className="drop pick speed"><span className="sr">Speed</span><select value={clock.speed} onChange={(e) => clock.setSpeed(+e.target.value)}>
        {(long ? [1, 10, 60, 100, 300, 1000, 3000, 10000] : [0.1, 0.5, 1, 2, 5, 10, 30, 60]).map((s) => <option key={s} value={s}>x{s}</option>)}
      </select><Icon name="chevron" /></label>
    </footer>
  );
}

function AsideList({ title, items }: { title: string; items: Aside[] }) {
  return (
    <div className="aside">
      <span>{title}</span>
      {items.map((a) => <button key={a.key} type="button" className={a.selected ? "mark on" : "mark"} data-tip={a.label} data-side={title === "Before" ? "left" : "right"} aria-label={a.label} aria-pressed={!!a.selected} onClick={a.onClick}><i className={`m ${a.mark}`} /></button>)}
    </div>
  );
}

function Press({ label, big, onClick, children }: { label: string; big?: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" className={big ? "icon big" : "icon"} aria-label={label} title={label} onClick={onClick}>{children}</button>;
}

/** Round times, spaced to fit. Where the scale changes, the change point itself is always labelled. */
function ticksFor(scale: Scale, width: number, offset: number, gap: number) {
  const out: number[] = [];
  let lastPx = -99;
  const add = (v: number) => {
    const px = interp(scale, v, 0, 1) * width;
    if (px - lastPx >= gap) { out.push(v); lastPx = px; }
  };
  for (let i = 1; i < scale.length; i++) {
    const [t0, x0] = scale[i - 1], [t1, x1] = scale[i];
    const room = Math.max(1, Math.floor(((x1 - x0) * width) / (gap + 27)));
    const step = [5, 10, 20, 30, 60, 100, 120, 200, 300, 500, 1000, 2000, 3600, 7200, 10800, 21600, 43200, 86400].find((s) => (t1 - t0) / s <= room) ?? 86400;
    if (scale.length > 2) add(t0);
    const end = t1 - ((t1 - t0) * gap) / Math.max(1, (x1 - x0) * width);
    for (let v = Math.ceil((t0 - offset) / step) * step + offset; v <= (scale.length > 2 && i < scale.length - 1 ? end : t1 - (t1 - end) * 0.4); v += step) add(v);
  }
  return out;
}

// ---------- builders

export function simTimeline(r: SimResult, selected: string | null, pick: (track: string | null, t: number) => void) {
  const order = [...new Set(r.parts.map((p) => p.part))];
  const part = (id: string) => order.indexOf(id.split(".")[0]);
  const marks: Mark[] = [];
  const landed = new Map<string, number>();
  for (const e of r.events) {
    const tr = trackById(r, e.track);
    if (e.kind === "ignition" || e.kind === "burnout") continue;
    if (e.kind === "impact" && tr?.kind === "fragment") {
      const n = landed.get(tr.group) ?? 0;
      landed.set(tr.group, n + 1);
      if (n) continue; // only the first fragment of a group is marked
    }
    const i = part(e.name.split(":")[1] ?? "");
    const mark: MarkKind = e.kind === "breakup" || e.kind === "limit" ? "alert" : e.kind === "impact" ? "landing" : e.kind === "parachute" ? "good" : "event";
    const own = e.kind === "separation" ? r.tracks.find((x) => x.group === order[i])?.id ?? null : e.kind === "impact" ? e.track : null;
    marks.push({ key: e.name + e.t_s, t: e.t_s, label: e.kind === "impact" && tr?.kind === "fragment" ? `First of ${tr.label.replace(/ \d+$/, "")} reaches the surface` : e.label, selected: own !== null && own === selected, mark, onClick: () => pick(own, e.t_s) });
  }
  const bars: Bar[] = r.events.filter((e) => e.kind === "ignition").map((e) => {
    const id = e.name.split(":")[1];
    const to = r.events.find((x) => x.name === `burnout:${id}`)?.t_s ?? r.events.find((x) => x.kind === "breakup" && x.t_s >= e.t_s)?.t_s ?? trackById(r, e.track)?.end_s ?? r.end_s;
    return { key: e.name, from: e.t_s, to, colour: partColour(part(id)), label: `${e.label.replace(/ ignites$/, "")} burns, ${tplus(e.t_s)} to ${tplus(to)}` };
  });
  return { marks, bars, scale: [[0, 0], [Math.max(r.end_s, 1), 1]] as Scale };
}

const RECORD_MARKS = { path_point: "point", event: "event", recovery: "good", impact_estimate: "landing", search_area: "area" } as const satisfies Record<HistoryRecord["type"], MarkKind>;

const SCALES: Record<string, Scale> = {
  challenger: [[0, 0], [90, 0.5], [300, 0.74], [900, 0.9], [2600, 1]],
  columbia: [[488, 0], [1000, 1]],
  apollo9: [[0, 0], [700, 0.16], [15000, 0.3], [864000, 0.84], [867714, 1]],
  starship15: [[0, 0], [500, 0.2], [2000, 0.31], [79000, 0.72], [81178, 1]],
};

export function historyTimeline(c: HistoryCase, selected: string | null, open: (r: HistoryRecord) => void, until = c.end_s) {
  // Pieces of a practice breakup can land after the replay ends.
  const own = SCALES[c.id], scale: Scale = until > c.end_s ? [...own.map(([t, x]): [number, number] => [t, x * 0.9]), [until, 1]] : own;
  const item = (r: HistoryRecord) => ({ key: r.id, mark: RECORD_MARKS[r.type], selected: r.id === selected, onClick: () => open(r) });
  return {
    marks: c.records.filter((r) => r.phase === "flight" && r.t_s !== null).map((r) => ({ ...item(r), t: r.t_s!, label: r.title })) as Mark[],
    before: c.records.filter((r) => r.phase === "before").map((r) => ({ ...item(r), label: `${r.title}, ${r.time_text}` })),
    after: c.records.filter((r) => r.phase === "after").map((r) => ({ ...item(r), label: `${r.title}. ${r.time_text}` })),
    scale,
    note: c.id === "challenger" ? "The scale tightens after T+90 s" : c.orbit ? "Launch and return are drawn wider than the time in orbit" : undefined,
    tickOffset: c.id === "columbia" ? 51 : 0,
    format: c.time_style === "UTC" ? (t: number) => clockUtc(c.epoch_utc, t) : c.orbit ? elapsed : (t: number) => tplus(t),
  };
}
