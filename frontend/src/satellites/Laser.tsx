import { useEffect, useMemo, useState } from "react";
import { Explain } from "../ui/Glass";
import { getSite } from "../api";
import { metres, number, quantity } from "../format";
import { opticalBudget, type OpticalInputs } from "../orbit/math";
import type { OrbitStore, Sat } from "../orbit/store";
import { useShell, useStep } from "../shell";
import { LineChart } from "../ui/LineChart";
import { iso, zoned } from "../world";
import { Entry, HOUR, NeedSatellite, span, useKept, usePasses, useTrack } from "./common";
import { PassPick, Row, useGroundLine, useLook } from "./Radio";

const NONE: OpticalInputs & { acquire_s: number | null; coding: string } = { wavelength_nm: null, power_w: null, divergence_urad: null, tx_aperture_m: null, rx_aperture_m: null, pointing_urad: null, tx_efficiency: null, rx_efficiency: null, sensitivity_dbm: null, air_loss_db: null, coding_gain_db: null, acquire_s: null, coding: "" };
const LIMITS = { range_km: 5000, clearance_km: 80, slew: null as number | null, terminals: 4, reach_km: 3000, minEl: 20, cloud: 30, who: "" };
type Terminal = typeof NONE;
interface Shared { o: OrbitStore; sat: Sat; i: Terminal; set: (p: Partial<Terminal>) => void; lim: typeof LIMITS; setLim: (p: Partial<typeof LIMITS>) => void }

export function Laser({ o, sat }: { o: OrbitStore; sat: Sat | null }) {
  const [mode, setMode] = useState<"space" | "ground">("space"), [i, set] = useKept("laser", NONE), [lim, setLim] = useKept("laser.limits", LIMITS);
  return (
    <>
      <h2>Laser link</h2>
      <div className="segmented" role="group" aria-label="Kind of link"><button type="button" aria-pressed={mode === "space"} onClick={() => setMode("space")}>Between satellites</button><button type="button" aria-pressed={mode === "ground"} onClick={() => setMode("ground")}>To the ground</button></div>
      {!sat ? <NeedSatellite text="Choose a satellite first." /> : mode === "space" ? <SpaceLink {...{ o, sat, i, set, lim, setLim }} /> : <GroundLink {...{ o, sat, i, set, lim, setLim }} />}
    </>
  );
}

function TerminalInputs({ i, set, ground }: { i: Terminal; set: (p: Partial<Terminal>) => void; ground: boolean }) {
  const e = (k: keyof OpticalInputs, label: string, unit: string, hint?: string, scale?: number) => <Entry label={label} unit={unit} value={i[k]} scale={scale} hint={hint} onChange={(v) => set({ [k]: v })} />;
  return (
    <details className="more" open><summary>Terminal data<span>yours to enter</span></summary>
      <p className="hint">Operators do not publish these. Without them you see only the geometry.</p>
      <div className="grid2">
        {e("wavelength_nm", "Wavelength", "nm")}{e("power_w", "Laser power", "W")}{e("divergence_urad", "Beam divergence", "µrad", "Full angle between the 1/e² points")}{e("tx_aperture_m", "Transmit aperture", "cm", undefined, 0.01)}
        {e("rx_aperture_m", "Receive aperture", "cm", undefined, 0.01)}{e("pointing_urad", "Pointing error", "µrad")}{e("tx_efficiency", "Transmit efficiency", "0 to 1")}{e("rx_efficiency", "Receive efficiency", "0 to 1")}
        {e("sensitivity_dbm", "Detector sensitivity", "dBm", "For your data rate and modulation")}{e("coding_gain_db", "Coding gain", "dB", "Zero if empty")}
        <Entry label="Time to acquire" unit="s" value={i.acquire_s} onChange={(v) => set({ acquire_s: v })} hint="Taken off each window" />
        {ground && e("air_loss_db", "Loss in clear air", "dB", "Absorption and turbulence")}
        <div className="field"><label htmlFor="coding">Modulation and coding</label><input id="coding" value={i.coding} placeholder="A note for yourself" onChange={(x) => set({ coding: x.target.value })} /></div>
      </div>
    </details>
  );
}

