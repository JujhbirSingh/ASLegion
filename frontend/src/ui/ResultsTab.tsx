import { compass, lat, lon, mass, metres, number, partColour, quantity, speed, tplus } from "../format";
import { Explain } from "./Glass";
import { partIndex, statusAt } from "../sampling";
import type { Job, LandingGroup, Scenario, SimResult, Track, UncertainInput, UncertainSetting } from "../types";
import { errorFor, NumberInput, Segmented, useForm } from "./fields";

const PEAKS: Record<string, [string, string]> = {
  alt_m: ["Highest point", "m"], speed: ["Top speed", "m/s"], mach: ["Top Mach number", ""], q_pa: ["Peak dynamic pressure", "Pa"], ax_g: ["Peak axial load", "g"], lat_g: ["Peak lateral load", "g"],
  heat_flux: ["Peak heat flux at the nose", "W/m²"], wall_k: ["Peak wall temperature at the nose", "K"],
};

export function ResultsTab({ result, t, selected, job, stale, cell, onCell, onSelect, onSeek, onRun, onStop, onShowMap, onTab }: {
  result: SimResult; t: number; selected: string | null; job: Job | null; stale: boolean; cell: { group: string; i: number } | null; onCell: (c: { group: string; i: number } | null) => void;
  onSelect: (id: string | null) => void; onSeek: (t: number) => void; onRun: () => void; onStop: () => void; onShowMap: () => void; onTab: (tab: "rocket" | "data") => void;
}) {
  const f = useForm();
  const e = job?.result ?? null;
  const main = result.tracks.filter((x) => x.kind !== "fragment");
  const frags = new Map<string, Track[]>();
  for (const x of result.tracks) if (x.kind === "fragment") frags.set(x.group, [...(frags.get(x.group) ?? []), x]);
  return (
    <>
      <Segmented label="Purpose" value={f.sc.mode} onChange={(m) => f.set("mode", m)} options={[{ value: "exploratory", label: "Exploratory" }, { value: "higher", label: "Higher confidence" }]} />
      {f.sc.mode === "higher" ? <Confidence result={result} sc={f.sc} onTab={onTab} /> : <Explain>Exploratory: missing values are estimated or left out, and every result is a scenario. Switch to Higher confidence to see what is still missing.</Explain>}
      {result.warnings.map((w) => <p key={w} className="warn">{w}</p>)}

      <section>
        <div className="head-row"><h3>Where things land</h3><button type="button" className="quiet" onClick={onShowMap}>Show all on the map</button></div>
        <Explain>A simulation estimates where objects could land. It does not locate or identify any physical object.</Explain>
        <ul className="cards">
          {main.map((tr) => <TrackCard key={tr.id} r={result} tr={tr} t={t} on={selected === tr.id} onSelect={onSelect} onSeek={onSeek} />)}
          {[...frags].map(([g, list]) => <FragmentCard key={g} r={result} list={list} on={list.some((x) => x.id === selected)} onSelect={onSelect} onSeek={onSeek} />)}
        </ul>
      </section>

      <section>
        <h3>Landing uncertainty</h3>
        <Explain>Runs the whole flight many times. Each run draws every input below from its range, then flies it through the same equations.</Explain>
        <div className="row end gap">
          <div className="field runs"><label htmlFor="runs">{f.sc.uncertainty.until_stable ? "At most" : "Flights"}</label><NumberInput id="runs" value={f.sc.uncertainty.runs} placeholder="400" onChange={(v) => f.set("uncertainty.runs", Math.round(v ?? 400))} /></div>
          <div className="field runs"><label htmlFor="seed">Seed</label><NumberInput id="seed" value={f.sc.uncertainty.seed} placeholder="1" onChange={(v) => f.set("uncertainty.seed", Math.round(v ?? 1))} /></div>
          {job?.status === "running" ? <button type="button" className="quiet grow" onClick={onStop}>Stop the runs</button> : <button type="button" className="primary grow" onClick={onRun}>{e ? "Run again" : "Run the uncertainty study"}</button>}
        </div>
        <div className="check gap"><input type="checkbox" id="settle" checked={f.sc.uncertainty.until_stable} onChange={(x) => f.set("uncertainty.until_stable", x.target.checked)} /><label htmlFor="settle">Stop once the landing areas stop changing</label></div>
        {errorFor(f.errors, "uncertainty") && <p className="error" role="alert">{errorFor(f.errors, "uncertainty")}</p>}
        {job?.status === "running" && <div className="gap" role="status"><progress max={job.total} value={job.done} /><p className="hint">{job.done} of {job.status === "running" && f.sc.uncertainty.until_stable ? "at most " : ""}{job.total} flights. The map updates as they arrive.</p></div>}
        {job?.status === "failed" && <p className="error" role="alert">{job.error}</p>}
        <Ranges inputs={result.uncertain_inputs} />
      </section>

      {e && (
        <section>
          <h3>{job?.status === "running" ? `After ${e.completed} flights` : `Result of ${e.completed} flights`}</h3>
          <p className={e.stable ? "result-note" : "result-note caution"}>{e.stable ? "The landing areas had stopped changing at the end." : "The landing areas were still changing. More flights would move them."}{e.history.length > 1 && e.history.at(-1)!.change !== null ? ` Last change: ${number(100 * e.history.at(-1)!.change!)} %.` : ""}</p>
          {stale && <p className="warn">The scenario has changed since these runs. Run them again.</p>}
          <p className={e.measured ? "result-note" : "result-note caution"}>{e.statement}</p>
          {e.failed > 0 && <p className="warn">{e.failed} runs could not be completed. {e.failure_reasons.join(" ")}</p>}
          {e.groups.map((g) => <GroupResult key={g.id} g={g} r={result} cell={cell?.group === g.id ? cell.i : null} onCell={(i) => onCell({ group: g.id, i })} on={result.tracks.some((x) => x.id === selected && (x.group === g.id || x.id === g.id))} onSelect={onSelect} />)}
          {(e.breakup_share > 0 || e.exceeded_share > 0 || e.aloft_share > 0) && <p className="hint">
            {e.breakup_share > 0 && `Breakup happens in ${pct(e.breakup_share)} of runs. `}{e.exceeded_share > 0 && `A load limit is passed in ${pct(e.exceeded_share)}. `}{e.aloft_share > 0 && `Something is still flying at the end in ${pct(e.aloft_share)}.`}</p>}
          {e.ranking.length > 0 && <>
            <h4>What to measure next</h4>
            {e.ranking[1] && e.ranking[0].share - e.ranking[1].share < 0.1
              ? <p>Measuring <strong>{e.ranking[0].measure}</strong> or <strong>{e.ranking[1].measure}</strong> would narrow the landing areas most. They account for about {pct(e.ranking[0].share)} and {pct(e.ranking[1].share)} of the spread, too close to rank.</p>
              : <p>Measuring <strong>{e.ranking[0].measure}</strong> would narrow the landing areas most. It accounts for about {pct(e.ranking[0].share)} of their spread.</p>}
            <ul className="bars">{e.ranking.slice(0, 6).map((x) => (
              <li key={x.key}><span>{x.label}</span><span className="track"><i style={{ width: `${(x.share / e.ranking[0].share) * 100}%` }} /></span><b>{pct(x.share)}</b></li>
            ))}</ul>
          </>}
          <p className="hint">Wind errors are alike over about {number(e.wind_correlation_m / 1000)} km of height, an assumption. One draw of wind, air density and drag model is shared by all parts in a run, so their errors stay linked. With {e.completed} runs, chance alone moves the sizes above by up to about {number(Math.ceil(200 / Math.sqrt(2 * e.completed)))} %. Seed {e.seed}.</p>
        </section>
      )}
    </>
  );
}

