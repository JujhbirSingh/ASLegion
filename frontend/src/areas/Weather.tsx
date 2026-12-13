import { useEffect, useMemo, useRef, useState } from "react";
import { getForecastStatus, getPlan, getSite, normalise, type PlanQuery, startPlan, stopPlan } from "../api";
import { compass, metres, number, quantity, utc } from "../format";
import { listSaved } from "../scenario";
import { type FieldMeta, type FillId, RAMPS, WIND_KEY } from "../scene/MapLayers";
import { useShell, useStep } from "../shell";
import type { ForecastStatus, Period, PlanState, Scenario, SiteWeather, Surface } from "../types";
import { errorMap } from "../ui/fields";
import { DropSelect, MapKey, SidePanel, Explain } from "../ui/Glass";
import { GlobeControls } from "../ui/GlobeControls";
import { LineChart } from "../ui/LineChart";
import { type TimeMark, WorldTimeline } from "../ui/WorldTimeline";
import { CheckList } from "../weather/CheckList";
import { LimitFields } from "../weather/LimitFields";
import { RATINGS, useLimits } from "../weather/limits";
import { ago, fromZone, iso, store, toZone, zoned } from "../world";

const FILLS: FillId[] = ["cloud", "rain", "reflectivity", "cape", "gust", "visibility", "temp2m", "wind", "temperature"];
const AT_HEIGHT: FillId[] = ["wind", "temperature"];
/** Round heights of common pressure levels in the standard atmosphere, for the menu only. Arrows use the mean height from the forecast. */
const standardHeight = (hpa: number) => { const p = hpa * 100; return p > 22632 ? (288.15 / 0.0065) * (1 - (p / 101325) ** 0.190263) : p > 5474.9 ? 11000 + 6341.62 * Math.log(22632 / p) : 20000 + 216650 * ((p / 5474.9) ** (-0.0292712) - 1); };
interface View { fill: FillId | null; level: number; wind: "10m" | "level" | null; lift: boolean }
const HOUR = 3600000;

type Tab = "here" | "air" | "plan";
const TABS: { id: Tab; name: string; hint: string }[] = [{ id: "here", name: "Forecast", hint: "The weather at the chosen place" }, { id: "air", name: "Air above", hint: "Wind, temperature and density by height" }, { id: "plan", name: "Launch times", hint: "Compare launch times with your limits" }];