/** The link budget. While the path is blocked or outside the limits, no power or margin is given. */
function Budget({ i, range, ground, noLink }: { i: Terminal; range: number; ground: boolean; noLink?: boolean }) {
  const b = opticalBudget(i, range, ground);
  const need = ([["beam divergence", i.divergence_urad], ["receive aperture", i.rx_aperture_m], ["pointing error", i.pointing_urad], ["laser power", i.power_w], ["both efficiencies", i.tx_efficiency === null || i.rx_efficiency === null ? null : 1], ["detector sensitivity", i.sensitivity_dbm], ["loss in clear air", ground ? i.air_loss_db : 0]] as const).filter(([, v]) => v === null).map(([k]) => k);
  return (
    <>
      <table><thead><tr><th /><th>Value</th><th>From</th></tr></thead><tbody>
        <Row a="Distance" b={metres(range)} from="Orbital data" /><Row a="Beam width on arrival" b={b.spot_m === null ? "Needs more inputs" : quantity(b.spot_m, "m")} from="Divergence and distance" />
        <Row a="Received power" b={noLink ? "No link now" : b.received_dbm === null ? "Needs more inputs" : `${b.received_dbm.toFixed(1)} dBm`} from="Your inputs" /><Row a="Link margin" b={noLink ? "No link now" : b.margin === null ? "Needs more inputs" : `${b.margin.toFixed(1)} dB, ${b.margin >= 0 ? "closes" : "does not close"}${ground ? " in clear air" : ""}`} from="Your inputs" />
      </tbody></table>
      {b.below_diffraction && <p className="warn">This divergence is smaller than light allows for that aperture and wavelength, about {number(b.diffraction_urad!)} µrad.</p>}
      {need.length > 0 && <p className="hint">For a margin, enter: {need.join(", ")}.</p>}
    </>
  );
}

// ---------- satellite to satellite

type Net = { ms: number; cut: boolean; nodes: { id: number; p: number[] }[]; edges: { a: number; b: number; range: number }[] };
type Geometry = { height: number; range: number; slew: number } | null;
type Pair = { windows: { from: number; to: number; least: number; most: number; openStart: boolean; openEnd: boolean }[]; now: Geometry };

