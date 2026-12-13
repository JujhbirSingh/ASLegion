import { useState } from "react";
import { clockUtc, compass, elapsed, feet, lat, lon, mass, metres, quantity, speed, tplus } from "../format";
import { carrier, latLonAt, locate, statusAt, trackById, valueAt } from "../sampling";
import { caseGeo, caseSpeed, segmentAt } from "../scene/caseMotion";
import type { HistoryCase, SimResult } from "../types";

const DEG = 180 / Math.PI;
const GROUPS: [string, string][] = [["motion", "Motion"], ["air", "Air"], ["propulsion", "Mass and thrust"], ["loads", "Loads"], ["attitude", "Attitude"], ["heat", "Heating"]];
const unit = (u: string) => (u === "deg" ? "°" : u === "deg/s" ? "°/s" : u);

/** The state of the selected object at the playhead, read from the solver output. */
export function SimTelemetry({ result, t, selected }: { result: SimResult; t: number; selected: string | null }) {
  const [full, setFull] = useState(false);
  const id = selected ?? "vehicle";
  const own = trackById(result, id) ?? result.tracks[0];
  const tr = carrier(result, id, t);
  const at = Math.min(Math.max(t, tr.start_s), tr.end_s);
  const v = (k: string) => valueAt(tr, k, at);
  const g = latLonAt(tr, at);
  const e = v("wind_e") ?? 0, n = v("wind_n") ?? 0, wind = Math.hypot(e, n);
  const aoa = v("aero_total_deg");
  // Difference between drag with this wind and drag in still air at the same velocity over ground
  const rho = v("density") ?? 0, m = v("mass") ?? 1, va = v("vrel") ?? 0, k = va > 1 ? (v("drag_n") ?? 0) / (va * va) : 0;
  const ve = v("ve") ?? 0, vn = v("vn") ?? 0, sp = v("speed") ?? 0;
  const pe = (k / m) * (sp * ve - va * (ve - e)), pn = (k / m) * (sp * vn - va * (vn - n)), push = Math.hypot(pe, pn);
  const drift = result.wind_effect.find((w) => w.track === own.id)?.shift;
  const rows: [string, string][] = [
    ["Altitude", metres(v("alt_m") ?? 0)], ["Speed", speed(sp)], ["Climb rate", speed(v("climb") ?? 0)], ["Mach", (v("mach") ?? 0).toFixed(2)], ["Mass", mass(m)], ["Thrust", quantity(v("thrust"), "N")],
    ["Dyn. pressure", quantity(v("q_pa"), "Pa")], ["Angle of attack", aoa === null ? "Point mass" : (v("q_pa") ?? 0) < 1 ? "No air to speak of" : `${aoa.toFixed(1)}°`], ["Position", `${lat(g.lat, 3)}, ${lon(g.lon, 3)}`],
  ];
  return (
    <>
      <p className="t-name">{own.kind === "vehicle" ? result.vehicle_name : own.label}</p>
      <p className="t-clock">{tplus(t)}</p>
      <p className="t-status">{statusAt(result, id, t)}</p>
      {t > tr.end_s + 0.05 && <p className="t-sub">Last values, at {tplus(tr.end_s)}</p>}
      <dl>{rows.slice(0, full ? undefined : 4).map(([a, x]) => <div key={a}><dt>{a}</dt><dd>{x}</dd></div>)}</dl>
      {full && <section className="weather-live" aria-label="Weather at this point">
        <h4>Wind here</h4>
        <div><span>Blowing</span><strong>{wind < 0.5 ? "Calm" : `${wind.toFixed(1)} m/s towards ${compass(Math.atan2(e, n) * DEG)}`}</strong></div>
        <div><span>Pushes it</span><strong>{!result.wind_effect.length ? "Wind is off or zero" : push < 0.005 ? (rho < 1e-5 ? "Air too thin" : "Hardly at all") : `${push.toFixed(2)} m/s² towards ${compass(Math.atan2(pe, pn) * DEG)}`}</strong></div>
        {drift && <div><span>Landing moved</span><strong className="drift">{metres(drift.distance_m)} {compass(drift.bearing_deg)}</strong></div>}
      </section>}
      <button type="button" className="t-more" aria-expanded={full} onClick={() => setFull(!full)}>{full ? "Show less" : "Show everything"}</button>
      {full && GROUPS.map(([key, name]) => {
        const list = Object.entries(result.channels).filter(([c, d]) => d.group === key && tr.ch[c]);
        return list.length > 0 && <section key={key}><h4>{name}</h4><dl className="all">{list.map(([c, d]) => <div key={c} title={d.note}><dt>{d.label}</dt><dd>{quantity(v(c), unit(d.unit))}</dd></div>)}</dl></section>;
      })}
      {full && <p className="t-note">Point at a value to see what it means. {tr.rotation ? "" : "This object is flown as a point, so it has no attitude."}</p>}
    </>
  );
}

