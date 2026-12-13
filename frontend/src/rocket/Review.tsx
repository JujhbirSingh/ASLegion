import { useEffect, useMemo, useRef, useState } from "react";
import { Explain } from "../ui/Glass";
import { getComparison, getFixes, getPeriod, getReadiness, getSensitivity } from "../api";
import { mass, metres, number, quantity, speed, utc } from "../format";
import { read } from "../scenario";
import type { Comparison, Figures, Fix, Period, Readiness, Sensitivity, SimResult } from "../types";
import { type Errors, Num, originKey, useForm } from "../ui/fields";
import { LineChart } from "../ui/LineChart";
import { CheckList } from "../weather/CheckList";
import { LimitFields } from "../weather/LimitFields";
import { useLimits } from "../weather/limits";
import type { StepId } from "./Setup";

const MARK = { ok: "✓", caution: "!", no_go: "×", unknown: "?" } as const;
const WORD = { ok: "Passed", caution: "Caution", no_go: "No-go", unknown: "Unknown" } as const;
const stepOf = (k: string): StepId => (k.includes(".motor") ? 6 : k.includes(".separation") ? 3 : k.startsWith("vehicle") ? 4 : /latitude|longitude|time_utc|weather|landing_height/.test(k) ? 8 : 7);
const ORIGIN = { entered: "Entered by you", measured: "Measured", imported: "Imported from a file", default: "Starting value or sourced default", example: "From the example", estimated: "Estimated by the app", unknown: "Unknown" } as const;

