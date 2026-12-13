import { useState } from "react";
import { getDrift } from "../api";
import { compass, lat, lon, mass, metres, number, partColour, quantity, speed, tplus, utc } from "../format";
import { partIndex } from "../sampling";
import { Icon } from "./Glass";
import type { LandingView } from "../scene/SimLayer";
import type { Drift, Ensemble, Job, LandingCell, LandingGroup, SimResult } from "../types";

const pct = (v: number) => (v > 0 && v < 0.01 ? "under 1 %" : `${(v * 100).toFixed(v < 0.1 ? 1 : 0)} %`);
const low = (t: string) => t[0].toLowerCase() + t.slice(1);
const own = (r: SimResult, id: string) => r.tracks.find((x) => x.group === id || x.id === id);

/** Legend and switches for the landing areas on the map. */
export function LandingKey({ result, ensemble, job, on, view, onView, onRun, onOn }: { result: SimResult; ensemble: Ensemble | null; job: Job | null; on: boolean; view: LandingView; onView: (v: LandingView) => void; onRun: () => void; onOn: () => void }) {
  if (!on) return <button type="button" className="link" onClick={onOn}>Show them on the map</button>;
  const running = job?.status === "running";
  if (!ensemble) return running ? <LandingProgress job={job} /> : <><p className="small">{job?.status === "failed" ? job.error : "Not worked out for this flight yet."}</p><button type="button" className="link" onClick={onRun}>Work them out</button></>;
  return (
    <>
      {running && <LandingProgress job={job} />}
      <div className="cell-scale" role="img" aria-label="Deeper red means more simulated landings"><span>fewer</span>{[0.16, 0.36, 0.56, 0.78].map((a) => <i key={a} style={{ background: `rgb(230 25 55 / ${a})` }} />)}<span>most landings</span></div>
      <label><input type="checkbox" checked={view.paths} onChange={(e) => onView({ ...view, paths: e.target.checked })} />Every simulated path</label>
      {ensemble.groups.length > 1 && <div className="cell-filter" role="group" aria-label="Objects shown">{ensemble.groups.map((g) => {
        const tr = own(result, g.id), i = tr ? partIndex(result, tr) : null, shown = !view.hidden.includes(g.id);
        return <button key={g.id} type="button" aria-pressed={shown} title={g.label} onClick={() => onView({ ...view, cell: null, hidden: shown ? [...view.hidden, g.id] : view.hidden.filter((x) => x !== g.id) })}><i style={{ background: i === null ? "#fff" : partColour(i) }}>{i === null ? "V" : i + 1}</i>{g.label}</button>;
      })}</div>}
      <p className="small">{ensemble.completed} flights. {running ? "Still settling." : ensemble.stable ? "Settled." : "Not settled, so more flights would change it."}{ensemble.measured ? "" : " Scenarios, not a probability."}</p>
    </>
  );
}
function LandingProgress({ job }: { job: Job }) {
  return <div className="landing-progress" role="status"><span className="bar-track"><i style={{ width: `${(100 * job.done) / Math.max(1, job.total)}%` }} /></span><p className="small">{job.done} of at most {job.total} flights</p></div>;
}

/** The main result of a flight: where its parts could come down. */
export function LandingCard({ ensemble, job, stale, on, onOn, onShow, onRun }: { ensemble: Ensemble | null; job: Job | null; stale: boolean; on: boolean; onOn: (v: boolean) => void; onShow: () => void; onRun: () => void }) {
  const running = job?.status === "running" && !stale;
  return (
    <section className={running ? "landing-card running" : "landing-card"} aria-label="Possible landing areas">
      <header><span className="landing-mark" aria-hidden="true"><Icon name="landing" /></span><h3>Where could it land?</h3><input type="checkbox" role="switch" className="switch" aria-label="Show possible landing areas" checked={on} onChange={(e) => onOn(e.target.checked)} /></header>
      {running ? <LandingProgress job={job} /> : <p>{ensemble ? `${ensemble.completed} simulated flights show where each part could come down.` : job?.status === "failed" && !stale ? job.error : "Fly it many times to see where each part could come down."}</p>}
      {ensemble ? <button type="button" className="primary full" onClick={onShow}>See the landing areas</button> : !running && <button type="button" className="primary full" onClick={onRun}>Work out the landing areas</button>}
    </section>
  );
}

const MARINE_MINUTES = 30;