export function HistoryTelemetry({ data, t, onOpen }: { data: HistoryCase; t: number; onOpen: (id: string) => void }) {
  const [full, setFull] = useState(false);
  const last = data.records.filter((r) => r.phase === "flight" && r.t_s !== null && r.t_s <= t + 1e-6)
    .sort((a, b) => a.t_s! - b.t_s!).at(-1);
  const seg = segmentAt(data, t), v = caseSpeed(data, t), clock = data.orbit ? elapsed : tplus;
  const pts = data.paths[0].points;
  const end = pts[pts.length - 1].t_s;
  const within = t <= end + 1e-6;
  const [i, f] = locate(pts.map((p) => p.t_s), t);
  const on = f < 1e-3 || f > 1 - 1e-3;
  const g = caseGeo(data, t);
  const basis = pts[f > 0.5 ? i + 1 : i].alt_basis;
  return (
    <>
      <p className="t-name">{data.name}</p>
      <p className="t-clock">{data.time_style === "UTC" ? clockUtc(data.epoch_utc, t) : clock(t)}</p>
      {data.time_style === "T+" && <p className="t-sub">{clockUtc(data.epoch_utc, t)}</p>}
      {last ? (
        <button type="button" className="t-event" onClick={() => onOpen(last.id)}>{last.title}<span>{last.time_text}</span></button>
      ) : <p className="t-sub">No documented event yet</p>}
      <button type="button" className="t-more" aria-expanded={full} onClick={() => setFull(!full)}>{full ? "Show less" : "Show position"}</button>
      {full && <>
      <h4>{seg ? "Calculated place in orbit" : within ? (on ? "Published path point" : "Between path points") : "Last path point"}</h4>
      <dl>
        <div><dt>Latitude</dt><dd>{lat(g.latitude * DEG, 2)}</dd></div>
        <div><dt>Longitude</dt><dd>{lon(g.longitude * DEG, 2)}</dd></div>
        <div><dt>Height</dt><dd>{data.orbit ? metres(Math.max(0, g.height)) : feet(g.height)}</dd></div>
        {seg && v !== null && <div><dt>Speed in orbit</dt><dd>{speed(v)}</dd></div>}
        {seg && <div><dt>Published orbit</dt><dd>{Math.round(seg.perigee_m / 1000)} to {Math.round(seg.apogee_m / 1000)} km</dd></div>}
      </dl>
      <p className="t-note">{seg ? `${seg.label}. The place along the orbit is calculated, not recorded.` : !within ? data.end_of_path_note
        : !on ? "Interpolated between source points, not recorded."
        : basis === "illustrative" ? "Illustrative. No position is published for this part." : basis === "interpolated" ? "Position read from the source figure. The height is interpolated." : "Read from the source."}</p>
      </>}
      {!full && within && !seg && basis === "illustrative" && <p className="t-note">Illustrative. No position is published for this part.</p>}
      {!full && !on && within && !seg && basis !== "illustrative" && <p className="t-note">Between source points, not recorded.</p>}
      {!full && seg && <p className="t-note">The place along the orbit is calculated, not recorded.</p>}
      {!full && !within && <p className="t-note">{data.end_of_path_note}</p>}
    </>
  );
}