const pct = (v: number) => (v > 0 && v < 0.01 ? "under 1 %" : `${Math.round(v * 100)} %`);

function Confidence({ result, sc, onTab }: { result: SimResult; sc: Scenario; onTab: (t: "rocket" | "data") => void }) {
  const gaps = result.readiness.filter((r) => r.status !== "given" && !r.label.startsWith("Propellant") && r.path !== "observations");
  const need = gaps.filter((r) => r.required);
  const assumed = result.uncertain_inputs.map((u) => sc.uncertainty.inputs.find((x) => x.key === u.key) ?? u).filter((u) => u.enabled && u.basis === "assumed").length;
  const checks = sc.observations.filter((o) => o.use === "compare").length;
  const point = result.fidelity.filter((x) => !x.model.startsWith("Six"));
  const items: [boolean, string][] = [
    [!need.length, need.length ? `${need.length} basic values are missing.` : "Every basic value is given."],
    [!point.length, point.length ? `${point.length} objects are flown as points, without rotation.` : "Every object is flown with position and rotation."],
    [["open_meteo", "noaa_gfs"].includes(result.weather.source) && !result.weather.fallback || result.weather.source === "custom", ["open_meteo", "noaa_gfs"].includes(result.weather.source) && !result.weather.fallback ? "Weather is a forecast for this time and place." : result.weather.source === "custom" ? "Weather is your own." : "Weather is not for this time and place."],
    [checks > 0, checks ? `${checks} measurements are kept for checking.` : "No measurement is kept for checking the result."],
    [assumed === 0, assumed ? `${assumed} input ranges are assumptions, not measurements.` : "Every input range is measured or fitted."],
  ];
  const ok = items.every(([x]) => x);
  return (
    <div className="confidence">
      <p><strong>{ok ? "The inputs support a higher-confidence reading." : "Not yet a higher-confidence result."}</strong></p>
      <ul>{items.map(([good, text]) => <li key={text} className={good ? "yes" : "no"}>{text}</li>)}</ul>
      {gaps.length > 0 && <details><summary>{gaps.length} values are estimated or unknown</summary><ul className="gaps">{gaps.map((g) => <li key={g.path}><strong>{g.part === "Flight" ? g.label : `${g.part}, ${g.label.toLowerCase()}`}</strong> {g.estimate ? `Estimated: ${g.estimate.toLowerCase()}. ` : "Unknown. "}{g.effect}</li>)}</ul></details>}
      <div className="row"><button type="button" className="quiet" onClick={() => onTab("rocket")}>Complete the rocket</button><button type="button" className="quiet" onClick={() => onTab("data")}>Add measurements</button></div>
    </div>
  );
}