/** Everything known about one landing cell. Values come from the runs that ended in it. */
export function CellPanel({ result, ensemble, group, cell, launch, onSeek, onClose }: { result: SimResult; ensemble: Ensemble; group: LandingGroup; cell: LandingCell; launch: string | null; onSeek: (t: number) => void; onClose: () => void }) {
  const [drift, setDrift] = useState<Drift | string | null>(null), [minutes, setMinutes] = useState(MARINE_MINUTES);
  const tr = own(result, group.id), hit = tr?.impact, ring = cell.ring;
  const la = ring.reduce((s, p) => s + p[0], 0) / ring.length, lo = ring.reduce((s, p) => s + p[1], 0) / ring.length;
  const when = launch && cell.t_s !== null ? new Date(Date.parse(launch) + cell.t_s * 1000).toISOString() : null;
  const col = result.weather.columns.reduce((a, b) => (Math.hypot(b.info.lat_deg - la, b.info.lon_deg - lo) < Math.hypot(a.info.lat_deg - la, a.info.lon_deg - lo) ? b : a), result.weather.columns[0]);
  const i = col ? col.altitude_m.findIndex((h) => h >= 0) : -1, e = col?.wind_east[i] ?? 0, n = col?.wind_north[i] ?? 0;
  const mid = (a: number | null, u: string) => (a === null ? "Not available" : quantity(a, u));
  const row = (a: string, b: React.ReactNode) => <div><dt>{a}</dt><dd>{b}</dd></div>;
  return (
    <section className="telemetry cell glass" aria-label="Landing cell">
      <div className="head-row"><p className="t-name">{group.label}</p><button type="button" className="close" aria-label="Close" onClick={onClose}>×</button></div>
      <p className="t-status">{cell.n} of {group.runs} simulated landings, {pct(cell.share)}</p>
      <dl>
        {row("Cell", <>{lat(la, 3)}<br />{lon(lo, 3)}</>)}
        {row("Size", `${metres(group.grid!.size_m)} square`)}
        {row("Arrives", cell.t_s === null ? "Not available" : <button type="button" className="link" onClick={() => onSeek(cell.t_s!)}>{tplus(cell.t_s)}</button>)}
        {when && row("Time", utc(when, true))}
        {row("Speed", cell.speed_mps === null ? "Not available" : speed(cell.speed_mps))}
        {row("Mass", cell.mass_kg === null ? "Not available" : mass(cell.mass_kg))}
        {row("Pitch", cell.pitch_deg === null ? "Point mass" : mid(cell.pitch_deg, "°"))}
        {row("Spin", cell.spin_dps === null ? "Point mass" : mid(cell.spin_dps, "°/s"))}
      </dl>
      <p className="t-note">Median values of the runs that ended here.</p>
      {tr && <section><h4>Air and state in the baseline flight</h4><dl>
        {row("Heating", tr.state.label)}
        {hit && row("Mach", hit.mach.toFixed(2))}
        {col && i >= 0 && row("Wind at ground", Math.hypot(e, n) < 0.5 ? "Calm" : `${Math.hypot(e, n).toFixed(1)} m/s to ${compass((Math.atan2(e, n) * 180) / Math.PI)}`)}
        {col && i >= 0 && row("Air", `${number(col.temperature_k[i] - 273.15)} °C, ${quantity(col.pressure_pa[i], "Pa")}`)}
        {row("Weather", result.weather.model_name)}
      </dl></section>}
      <section><h4>Why runs end here</h4>
        {cell.why.length ? <ul className="why">{cell.why.map((w) => <li key={w.label}>{w.label}{w.direction ? ` ${w.direction > 0 ? "higher" : "lower"} than entered` : " differs from the entered value"}</li>)}</ul> : <p>No single input stands out in this cell.</p>}
        {group.influence.inputs[0] && <p className="t-note">Over all runs, {low(group.influence.inputs[0].label)} moves this object most, about {number(group.influence.inputs[0].shift_km)} km.</p>}
      </section>
      <section><h4>If it lands on water and floats</h4>
        {drift && typeof drift === "object" ? <>
          <label className="drift-time">After {minutes} minutes<input type="range" min="5" max={MARINE_MINUTES} step="5" value={minutes} onChange={(x) => setMinutes(+x.target.value)} /></label>
          <p>The surface current of {number(drift.speed_mps)} m/s would carry it {metres(drift.speed_mps * minutes * 60)} towards {compass(drift.towards_deg)}.</p>
          <p className="t-note">A separate estimate from {drift.source}, for {utc(drift.valid_time_utc)}. It leaves out wind on the object, waves and sinking, and it does not move the red cells.</p>
        </> : <>
          {typeof drift === "string" && <p>{drift}</p>}
          {when ? drift === null && <button type="button" className="link" onClick={() => { setDrift("Looking up the current…"); getDrift(la, lo, when).then(setDrift).catch((x: Error) => setDrift(x.message)); }}>Estimate the first {MARINE_MINUTES} minutes of drift</button> : <p>Needs a launch date and time.</p>}
        </>}
      </section>
      <p className="t-note">White paths are runs that ended in this cell. {ensemble.measured ? "" : "The input ranges are partly assumed, so this is a share of scenarios, not a probability."}</p>
    </section>
  );
}