function SpaceLink({ o, sat, i, set, lim, setLim }: Shared) {
  const s = useShell(), { world, scene } = s, t = useStep(world, 30000), slow = useStep(world, HOUR / 2), zone = s.place.zone;
  const [other, setOther] = useState<number | null>(null), [net, setNet] = useState<Net | null>(null), [pair, setPair] = useState<Pair | null>(null), [now, setNow] = useState<Geometry>(null);
  const pl = useMemo(() => ({ maxRange: lim.range_km * 1000, clearance: lim.clearance_km * 1000, maxSlew: lim.slew }), [lim.range_km, lim.clearance_km, lim.slew]);
  const who = o.on.includes(lim.who) ? lim.who : "";
  useEffect(() => { if (other === sat.id) setOther(null); }, [sat.id, other]);
  useEffect(() => {
    let on = true;
    void o.ask("network", { centre: sat.id, reach: lim.reach_km * 1000, lim: pl, terminals: lim.terminals, ms: t, only: who ? o.ids(who) : null }).then((x) => { if (on) setNet(x); }).catch(() => undefined);
    return () => { on = false; };
  }, [o, o.generation, sat.id, lim.reach_km, lim.terminals, pl, t, who]);
  useEffect(() => {
    setPair(null);
    if (other === null) return;
    let on = true;
    void o.ask("pair", { a: sat.id, b: other, lim: pl, from: world.now(), to: world.now() + 12 * HOUR }).then((x) => { if (on) setPair(x); }).catch(() => undefined);
    return () => { on = false; };
  }, [o, o.generation, sat.id, other, pl, slow]);
  useEffect(() => {
    if (other === null) { setNow(null); return; }
    let on = true;
    void o.ask("pair", { a: sat.id, b: other, lim: pl, from: t, to: t + 1000 }).then((x) => { if (on) setNow(x.now); }).catch(() => undefined);
    return () => { on = false; };
  }, [o, o.generation, sat.id, other, pl, t]);
  const why = !now ? null : now.height < pl.clearance ? "The Earth or its air is in the way" : now.range > pl.maxRange ? "Too far apart" : pl.maxSlew !== null && now.slew > pl.maxSlew ? "The direction turns too fast" : null;
  useEffect(() => {
    const l = scene.current?.sats;
    if (!l) return;
    l.edges = { pairs: other !== null ? (why || !now ? [] : [[sat.id, other]]) : (net?.edges ?? []).map((e) => [e.a, e.b]), ground: null };
    return () => { l.edges = { pairs: [], ground: null }; };
  }, [scene, net, other, why, !now, sat.id]);
  const near = (net?.edges ?? []).filter((e) => e.a === sat.id || e.b === sat.id).map((e) => (e.a === sat.id ? e.b : e.a));
  const choices = [...new Set([...(other !== null ? [other] : []), ...o.selected, ...near])].filter((id) => id !== sat.id && o.get(id));
  return (
    <>
      <section>
        <h3>Pointing and range limits</h3>
        <p className="hint">Assumptions to change, not published data.</p>
        <div className="grid2">
          <Entry label="Longest range" unit="km" value={lim.range_km} onChange={(v) => setLim({ range_km: v ?? LIMITS.range_km })} /><Entry label="Lowest height of the beam" unit="km" value={lim.clearance_km} onChange={(v) => setLim({ clearance_km: v ?? LIMITS.clearance_km })} hint="Keeps it out of the air" />
          <Entry label="Fastest turn of the terminal" unit="°/s" value={lim.slew} onChange={(v) => setLim({ slew: v })} empty="No limit" />
        </div>
      </section>
      <section>
        <h3>Possible links around {sat.name}</h3>
        <div className="grid2">
          <div className="field"><label htmlFor="net-who">Among</label><select id="net-who" value={who} onChange={(e) => setLim({ who: e.target.value })}><option value="">All satellites loaded</option>{o.on.map((g) => <option key={g} value={g}>{o.groups.get(g)?.info?.label ?? g}</option>)}</select></div>
          <Entry label="Within" unit="km" value={lim.reach_km} onChange={(v) => setLim({ reach_km: v ?? LIMITS.reach_km })} /><Entry label="Links per satellite" value={lim.terminals} onChange={(v) => setLim({ terminals: Math.max(1, Math.round(v ?? 4)) })} />
        </div>
        {net ? <><p>{net.edges.length} possible links between {net.nodes.length} satellites at {zoned(net.ms, zone)}.{net.cut ? " Only the nearest 400 satellites are used." : ""}</p><NetGraph net={net} centre={sat.id} other={other} name={(id) => o.get(id)?.name ?? String(id)} onPick={setOther} /></> : <p className="hint" role="status">Working it out…</p>}
        <p className="hint">Predicted geometry, not the operator’s routing.</p><Explain>Nearest pairs come first, inside your limits. The operator’s real routing is not public.</Explain>
      </section>
      <section>
        <h3>One pair</h3>
        <div className="field"><label htmlFor="pair">{sat.name} and</label><select id="pair" value={other ?? ""} onChange={(e) => setOther(e.target.value ? +e.target.value : null)}><option value="">Choose a satellite</option>{choices.map((id) => <option key={id} value={id}>{o.get(id)!.name}</option>)}</select></div>
        {other !== null && now && <>
          <p className={why ? "result-note caution" : "result-note"}>{why ?? "A link is possible now"}. They are {metres(now.range)} apart. The straight line between them {now.height > 0 ? `comes no lower than ${metres(now.height)}` : "passes through the Earth"}, and it turns {number(now.slew)}°/s.</p>
          {!pair ? <p className="hint">Finding windows…</p> : pair.windows.length ? <table><caption>Windows in the next 12 hours</caption><thead><tr><th>Opens</th><th>Usable</th><th>Distance</th></tr></thead><tbody>{pair.windows.slice(0, 12).map((w) => {
            const use = w.to - w.from - (i.acquire_s ?? 0) * 1000;
            return <tr key={w.from}><th scope="row"><button type="button" className="link" onClick={() => world.seek(w.from)}>{w.openStart ? "Open now" : zoned(w.from, zone)}</button></th><td>{w.openEnd && w.openStart ? "All 12 hours" : use <= 0 ? "Too short to acquire" : span(use)}</td><td>{metres(w.least)} to {metres(w.most)}</td></tr>;
          })}</tbody></table> : <p className="hint">No window inside these limits in the next 12 hours.</p>}
          <Budget i={i} range={now.range} ground={false} noLink={!!why} />
        </>}
        <TerminalInputs i={i} set={set} ground={false} />
        <p className="hint">Weather does not affect this link.</p>
      </section>
    </>
  );
}

/** The links as a flat graph around the chosen satellite, with east to the right and north up. */
function NetGraph({ net, centre, other, name, onPick }: { net: Net; centre: number; other: number | null; name: (id: number) => string; onPick: (id: number) => void }) {
  const c = net.nodes.find((n) => n.id === centre);
  if (!c || net.nodes.length < 2) return <p className="hint">No other satellite is this close.</p>;
  const r = Math.hypot(...c.p), up = c.p.map((v) => v / r), k = Math.hypot(up[0], up[1]) || 1, east = [-up[1] / k, up[0] / k, 0], north = [up[1] * east[2] - up[2] * east[1], up[2] * east[0] - up[0] * east[2], up[0] * east[1] - up[1] * east[0]];
  const pos = new Map(net.nodes.map((n) => { const d = n.p.map((v, j) => v - c.p[j]); return [n.id, [d[0] * east[0] + d[1] * east[1], d[0] * north[0] + d[1] * north[1] + d[2] * north[2]]]; }));
  const far = Math.max(1, ...[...pos.values()].map((p) => Math.hypot(...p))), X = (p: number[]) => 170 + (p[0] / far) * 110, Y = (p: number[]) => 120 - (p[1] / far) * 110;
  return (
    <svg className="net" viewBox="0 0 340 240" role="group" aria-label={`Graph of possible links around ${name(centre)}. North is up.`}>
      {net.edges.map((e) => { const a = pos.get(e.a)!, b = pos.get(e.b)!; return <line key={`${e.a}-${e.b}`} x1={X(a)} y1={Y(a)} x2={X(b)} y2={Y(b)} className={e.a === centre || e.b === centre ? "mine" : undefined} />; })}
      {net.nodes.map((n) => { const p = pos.get(n.id)!; return <circle key={n.id} cx={X(p)} cy={Y(p)} r={n.id === centre ? 6 : n.id === other ? 5.5 : 3.5} className={n.id === centre ? "centre" : n.id === other ? "other" : undefined} onClick={() => n.id !== centre && onPick(n.id)}><title>{name(n.id)}</title></circle>; })}
    </svg>
  );
}