/** Plain statements about whether the rocket can fly, each with the numbers behind it. */
export function Review({ result, errors, problem, busy, onStep, onSelect, onFly }: { result: SimResult | null; errors: Errors; problem: string | null; busy: boolean; onStep: (s: StepId) => void; onSelect: (id: string | null) => void; onFly: () => void }) {
  const f = useForm(), sc = f.sc;
  const [ready, setReady] = useState<Readiness | null>(null), [sens, setSens] = useState<Sensitivity["rows"] | null>(null), [failed, setFailed] = useState<string | null>(null);
  const [fixes, setFixes] = useState<Fix[] | string | null>(null), [undo, setUndo] = useState<typeof sc | null>(null), [cmp, setCmp] = useState<Comparison | string | null>(null);
  // `result` changes exactly when a valid flight was calculated for the current values.
  useEffect(() => {
    setReady(null); setSens(null); setFixes(null); setCmp(null); setFailed(null);
    if (!result) return;
    const ctl = new AbortController();
    getReadiness(sc, ctl.signal).then((r) => {
      setReady(r);
      if (r.figures.apogee_m !== null) void getSensitivity(sc).then((x) => { if (!ctl.signal.aborted) setSens(x.rows); }).catch(() => undefined);
    }).catch((e: Error) => { if (e.name !== "AbortError") setFailed(e.message); });
    return () => ctl.abort();
  }, [result, sc.targets.altitude_m, sc.targets.speed_mps]);
  const offer = async () => { setFixes("Trying changes…"); try { const x = await getFixes(sc); setFixes(x.fixes.length ? x.fixes : "No single change that the app can suggest solves this. Look at the numbers above."); } catch (e) { setFixes((e as Error).message); } };
  const compare = async () => { setCmp("Flying it in RocketPy…"); try { setCmp(await getComparison(sc)); } catch (e) { setCmp((e as Error).message); } };
  const bad = ready?.checks.some((c) => c.state !== "ok" && c.state !== "unknown");

  return (
    <>
      <h2>Ready to fly?</h2>
      {!result && (busy ? <p className="lead">Calculating the flight…</p> : <Missing errors={errors} problem={problem} onStep={onStep} onSelect={onSelect} />)}
      {failed && <p className="error" role="alert">{failed}</p>}
      {ready && <>
        <p className={`verdict-line ${ready.verdict === "ready" && result?.warnings.length ? "caution" : ready.verdict}`}>{ready.verdict === "ready" && result?.warnings.length ? "It can fly, with points to look at." : ready.verdict === "ready" ? "The rocket can fly with these values. Weather is checked separately below." : ready.verdict === "caution" ? "It can fly, with points to look at." : "No-go under entered assumptions."}</p>
        {ready.figures.apogee_m !== null && <dl className="confirm"><div><dt>Highest point</dt><dd>{metres(ready.figures.apogee_m)}</dd></div><div><dt>Top speed</dt><dd>{speed(ready.figures.top_speed_mps ?? 0)}</dd></div><div><dt>Launch mass</dt><dd>{mass(ready.figures.launch_mass_kg ?? 0)}</dd></div></dl>}
        <section><h3>Thrust, mass and stability</h3>
          <ul className="checks">{ready.checks.map((c) => <li key={c.key} className={c.state}><i aria-hidden="true">{MARK[c.state]}</i><div><strong>{c.label}</strong><span className="sr">{WORD[c.state]}.</span><p>{c.text}</p>
            {(c.numbers.length > 0 || c.formula) && <details><summary>Show the numbers</summary>{c.formula && <p className="formula">{c.formula}</p>}<dl>{c.numbers.map((n) => <div key={n.label}><dt>{n.label}</dt><dd>{typeof n.value === "number" ? (n.unit === "N" ? quantity(n.value, "N") : `${number(n.value)} ${n.unit}`) : n.value ?? "Unknown"}</dd></div>)}</dl></details>}</div></li>)}</ul>
          {result?.warnings.map((w) => <p key={w} className="result-note caution">{w}</p>)}
          {bad && <button type="button" className="quiet" onClick={() => void offer()}>Fix this</button>}
          {typeof fixes === "string" ? <p className="hint" role="status">{fixes}</p> : fixes?.map((x) => <FixCard key={x.title} x={x} onUse={() => { setUndo(sc); f.change(x.scenario); }} />)}
          {undo && <p className="result-note" role="status">The change was applied. <button type="button" className="link" onClick={() => { f.change(undo); setUndo(null); }}>Undo</button></p>}
        </section>
      </>}
      <details className="more" open={sc.targets.altitude_m !== null || sc.targets.speed_mps !== null}><summary>Targets<span>{sc.targets.altitude_m === null && sc.targets.speed_mps === null ? "none set" : "checked above"}</span></summary><div className="grid2"><Num p="targets.altitude_m" label="Altitude to reach" unit="km" scale={1000} /><Num p="targets.speed_mps" label="Speed to reach" unit="m/s" /></div></details>
      {result && <WeatherCheck onStep={onStep} />}
      <Origins result={result} rows={sens} onStep={onStep} onSelect={onSelect} />
      {result && <section><h3>Second opinion</h3><Explain>RocketPy is an independent open-source simulator. It flies the rocket up to the first separation with the same inputs.</Explain>
        {cmp === null ? <button type="button" className="quiet" onClick={() => void compare()}>Compare with RocketPy</button> : typeof cmp === "string" ? <p className="hint" role="status">{cmp}</p> : <RocketPy c={cmp} />}</section>}
      <ul className="wip"><li aria-disabled="true"><strong>Aerodynamic analysis</strong><span className="badge small">Work in progress</span><span>Airflow around the real surface of the rocket is not calculated yet. Drag and lift come from simple shapes or from your own table.</span></li></ul>
      {ready && <p className="hint">{ready.statement}</p>}
      {result && <button type="button" className="primary full" onClick={onFly}>Run the simulation</button>}
    </>
  );
}

function Missing({ errors, problem, onStep, onSelect }: { errors: Errors; problem: string | null; onStep: (s: StepId) => void; onSelect: (id: string | null) => void }) {
  const { sc } = useForm(), list = [...errors];
  return (
    <section data-guide="review">
      <p className="verdict-line no_go">{list.length ? `${list.length} ${list.length === 1 ? "value is" : "values are"} still needed or wrong.` : problem ?? "The flight could not be calculated."}</p>
      <ul className="checks">{list.map(([k, text]) => {
        const i = Number(k.match(/^vehicle\.components\.(\d+)/)?.[1] ?? NaN), c = sc.vehicle.components[i], s = stepOf(k);
        return <li key={k} className="unknown"><i aria-hidden="true">?</i><div><strong>{c?.name ?? "Flight"}</strong><p>{text}</p><button type="button" className="link" onClick={() => { if (c) onSelect(c.id); onStep(s); }}>Go to step {s}</button></div></li>;
      })}</ul>
    </section>
  );
}