function TrackCard({ r, tr, t, on, onSelect, onSeek }: { r: SimResult; tr: Track; t: number; on: boolean; onSelect: (id: string | null) => void; onSeek: (t: number) => void }) {
  const i = partIndex(r, tr), hit = tr.impact;
  const wind = r.wind_effect.find((w) => w.track === tr.id)?.shift;
  const model = r.fidelity.find((x) => x.track === tr.id);
  const colour = i === null ? "#fff" : partColour(i);
  return (
    <li className={on ? "card on" : "card"} style={{ "--stage": i === null ? "#ffffff" : colour } as never}>
      <button type="button" className="card-head" aria-expanded={on} onClick={() => onSelect(on ? null : tr.id)}>
        <span className="swatch" style={{ background: colour }}>{i === null ? "V" : i + 1}</span><span className="name">{tr.label}</span>
        <span className="figures">{statusAt(r, tr.id, t)}</span>
      </button>
      <p className="verdict">{tr.state.label}</p>
      <dl>
        {hit ? <>
          <div><dt>Lands at</dt><dd>{lat(hit.latitude_deg)}, {lon(hit.longitude_deg)}</dd></div>
          <div><dt>Distance</dt><dd>{metres(hit.range_m)} from the start</dd></div>
          <div><dt>Arrives</dt><dd>{tplus(hit.t_s)} at {speed(hit.speed_mps)}</dd></div>
          {wind && <div><dt>Wind moved it</dt><dd>{metres(wind.distance_m)} {compass(wind.bearing_deg)}</dd></div>}
        </> : <div><dt>Ends</dt><dd>{tr.end === "breakup" ? `Broken up at ${tplus(tr.end_s)}` : `No landing, stopped by ${tr.end}`}</dd></div>}
      </dl>
      {on && <>
        {hit && <dl>
          <div><dt>Mass</dt><dd>{mass(hit.mass_kg)}</dd></div>
          <div><dt>Down, across</dt><dd>{speed(Math.abs(hit.vertical_mps))}, {speed(hit.horizontal_mps)} towards {compass(hit.course_deg)}</dd></div>
          <div><dt>Impact energy</dt><dd>{number(hit.energy_j / 1e6)} MJ</dd></div>
          <div><dt>Attitude</dt><dd>{hit.pitch_deg === null ? "Not calculated for a point mass" : `pitch ${number(hit.pitch_deg)}°, heading ${number(hit.yaw_deg!)}°, turning ${number(hit.spin_dps!)} °/s`}</dd></div>
        </dl>}
        <h4>Why this label</h4><ul className="why">{tr.state.why.map((w) => <li key={w}>{w}</li>)}{tr.state.notes.map((w) => <li key={w}>{w}</li>)}</ul>
        <h4>What controls it</h4><p>{tr.state.controls.join(", ")}.</p>
        <h4>Peaks</h4>
        <dl>{Object.entries(tr.state.peak).filter(([k, v]) => PEAKS[k] && (k !== "heat_flux" || v.value > 0) && (k !== "wall_k" || tr.ch.wall_k)).map(([k, v]) => <div key={k}><dt>{PEAKS[k][0]}</dt><dd><button type="button" className="link" onClick={() => onSeek(v.t_s)}>{quantity(v.value, PEAKS[k][1])}</button>, {tplus(v.t_s, 0)}</dd></div>)}</dl>
        {model && <p className="hint">{model.model}. {model.note}</p>}
        <div className="row"><button type="button" className="quiet" onClick={() => onSeek(tr.start_s)}>Go to its start</button><button type="button" className="quiet" onClick={() => onSeek(tr.end_s)}>Go to its end</button></div>
      </>}
    </li>
  );
}