export function Weather({ active }: { active: boolean }) {
  const s = useShell(), { world, scene, place } = s;
  const [status, setStatus] = useState<ForecastStatus | null>(null), [problem, setProblem] = useState<string | null>(null);
  const [view, setView] = useState<View>(() => store.get("weather.view", { fill: "cloud", level: 250, wind: "10m", lift: false }));
  const [drawn, setDrawn] = useState<{ fill: FieldMeta | null; wind: FieldMeta | null; error: string | null } | null>(null), [loading, setLoading] = useState(false);
  const [site, setSite] = useState<SiteWeather | null>(null), [siteProblem, setSiteProblem] = useState<string | null>(null);
  const [limits, setLimits] = useLimits();
  const [chosen, setChosen] = useState<Period | null>(null), [periods, setPeriods] = useState<Period[]>([]);
  const t = useStep(world, 3 * HOUR), [tab, setTab] = useState<Tab>("here"), { setTrouble } = s;

  useEffect(() => {
    const load = () => getForecastStatus().then((x) => { setStatus(x); setProblem(null); }).catch((e: Error) => setProblem(e.message));
    void load();
    const id = setInterval(load, 20 * 60000);
    return () => clearInterval(id);
  }, []);
  const first = status ? Date.parse(status.first_utc) : 0, last = status ? Date.parse(status.last_utc) : 0, covered = !!status && t >= first && t <= last;
  const set = (p: Partial<View>) => { const v = { ...view, ...p }; setView(v); store.set("weather.view", v); };

  // ---------- map
  const time = iso(t), show = s.layers.weather && covered;
  useEffect(() => {
    const w = scene.current?.weather;
    if (!w) return;
    w.stretch = view.lift ? 20 : 1;
    setLoading(show && !!(view.fill || view.wind));
    void w.set(show ? { time, fill: view.fill, level: view.level, wind: view.wind === "level" ? view.level : view.wind } : null).then((r) => { if (r) { setDrawn(r); setLoading(false); } });
  }, [show, time, view, scene]);
  useEffect(() => { scene.current?.weather.setPaths(active ? chosen?.flight?.paths ?? null : null); }, [chosen, active, scene]);
  useEffect(() => {
    const step = status?.resolution_deg ?? 1;
    scene.current?.markCell(active && status ? { south: Math.floor(place.lat / step) * step, west: Math.floor(place.lon / step) * step, step } : null);
    return () => scene.current?.markCell(null);
  }, [active, place.lat, place.lon, status, scene]);
  useEffect(() => setTrouble("weather", problem ?? drawn?.error ?? (status && !covered ? "No forecast for this time." : null)), [problem, drawn, status, covered, setTrouble]);
  s.handlers.current.weather = { ground: (a, b) => s.placeAt(a, b) };

  // ---------- this place
  useEffect(() => {
    if (!covered || !active) return;
    let on = true;
    const id = setTimeout(() => getSite(place.lat, place.lon, time, limits.storm_dbz).then((x) => { if (on) { setSite(x); setSiteProblem(null); } }).catch((e: Error) => { if (on) { setSite(null); setSiteProblem(e.message); } }), 500);
    return () => { on = false; clearTimeout(id); };
  }, [covered, active, place.lat, place.lon, time, limits.storm_dbz]);

  const marks = useMemo<TimeMark[]>(() => {
    if (periods.length) return periods.map((p) => ({ t: Date.parse(p.valid_time_utc), kind: "forecast", label: `Forecast hour, ${RATINGS[p.rating][1].toLowerCase()}`, onClick: () => { world.seek(Date.parse(p.valid_time_utc)); setChosen(p); } }));
    const out: TimeMark[] = [];
    if (status) for (let v = first; v <= last; v += 3 * HOUR) out.push({ t: v, kind: "forecast", label: "Forecast hour" });
    return out;
  }, [status, first, last, periods, world]);

  if (!active) return null;
  return (
    <>
      <SidePanel label="Weather Planning" tabs={TABS} value={tab} onTab={setTab}
        foot={<>
          <p className="t-clock">{zoned(t, place.zone)}</p>
          <p className="t-name">{place.name}</p>
          {covered && site ? <dl>{surfaceRows(site.surface).filter(([a]) => ["Wind", "Cloud", "Temperature"].includes(a)).map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl> : <p className="t-status">{status && !covered ? "Outside the forecast" : siteProblem ?? "Loading the forecast…"}</p>}
        </>}>
        <div className="scroll">
          {problem && <p className="error" role="alert">{problem}</p>}
          {status && !covered && <div className="review-box"><p>No forecast for this time. It runs from {utc(status.first_utc)} to {utc(status.last_utc)}.</p><button type="button" className="quiet" onClick={() => world.present()}>Go to now</button></div>}
          {tab === "here" && <section>
            <div className="head-row"><h2>{place.name}</h2><button type="button" className="quiet" onClick={() => s.setPicking({ text: "Click the globe to choose a place.", use: s.placeAt })}>Pick a place</button></div>
            <p className="hint">Or click the globe. Times: {place.zone?.replace(/_/g, " ") ?? "UTC"}.</p>
          </section>}
          {tab !== "plan" && covered && (site ? (tab === "here" ? <Conditions site={site} zone={place.zone} /> : <Profile site={site} />) : <p className="hint" role="status">{siteProblem ?? "Loading the forecast…"}</p>)}
          {/* A comparison keeps running while another tab is open. */}
          <div hidden={tab !== "plan"}><Planner status={status} limits={limits} setLimits={setLimits} chosen={chosen} onChoose={(p) => { setChosen(p); if (p) world.seek(Date.parse(p.valid_time_utc)); }} onPeriods={setPeriods} /></div>
          <button type="button" className={tab === "plan" ? "quiet full" : "primary full"} onClick={() => s.openRocket({ site: { place, time: iso(Math.round((chosen ? Date.parse(chosen.valid_time_utc) : world.now()) / 60000) * 60000).slice(0, 19) + "Z" } })}>Launch from here in Rocket Lab</button>
          <p className="hint">For planning only, not a weather or safety clearance.</p>
        </div>
      </SidePanel>
      <GlobeControls follow={null}>
        <DropSelect label="Shading" value={view.fill ?? ""} onChange={(v) => set({ fill: (v || null) as FillId | null })}><option value="">No shading</option>{FILLS.map((f) => <option key={f} value={f}>{RAMPS[f].label}</option>)}</DropSelect>
        <DropSelect label="Wind arrows" value={view.wind ?? ""} onChange={(v) => set({ wind: (v || null) as View["wind"] })}><option value="">No wind arrows</option><option value="10m">Wind 10 m above ground</option><option value="level">Wind at the chosen height</option></DropSelect>
        {(view.wind === "level" || (view.fill && AT_HEIGHT.includes(view.fill))) && status && <DropSelect label="Height" value={view.level} onChange={(v) => set({ level: +v })}>{status.levels_hpa.map((l) => <option key={l} value={l}>{l} hPa, about {metres(Math.round(standardHeight(l) / 100) * 100)}</option>)}</DropSelect>}
      </GlobeControls>
      {show && (view.fill || view.wind) && <MapKey>
        {view.wind === "level" && <label><input type="checkbox" checked={view.lift} onChange={(e) => set({ lift: e.target.checked })} />Draw heights 20 times larger</label>}
        {loading && <p className="small" role="status">Loading the layer…</p>}
        {drawn?.error && <p className="small" role="alert">{drawn.error}</p>}
        {view.fill && drawn?.fill && <Ramp id={view.fill} />}
        {view.wind && drawn?.wind && <div className="wind-scale">{WIND_KEY.map((k) => <span key={k.text}><svg width="20" height="8" aria-hidden="true"><path d="M1 4h13M11 1l6 3-6 3" stroke={k.colour} strokeWidth="2" fill="none" /></svg>{k.text}</span>)}</div>}
        {(drawn?.fill ?? drawn?.wind) && <p className="small">{(drawn!.fill ?? drawn!.wind)!.model}, started {utc((drawn!.fill ?? drawn!.wind)!.cycle_utc)}. Valid for {zoned(Date.parse((drawn!.fill ?? drawn!.wind)!.valid_time_utc), place.zone)}, every {(drawn!.fill ?? drawn!.wind)!.resolution_deg}°.{view.wind === "level" && drawn?.wind ? ` Arrows sit at the mean height of this level, ${metres(drawn.wind.mean_height_m ?? 0)}${view.lift ? ", drawn 20 times higher" : ""}.` : ""}{drawn?.wind ? " Arrows show direction and relative speed, not distance." : ""}</p>}
      </MapKey>}
      <WorldTimeline marks={marks} span={48} note={periods.length ? undefined : "Marks show forecast hours"} />
    </>
  );
}

function Ramp({ id }: { id: FillId }) {
  const r = RAMPS[id], lo = r.stops[0][0], hi = r.stops[r.stops.length - 1][0];
  return (
    <div className="ramp" title={r.note}>
      <i style={{ background: `linear-gradient(90deg, ${r.stops.map(([v, c]) => `${c} ${((v - lo) / (hi - lo)) * 100}%`).join(", ")})` }} />
      <div>{[r.stops[0], r.stops[Math.floor(r.stops.length / 2)], r.stops[r.stops.length - 1]].map(([v]) => <span key={v}>{v}</span>)}<span>{r.unit}</span></div>
      <p className="small">{r.note}</p>
    </div>
  );
}

const or = (v: number | null, f: (v: number) => string) => (v === null ? "Not in this forecast" : f(v));
function surfaceRows(x: Surface): [string, string][] {
  return [
    ["Wind", or(x.wind_mps, (v) => `${number(v)} m/s from ${compass(x.wind_from_deg ?? 0)}${x.wind_sigma_mps !== null ? `, ± ${number(x.wind_sigma_mps)}` : ""}`)], ["Gusts", or(x.gust_mps, (v) => `${number(v)} m/s`)], ["Precipitation", or(x.rain_mm_h, (v) => (v < 0.05 ? "None" : `${number(v)} mm/h`))], ["Cloud", or(x.cloud_percent, (v) => `${Math.round(v)} %`)],
    ["Visibility", or(x.visibility_m, metres)], ["Storms", !x.storm_known ? "Not in this forecast" : x.storm_km === null ? "None within range" : `Nearest ${number(x.storm_km)} km away`], ["Storm energy", or(x.cape_j_kg, (v) => `${number(v)} J/kg`)],
    ["Temperature", or(x.temperature_k, (v) => `${number(v - 273.15)} °C`)], ["Pressure", or(x.pressure_pa, (v) => `${number(v / 100)} hPa`)],
  ];
}
function Conditions({ site, zone }: { site: SiteWeather; zone: string | null }) {
  const i = site.info, age = Date.now() - Date.parse(i.cycle_utc);
  return (
    <section>
      <h3>Forecast for {zoned(Date.parse(i.valid_time_utc), zone)}</h3>
      <dl className="confirm">{surfaceRows(site.surface).map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>
      <details className="more"><summary>About this forecast<span>{ago(age)} old</span></summary><dl className="confirm">
        <div><dt>Model</dt><dd>{i.model}</dd></div><div><dt>Run started</dt><dd>{utc(i.cycle_utc)}</dd></div><div><dt>Lead time</dt><dd>{i.lead_h} h</dd></div><div><dt>Fetched</dt><dd>{utc(i.fetched_at_utc)} from {i.archive}</dd></div>
        <div><dt>Detail</dt><dd>{i.resolution_deg}° grid, every {i.step_h} h. Smaller features are not resolved.</dd></div><div><dt>Heights</dt><dd>{i.levels} levels up to {i.top_hpa} hPa</dd></div>
        <div><dt>Spread</dt><dd>{i.ensemble_spread ? "From the GEFS ensemble" : "Not available for this time"}</dd></div><div><dt>Missing</dt><dd>{i.missing.length ? i.missing.join(", ") : "Nothing"}</dd></div>
      </dl></details>
    </section>
  );
}

const PROFILES = { wind: "Wind", temperature: "Temperature", pressure: "Pressure", density: "Density" } as const;
function Profile({ site }: { site: SiteWeather }) {
  const [q, setQ] = useState<keyof typeof PROFILES>("wind"), p = site.profile, h = p.altitude_m.map((v) => v / 1000), sp = p.wind_u_mps.map((u, i) => Math.hypot(u, p.wind_v_mps[i]));
  const near = (list: number[], v: number) => list.reduce((b, x, i) => (Math.abs(x - v) < Math.abs(list[b] - v) ? i : b), 0);
  const rows = [0.5, 1.5, 3, 5.5, 9, 12, 16, 20, 30].filter((v) => v <= h[h.length - 1]).map((v) => near(h, v)).filter((v, i, a) => a.indexOf(v) === i);
  const A = "#b89a00", B = "#a7adb0", spread = site.spread;
  return (
    <section>
      <div className="head-row"><h3>Air above this place</h3></div>
      <div className="segmented small" role="group" aria-label="Quantity">{(Object.keys(PROFILES) as (keyof typeof PROFILES)[]).map((k) => <button key={k} type="button" aria-pressed={k === q} onClick={() => setQ(k)}>{PROFILES[k]}</button>)}</div>
      {q === "wind" && <LineChart upright title="Wind speed" xLabel="km" unit="m/s" x={h} zero series={[{ name: "Forecast", colour: A, y: sp }, ...(spread ? [{ name: "Ensemble spread", colour: B, dash: "4 3", y: h.map((v) => spread.wind_mps[near(spread.altitude_m, v * 1000)] ?? null) }] : [])]} />}
      {q === "temperature" && <LineChart upright title="Temperature" xLabel="km" unit="°C" x={h} series={[{ name: "Forecast", colour: A, y: p.temperature_k.map((v) => v - 273.15) }, { name: "Standard atmosphere", colour: B, dash: "4 3", y: site.standard.temperature_k.map((v) => v - 273.15) }]} />}
      {q === "pressure" && <LineChart upright title="Pressure" xLabel="km" unit="hPa" x={h} zero series={[{ name: "Forecast", colour: A, y: p.pressure_pa.map((v) => v / 100) }, { name: "Standard atmosphere", colour: B, dash: "4 3", y: site.standard.pressure_pa.map((v) => v / 100) }]} />}
      {q === "density" && <LineChart upright title="Density" xLabel="km" unit="kg/m³" x={h} zero series={[{ name: "Forecast", colour: A, y: p.density_kg_m3 }, { name: "Standard atmosphere", colour: B, dash: "4 3", y: site.standard.density_kg_m3 }]} />}
      <details className="more"><summary>Wind by height</summary><table><thead><tr><th>Height</th><th>Wind</th><th>From</th></tr></thead><tbody>{rows.map((i) => <tr key={i}><td>{number(h[i])} km</td><td>{number(sp[i])} m/s</td><td>{compass((Math.atan2(-p.wind_u_mps[i], -p.wind_v_mps[i]) * 180) / Math.PI)}</td></tr>)}</tbody></table></details>
    </section>
  );
}

// ---------- planner

/** Whether a rocket's own launch site is somewhere else than the chosen place. */
const away = (r: Scenario, p: { lat: number; lon: number }) => Math.abs(r.launch.latitude_deg - p.lat) > 0.01 || Math.abs(r.launch.longitude_deg - p.lon) > 0.01;

function Planner({ status, limits, setLimits, chosen, onChoose, onPeriods }: { status: ForecastStatus | null; limits: PlanQuery["limits"]; setLimits: (l: PlanQuery["limits"]) => void; chosen: Period | null; onChoose: (p: Period | null) => void; onPeriods: (p: Period[]) => void }) {
  const s = useShell(), { place } = s;
  const [from, setFrom] = useState(() => Math.ceil(Date.now() / (3 * HOUR)) * 3 * HOUR), [hours, setHours] = useState(24), [step, setStep] = useState(3);
  const [rocket, setRocket] = useState(""), [flown, setFlown] = useState<Scenario | null>(null), [job, setJob] = useState<{ id: string; state: PlanState; key: string } | null>(null), [problem, setProblem] = useState<string | null>(null);
  const turn = useRef(0), open = s.rocket.current.scenario, saved = listSaved();
  const key = JSON.stringify([place.lat, place.lon, from, hours, step, limits, rocket]);
  const to = from + hours * HOUR, late = status && to > Date.parse(status.last_utc);

  const pick = (v: string) => {
    setRocket(v);
    setFlown(null);
    if (!v) return;
    const x = v === "open" ? open : saved.find((r) => `s${r.name}` === v)?.scenario;
    if (x) void normalise(x).then(setFlown).catch((e: Error) => setProblem(e.message));
  };
  const go = async () => {
    const n = ++turn.current;
    setProblem(null); onChoose(null); onPeriods([]);
    if (job?.state.status === "running") void stopPlan(job.id).catch(() => undefined);
    try {
      const { id } = await startPlan({ latitude_deg: place.lat, longitude_deg: place.lon, start_utc: iso(from), end_utc: iso(Math.min(to, status ? Date.parse(status.last_utc) : to)), step_h: step, limits, scenario: flown && (away(flown, place) ? { ...flown, launch: { ...flown.launch, latitude_deg: place.lat, longitude_deg: place.lon, altitude_m: place.altitude ?? 0 }, landing_height_m: place.altitude ?? 0 } : flown) });
      const poll = async () => {
        if (n !== turn.current) return;
        const state = await getPlan(id);
        if (n !== turn.current) return;
        setJob({ id, state, key });
        onPeriods(state.periods);
        if (state.status === "running") setTimeout(() => void poll().catch((e: Error) => setProblem(e.message)), 900);
        else { const best = state.periods.find((p) => p.rating === "favourable") ?? state.periods.find((p) => p.rating === "caution"); if (best) onChoose(best); }
      };
      await poll();
    } catch (e) { const x = e as Error & { fields?: never[] }; setProblem([x.message, ...errorMap(x.fields ?? []).values()].join(" ")); }
  };
  useEffect(() => () => { turn.current++; }, []);
  const list = job?.state.periods ?? [];
  return (
    <section className="planner">
      <h3>Compare launch times</h3>
      <div className="grid2">
        <div className="field"><label htmlFor="p-from">From</label><input id="p-from" type="datetime-local" value={toZone(from, place.zone)} onChange={(e) => { const v = fromZone(e.target.value, place.zone); if (Number.isFinite(v)) setFrom(v); }} /></div>
        <div className="field"><label htmlFor="p-for">Look ahead</label><select id="p-for" value={hours} onChange={(e) => setHours(+e.target.value)}>{[12, 24, 48, 72, 120].map((h) => <option key={h} value={h}>{h < 48 ? `${h} hours` : `${h / 24} days`}</option>)}</select></div>
        <div className="field"><label htmlFor="p-step">Check every</label><select id="p-step" value={step} onChange={(e) => setStep(+e.target.value)}>{[3, 6, 12].map((h) => <option key={h} value={h}>{h} hours</option>)}</select></div>
        <div className="field"><label htmlFor="p-rocket">Fly a rocket</label><select id="p-rocket" value={rocket} onChange={(e) => pick(e.target.value)}><option value="">No, weather only</option>{open && <option value="open">{open.name}, open in Rocket Lab</option>}{saved.map((r) => <option key={r.name} value={`s${r.name}`}>{r.name}</option>)}</select></div>
      </div>
      {flown && away(flown, place) && <p className="hint">Flown from {place.name}, {place.altitude === null ? "at 0 m, ground height unknown" : `at ${metres(place.altitude)}`}. <button type="button" className="link" onClick={() => s.placeAt(flown.launch.latitude_deg, flown.launch.longitude_deg, `Launch site of ${flown.name}`)}>Use its own launch site</button></p>}
      <details className="more"><summary>Your limits</summary><p className="hint">Example values, not rules. Empty means not checked.</p><LimitFields value={limits} onChange={setLimits} flight={!!rocket} /></details>
      {late && <p className="hint">The forecast ends {utc(status.last_utc)}, so the search stops there.</p>}
      {job?.state.status === "running" ? <div role="status"><progress max={job.state.total} value={job.state.done} /><p className="hint">{job.state.done} of {job.state.total} times checked <button type="button" className="link" onClick={() => void stopPlan(job.id)}>Stop</button></p></div>
        : <button type="button" className="primary full" disabled={!status || from > Date.parse(status.last_utc) || (!!rocket && !flown)} onClick={() => void go()}>Compare these times</button>}
      {(problem || job?.state.error) && <p className="error" role="alert">{problem ?? job?.state.error}</p>}
      {list.length > 0 && job!.key !== key && <p className="warn">Something changed since this comparison. Run it again.</p>}
      {job?.state.status === "done" && list.length > 0 && !list.some((p) => p.rating === "favourable" || p.rating === "caution") && <p className="result-note caution">No time fits all your limits. Open one to see why.</p>}
      {list.length > 0 && <ol className="periods">{list.map((p) => {
        const on = chosen?.valid_time_utc === p.valid_time_utc;
        return (
          <li key={p.valid_time_utc} className={`${p.rating}${on ? " on" : ""}`}>
            <button type="button" aria-expanded={on} onClick={() => onChoose(on ? null : p)}><i aria-hidden="true">{RATINGS[p.rating][0]}</i><strong>{zoned(Date.parse(p.valid_time_utc), place.zone)}</strong><span>{RATINGS[p.rating][1]}</span><small>{p.error ?? why(p)}</small></button>
            {on && <PeriodDetail p={p} zone={place.zone} />}
          </li>
        );
      })}</ol>}
    </section>
  );
}

/** Names the conditions behind a rating, with their values. */
function why(p: Period) {
  for (const [state, lead] of [["exceeded", "Outside the limit"], ["caution", "Close to the limit"], ["unknown", "No data"]] as const) {
    const hit = p.checks.filter((c) => c.state === state);
    if (hit.length) return `${lead}: ${hit.slice(0, 3).map((c) => c.label[0].toLowerCase() + c.label.slice(1) + (c.value === null ? "" : ` ${number(c.value)} ${c.unit}`)).join(", ")}${hit.length > 3 ? ` and ${hit.length - 3} more` : ""}.`;
  }
  return "Every checked value is inside its limit.";
}

function PeriodDetail({ p, zone }: { p: Period; zone: string | null }) {
  const { scene } = useShell();
  return (
    <div className="period">
      {!!p.change?.length && <p><strong>Compared with the time before:</strong> {p.change.join(" ")}</p>}
      {p.error ? <p className="warn">{p.error}</p> : <CheckList checks={p.checks} rating={p.rating} />}
      {p.flight_problem && <p className="warn">{p.flight_problem}</p>}
      {p.flight && <>
        <h4>Along the flight</h4>
        <p>It reaches {metres(p.flight.apogee_m)}. {p.flight.strongest && `The strongest wind, ${number(p.flight.strongest.wind_mps)} m/s, meets ${p.flight.strongest.object} at ${metres(p.flight.strongest.altitude_m)}, ${number(p.flight.strongest.t_s)} s after T+0.`}</p>
        <table><thead><tr><th>Lands</th><th>Wind moves it</th><th>Wind there</th></tr></thead><tbody>{p.flight.landings.map((l) => <tr key={l.id}><th scope="row">{l.label}</th><td>{l.drift_m === null ? "Unknown" : metres(l.drift_m)}</td><td>{l.surface.wind_mps === null ? "No data" : `${number(l.surface.wind_mps)} m/s`}</td></tr>)}</tbody></table>
        <p className="hint">Paths on the globe are coloured by wind speed. <button type="button" className="link" onClick={() => scene.current?.flyToPaths(p.flight!.paths)}>Look at the paths</button></p>
        {p.flight.warnings.map((w) => <p key={w} className="hint">{w}</p>)}
      </>}
      {p.info && <Explain label="Forecast source">{p.info.model}, started {utc(p.info.cycle_utc)}, valid for {zoned(Date.parse(p.info.valid_time_utc), zone)}, fetched {utc(p.info.fetched_at_utc)}.</Explain>}
      {p.surface && <details className="more"><summary>All surface values</summary><dl className="confirm">{surfaceRows(p.surface).map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}{p.aloft && <div><dt>Strongest aloft</dt><dd>{number(p.aloft.wind_mps)} m/s at {quantity(p.aloft.altitude_m, "m")}</dd></div>}</dl></details>}
    </div>
  );
}