const FIGURES: [keyof Figures, string, (v: number) => string][] = [["twr", "Thrust to weight", number], ["launch_mass_kg", "Launch mass", mass], ["margin_cal", "Static margin, diameters", number], ["apogee_m", "Highest point", metres], ["top_speed_mps", "Top speed", speed]];
function FixCard({ x, onUse }: { x: Fix; onUse: () => void }) {
  const show = (f: Figures, k: keyof Figures, t: (v: number) => string) => { const v = f[k]; return typeof v === "number" ? t(v) : k === "apogee_m" || k === "top_speed_mps" ? "Does not fly" : "Unknown"; };
  return (
    <div className="review-box">
      <h4>{x.title}</h4><p>{x.why}</p>
      <ul className="why">{x.changes.map((c) => <li key={c.path}>{c.label}: {c.text}</li>)}</ul>
      <table><thead><tr><th /><th>Before</th><th>After</th></tr></thead><tbody>{FIGURES.map(([k, n, t]) => <tr key={k}><th scope="row">{n}</th><td>{show(x.before, k, t)}</td><td>{show(x.after, k, t)}</td></tr>)}</tbody></table>
      <button type="button" className="quiet" onClick={onUse}>Apply this change</button>
    </div>
  );
}

function WeatherCheck({ onStep }: { onStep: (s: StepId) => void }) {
  const { sc } = useForm(), [limits, setLimits] = useLimits(), [p, setP] = useState<Period | string | null>(null), turn = useRef(0);
  const l = sc.launch, forecast = !["standard", "bundled", "custom"].includes(sc.weather.source);
  useEffect(() => {
    setP(null);
    if (!l.time_utc || !forecast) return;
    const n = ++turn.current, id = setTimeout(() => { setP("Checking the forecast…"); getPeriod({ latitude_deg: l.latitude_deg, longitude_deg: l.longitude_deg, start_utc: l.time_utc!, end_utc: l.time_utc!, step_h: 3, limits, scenario: sc }).then((x) => { if (n === turn.current) setP(x); }).catch((e: Error) => { if (n === turn.current) setP(e.message); }); }, 900);
    return () => clearTimeout(id);
  }, [JSON.stringify(limits), l.time_utc, l.latitude_deg, l.longitude_deg, forecast, sc]);
  return (
    <section>
      <h3>Weather against your limits</h3>
      {!forecast ? <p className="hint">This flight uses {sc.weather.source === "custom" ? "your own wind values" : sc.weather.source === "standard" ? "standard air without wind" : "a made-up sample of weather"}, so there is no forecast to check. <button type="button" className="link" onClick={() => onStep(8)}>Choose a forecast</button></p>
        : !l.time_utc ? <p className="hint">Set a launch time in step 8 to check the forecast.</p>
        : typeof p === "string" || !p ? <p className="hint" role="status">{p ?? "Checking the forecast…"}</p>
        : <>{p.info && <p className="hint">{p.info.model}, started {utc(p.info.cycle_utc)}, valid for {utc(p.info.valid_time_utc)}.</p>}{p.error ? <p className="warn">{p.error}</p> : <CheckList checks={p.checks} rating={p.rating} />}{p.flight_problem && <p className="hint">{p.flight_problem}</p>}</>}
      <details className="more"><summary>Change the limits</summary><LimitFields value={limits} onChange={setLimits} flight /></details>
      <p className="hint">The starting limits are only an example. This is not a certified safety assessment.</p>
    </section>
  );
}