function FragmentCard({ r, list, on, onSelect, onSeek }: { r: SimResult; list: Track[]; on: boolean; onSelect: (id: string | null) => void; onSeek: (t: number) => void }) {
  const i = partIndex(r, list[0]);
  const hits = list.filter((x) => x.impact).map((x) => x.impact!);
  const range = (v: number[]) => [Math.min(...v), Math.max(...v)];
  const d = range(hits.map((h) => h.range_m)), s = range(hits.map((h) => h.speed_mps));
  const stands = list.reduce((n, x) => n + (x.fragment?.represents ?? 1), 0);
  return (
    <li className={on ? "card on" : "card"} style={{ "--stage": partColour(i ?? 99) } as never}>
      <button type="button" className="card-head" onClick={() => onSelect(on ? null : list[0].id)}>
        <span className="swatch" style={{ background: partColour(i ?? 99) }}>{(i ?? 0) + 1}</span><span className="name">{list[0].label.replace(/ \d+$/, "")}</span>
        <span className="figures">{list.length} flown{Math.round(stands) > list.length ? `, standing for ${Math.round(stands)}` : ""}</span>
      </button>
      <p className="verdict">{list[0].state.label}</p>
      {hits.length > 0 && <dl>
        <div><dt>Distance</dt><dd>{metres(d[0])} to {metres(d[1])} from the start</dd></div>
        <div><dt>Landing speed</dt><dd>{speed(s[0])} to {speed(s[1])}</dd></div>
      </dl>}
      {on && <><ul className="why">{list[0].state.why.map((w) => <li key={w}>{w}</li>)}</ul><button type="button" className="quiet" onClick={() => onSeek(list[0].start_s)}>Go to the breakup</button></>}
    </li>
  );
}