// ---------- satellite to ground

function GroundLink({ o, sat, i, set, lim, setLim }: Shared) {
  const s = useShell(), zone = s.place.zone, passes = usePasses(o, sat.id, s.place, lim.minEl), now = useLook(sat), list = passes?.list.filter((p) => p.to > s.world.now()) ?? null;
  const [n, setN] = useState(0), w = list?.[Math.min(n, list.length - 1)] ?? null;
  const [cloud, setCloud] = useState<{ percent: number | null; valid: string; model: string } | string | null>(null);
  useEffect(() => { setN(0); }, [sat.id]);
  useEffect(() => {
    setCloud(null);
    if (!w) return;
    let on = true;
    getSite(s.place.lat, s.place.lon, iso(w.peak), 35).then((x) => { if (on) setCloud({ percent: x.surface.cloud_percent, valid: x.info.valid_time_utc, model: x.info.model }); }).catch((e: Error) => { if (on) setCloud(e.message); });
    return () => { on = false; };
  }, [w?.from, s.place.lat, s.place.lon]);
  const up = !!now && now.el >= lim.minEl, track = useTrack(o, sat.id, s.place, w);
  useGroundLine(sat, up);
  const pct = cloud && typeof cloud !== "string" ? cloud.percent : null, blocked = pct !== null && pct > lim.cloud, use = w ? w.to - w.from - (i.acquire_s ?? 0) * 1000 : 0;
  const margins = track?.range.map((r) => opticalBudget(i, r, true).margin) ?? [];
  return (
    <>
      <section>
        <p>{sat.name} to {s.place.name}</p><button type="button" className="primary full" onClick={() => s.setPicking({ text: "Click the globe to choose the ground station.", use: s.placeAt })}>Move the ground station</button>
        <p className={up ? "result-note" : "result-note caution"}>{!now ? "No position for this time." : up ? `In view now, ${number(now.el)}° high and ${metres(now.range)} away.` : "Not in view now."}</p>
        <div className="grid2"><Entry label="Lowest usable elevation" unit="°" value={lim.minEl} onChange={(v) => setLim({ minEl: Math.min(89, Math.max(0, v ?? 0)) })} empty="0" /><Entry label="Most cloud you accept" unit="%" value={lim.cloud} onChange={(v) => setLim({ cloud: v ?? LIMITS.cloud })} /></div>
        <PassPick list={list} at={n} onPick={setN} zone={zone} minEl={lim.minEl} />
      </section>
      {w && <section>
        <h3>In this window</h3>
        <p>{w.openEnd ? "It stays in view beyond this search." : use <= 0 ? "It is too short to acquire the link." : `High enough for ${span(use)}${i.acquire_s ? " after acquisition" : ""}${blocked ? ", but the forecast cloud is above your limit" : ""}.`}</p>
        <p className={cloud === null || typeof cloud === "string" || pct === null ? "hint" : blocked ? "result-note no_go" : "result-note"} role="status">{cloud === null ? "Loading the cloud forecast…" : typeof cloud === "string" ? `Cloud is unknown. ${cloud}` : pct === null ? "This forecast has no cloud value." : `${Math.round(pct)} % cloud is forecast for ${zoned(Date.parse(cloud.valid), zone)}. ${blocked ? "Cloud would likely block the beam." : "This is inside your limit, but a single cloud can still block the beam."}`}</p>
        {cloud && typeof cloud !== "string" && <p className="hint">{cloud.model}. The margin below is for clear air.</p>}
        <Budget i={i} range={w.range} ground />
        {track && margins.some((v) => v !== null) && <LineChart title="Margin in clear air" unit="dB" xLabel="minutes after it starts" x={track.t.map((t) => (t - w.from) / 60000)} zero series={[{ name: "Margin", colour: "#b89a00", y: margins }]} />}
      </section>}
      <TerminalInputs i={i} set={set} ground />
    </>
  );
}