function Origins({ result, rows, onStep, onSelect }: { result: SimResult | null; rows: Sensitivity["rows"] | null; onStep: (s: StepId) => void; onSelect: (id: string | null) => void }) {
  const { sc } = useForm();
  const list = useMemo(() => (result?.readiness ?? []).map((r) => {
    const key = originKey(sc, r.path), tag = sc.origins[key];
    const fromMotor = r.path.endsWith(".material") && read(sc, `${r.path}.source`) && !tag;
    return { ...r, kind: (r.status === "given" ? tag ?? (fromMotor ? "default" : r.path === "weather.source" ? "imported" : r.path === "observations" ? "measured" : "entered") : r.status) as keyof typeof ORIGIN };
  }), [result, sc]);
  if (!result) return null;
  const counts = (Object.keys(ORIGIN) as (keyof typeof ORIGIN)[]).map((k) => [k, list.filter((r) => r.kind === k).length] as const).filter(([, n]) => n);
  return (
    <section>
      <h3>Where the values come from</h3>
      <ul className="plain">{counts.map(([k, n]) => <li key={k}><span>{ORIGIN[k]}</span><b>{n}</b></li>)}</ul>
      <details className="more"><summary>Every value</summary><table><tbody>{list.map((r) => <tr key={r.path}><th scope="row">{r.part === "Flight" ? r.label : `${r.part}: ${r.label.toLowerCase()}`}</th><td>{ORIGIN[r.kind]}{r.estimate ? ` (${r.estimate.toLowerCase()})` : ""}</td><td>{r.status !== "given" && <button type="button" className="link" onClick={() => { const i = r.path.match(/components\.(\d+)/); if (i) onSelect(sc.vehicle.components[+i[1]].id); onStep(stepOf(r.path)); }}>Add</button>}</td></tr>)}</tbody></table></details>
      <h4>What matters most</h4>
      {!rows ? <p className="hint">Working out which values move the landing points most…</p> : !rows.length ? <p className="hint">No value in use is marked as uncertain.</p> : <>
        <p className="hint">How far one typical error in each value moves a landing point.</p>
        <ul className="bars">{rows.filter((r) => r.shift_m === null || r.shift_m > 0).slice(0, 7).map((r) => <li key={r.key}><span>{r.label}<small> ±{number(r.spread)} {r.unit}, {r.basis}</small></span><span className="track"><i style={{ width: `${r.shift_m === null ? 100 : (r.shift_m / Math.max(1, ...rows.map((x) => x.shift_m ?? 0))) * 100}%` }} /></span><b>{r.shift_m === null ? "No liftoff" : metres(r.shift_m)}</b></li>)}</ul>
        {rows[0] && <p>Measuring <strong>{rows[0].measure}</strong> first would help most.</p>}</>}
    </section>
  );
}

function RocketPy({ c }: { c: Comparison }) {
  if (!c.available) return <><p>RocketPy cannot fly this rocket.</p><ul className="why">{c.reasons?.map((r) => <li key={r}>{r}</li>)}</ul></>;
  return (
    <>
      <p>RocketPy {c.version}, up to {c.until} at {number(c.until_s!)} s. The two flights end {metres(c.apart_m ?? 0)} apart.</p>
      <table><thead><tr><th /><th>Legion</th><th>RocketPy</th><th>Difference</th></tr></thead><tbody>{c.rows!.map((r) => <tr key={r.label}><th scope="row">{r.label}</th><td>{number(r.ours)} {r.unit}</td><td>{number(r.rocketpy)} {r.unit}</td><td>{number(Math.abs(r.difference))} {r.unit}</td></tr>)}</tbody></table>
      <LineChart title="Altitude" unit="km" xLabel="seconds after T+0" x={c.t!} zero series={[{ name: "Legion", colour: "#b89a00", y: c.altitude_ours!.map((v) => v / 1000) }, { name: "RocketPy", colour: "#4f93e6", dash: "5 4", y: c.altitude_rocketpy!.map((v) => v / 1000) }]} />
      {c.notes?.map((n) => <p key={n} className="hint">{n}</p>)}
      <Explain>Agreement shows that the two programs solve the same problem alike. It does not show that your inputs are right.</Explain>
    </>
  );
}