function GroupResult({ g, r, on, cell, onCell, onSelect }: { g: LandingGroup; r: SimResult; on: boolean; cell: number | null; onCell: (i: number) => void; onSelect: (id: string | null) => void }) {
  const tr = r.tracks.find((x) => x.group === g.id || x.id === g.id);
  const i = tr ? partIndex(r, tr) : null;
  const top = g.influence.inputs.slice(0, 4);
  return (
    <details className="group-result" open={on}>
      <summary onClick={() => tr && onSelect(tr.id)}>
        <span className="swatch sm" style={{ background: i === null ? "#fff" : partColour(i) }}>{i === null ? "V" : i + 1}</span>{g.label}
        <span>{number(g.spread_km.major)} × {number(g.spread_km.minor)} km</span>
      </summary>
      <p className="hint">Two standard deviations along and across, long axis towards {number(g.spread_km.bearing_deg)}°. Centre of the runs: {lat(g.median[0], 3)}, {lon(g.median[1], 3)}. {g.runs} runs.</p>
      {g.grid && <table><caption>Fullest cells, each {number(g.grid.size_m >= 1000 ? g.grid.size_m / 1000 : g.grid.size_m)} {g.grid.size_m >= 1000 ? "km" : "m"} across. {g.grid.cells.length} cells hold at least one landing.</caption><tbody>{g.grid.cells.map((c, i) => ({ c, i })).sort((a, b) => b.c.share - a.c.share).slice(0, 4).map(({ c, i }) => <tr key={i} className={cell === i ? "on" : undefined}><th scope="row"><button type="button" className="link" onClick={() => onCell(i)}>{lat((c.ring[0][0] + c.ring[2][0]) / 2, 3)}, {lon((c.ring[0][1] + c.ring[2][1]) / 2, 3)}</button></th><td>{pct(c.share)}</td></tr>)}</tbody></table>}
      <p className="hint">Landing speed {speed(g.speed_mps.p5)} to {speed(g.speed_mps.p95)} in the middle 90 % of runs.</p>
      {top.length > 0 && <table><caption>What moves this area</caption><thead><tr><th>Input, change</th><th>Moves it</th><th>Share</th></tr></thead>
        <tbody>{top.map((x) => <tr key={x.key}><th scope="row">{x.label}{x.key === "wind" ? "" : `, +${number(x.spread)} ${x.unit}`}</th><td>{number(x.shift_km)} km{x.east_km !== null && x.north_km !== null ? ` ${compass((Math.atan2(x.east_km, x.north_km) * 180) / Math.PI)}` : ""}</td><td>{pct(x.share)}</td></tr>)}</tbody></table>}
      {g.influence.r2 < 0.7 && <p className="hint">These shares explain only {pct(g.influence.r2)} of the spread. The rest comes from tumbling or inputs acting together.</p>}
    </details>
  );
}

const BASIS: [UncertainSetting["basis"], string][] = [["assumed", "Assumed"], ["measured", "Measured"], ["fitted", "Fitted"], ["forecast", "Forecast spread"]];

/** Ranges in use. Only rows the user changes are stored in the scenario. */
function Ranges({ inputs }: { inputs: UncertainInput[] }) {
  const f = useForm();
  const own = f.sc.uncertainty.inputs;
  const set = (u: UncertainInput, patch: Partial<UncertainSetting>) => {
    const now = own.find((x) => x.key === u.key) ?? { key: u.key, enabled: u.enabled, distribution: u.distribution, spread: u.spread, basis: u.basis };
    f.set("uncertainty.inputs", [...own.filter((x) => x.key !== u.key), { ...now, ...patch }]);
  };
  return (
    <details className="more">
      <summary>Input ranges<span>{inputs.filter((u) => (own.find((x) => x.key === u.key) ?? u).enabled).length} in use</span></summary>
      <Explain>The starting ranges are assumptions, chosen to be plausible for a typical flight. Replace them with your own and mark them as measured. A normal range is one standard deviation. An even range is the furthest value either way.</Explain>
      <div className="table-scroll"><table className="edit ranges">
        <thead><tr><th>Input</th><th>±</th><th>Shape</th><th>Basis</th></tr></thead>
        <tbody>{inputs.map((u) => {
          const x = own.find((o) => o.key === u.key) ?? u;
          return (
            <tr key={u.key} className={x.enabled ? undefined : "off"}>
              <th scope="row"><label><input type="checkbox" checked={x.enabled} onChange={(e) => set(u, { enabled: e.target.checked })} />{u.label}<span className="unit"> {u.unit}</span></label></th>
              <td><NumberInput label={`${u.label}, range`} value={x.spread} placeholder="0" onChange={(v) => set(u, { spread: Math.max(0, v ?? 0) })} /></td>
              <td><select aria-label={`${u.label}, shape`} value={x.distribution} onChange={(e) => set(u, { distribution: e.target.value as never })}><option value="normal">Normal</option><option value="uniform">Even</option></select></td>
              <td><select aria-label={`${u.label}, basis`} value={x.basis} onChange={(e) => set(u, { basis: e.target.value as never })}>{BASIS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></td>
            </tr>
          );
        })}</tbody>
      </table></div>
      {own.length > 0 && <button type="button" className="quiet" onClick={() => f.set("uncertainty.inputs", [])}>Restore the starting ranges</button>}
    </details>
  );
}
