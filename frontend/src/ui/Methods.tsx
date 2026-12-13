import { useEffect, useState } from "react";
import { getReference, getVerification, runChecks } from "../api";
import { metres, number, quantity } from "../format";
import { Modal } from "./Glass";
import type { Checks, Reference, Scenario, SimResult, Verification } from "../types";

type Tab = "method" | "checks" | "sources";

/** How the numbers are made, how they were checked, and where the inputs come from. */
export function Methods({ result, scenario, checks, onChecks, onClose }: { result: SimResult | null; scenario: Scenario; checks: Checks | null; onChecks: (c: Checks) => void; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>("method");
  const [ref, setRef] = useState<Reference | null>(null);
  const [ver, setVer] = useState<Verification | null>(null);
  const [busy, setBusy] = useState<"" | "checks" | "verify">("");
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { getReference().then(setRef).catch((e: Error) => setProblem(e.message)); }, []);
  const go = async <T,>(which: "checks" | "verify", call: () => Promise<T>, done: (x: T) => void) => {
    setBusy(which); setProblem(null);
    try { done(await call()); } catch (e) { setProblem((e as Error).message); } finally { setBusy(""); }
  };
  return (
    <Modal label="Methods, checks and sources" onClose={onClose}>
      <header className="modal-head">
        <div className="segmented small" role="group" aria-label="Section">
          {([["method", "Method"], ["checks", "Solver checks"], ["sources", "Sources"]] as [Tab, string][]).map(([k, n]) => <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)}>{n}</button>)}
        </div>
      </header>
      <div className="modal-body sheet-body">
        {problem && <p className="error" role="alert">{problem}</p>}
        {tab === "method" && <Method r={result} n={ref?.numerics ?? null} />}
        {tab === "checks" && <>
          <h2>Solver checks</h2>
          <p>These checks test the equations and the numbers. They do not show that your inputs are right.</p>
          <h3>Your flight</h3>
          <p>Repeats this flight at finer and coarser step tolerances, and with each part of the physics switched off.</p>
          <button type="button" className="quiet" disabled={!!busy} onClick={() => void go("checks", () => runChecks(scenario), onChecks)}>{busy === "checks" ? "Checking…" : "Check this flight"}</button>
          {checks && <FlightChecks c={checks} />}
          <h3>Reference cases</h3>
          <p>Flies NASA's published check cases and several problems with exact answers.</p>
          <button type="button" className="quiet" disabled={!!busy} onClick={() => void go("verify", getVerification, setVer)}>{busy === "verify" ? "Running…" : "Run the reference cases"}</button>
          {ver && <Reports v={ver} />}
        </>}
        {tab === "sources" && <>
          <h2>Sources</h2>
          {ref ? <><p>Read on {ref.accessed}. Each entry says what is used, where it is valid, and what was checked.</p>
            {ref.sources.map((s) => (
              <article key={s.id} className="src"><h3>{s.url ? <a href={s.url} target="_blank" rel="noreferrer">{s.title}</a> : s.title}</h3><p className="kind">{s.publisher}</p><p>{s.use}</p>
                <dl><div><dt>Version</dt><dd>{s.version}</dd></div><div><dt>Units</dt><dd>{s.units}</dd></div><div><dt>Valid for</dt><dd>{s.valid}</dd></div><div><dt>Uncertainty</dt><dd>{s.uncertainty}</dd></div><div><dt>Checked</dt><dd>{s.checked}</dd></div></dl></article>
            ))}</> : !problem && <p>Loading…</p>}
        </>}
      </div>
    </Modal>
  );
}

function Method({ r, n }: { r: SimResult | null; n: Reference["numerics"] | null }) {
  return (
    <>
      <h2>Method</h2>
      {r && <>
        <h3>Model used for each object</h3>
        <table><thead><tr><th>Object</th><th>Model</th><th>Note</th></tr></thead><tbody>{r.fidelity.map((f) => <tr key={f.track}><th scope="row">{r.tracks.find((t) => t.id === f.track)?.label ?? f.track}</th><td>{f.model}</td><td>{f.note}</td></tr>)}</tbody></table>
        <h3>Assumptions in this flight</h3>
        <ul>{r.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
        {r.estimates.length > 0 && <><h3>Values the app estimated</h3><ul>{r.estimates.map((a) => <li key={a}>{a}</li>)}</ul></>}
      </>}
      {n && <>
        <h3>Frames and signs</h3><ul>{n.frames.map((x) => <li key={x}>{x}</li>)}</ul>
        <h3>Rotation</h3><p>{n.rotation}</p>
        <h3>Nose heating</h3><p>{n.thermal}</p>
        <h3>Integration</h3><p>{n.method}</p><p>{n.tolerances}</p><p>{n.steps}</p>
        <h3>Events</h3><ul>{n.events.map((x) => <li key={x}>{x}</li>)}</ul>
      </>}
      {r && <>
        <h3>This run</h3>
        <dl className="run-facts">
          <div><dt>Steps</dt><dd>{number(r.numerics.accepted)} accepted, {number(r.numerics.rejected)} repeated smaller</dd></div>
          <div><dt>Values</dt><dd>{r.numerics.finite ? "All finite" : "Some values are not finite"}</dd></div>
          <div><dt>Quaternion length</dt><dd>Within {number(r.numerics.quaternion_error)} of 1</dd></div>
          <div><dt>Lowest mass</dt><dd>{quantity(r.numerics.lowest_mass_kg, "kg")}</dd></div>
        </dl>
        <h3>What each value means</h3>
        <dl className="glossary">{Object.entries(r.channels).map(([k, c]) => <div key={k}><dt>{c.label}{c.unit && <span className="unit"> {c.unit}</span>}</dt><dd>{c.note}</dd></div>)}</dl>
      </>}
    </>
  );
}

function FlightChecks({ c }: { c: Checks }) {
  const worst = (s: Record<string, number | null> | null) => { const v = Object.values(s ?? {}).filter((x): x is number => x !== null); return v.length ? Math.max(...v) : null; };
  const name = (s: Record<string, number | null> | null) => { const m = worst(s); const k = Object.entries(s ?? {}).find(([, v]) => v === m)?.[0]; return c.tracks.find((t) => t.id === k)?.label ?? ""; };
  return (
    <>
      <table><caption>How far landing points move from a run at tolerance {number(c.reference_rtol)}</caption><thead><tr><th>Relative tolerance</th><th>Steps</th><th>Largest shift</th></tr></thead>
        <tbody>{c.tolerances.map((t) => <tr key={t.rtol}><th scope="row">{number(t.rtol)}{t.rtol === c.used_rtol ? " (used)" : ""}</th><td>{number(t.steps)}</td><td>{worst(t.shift_m) === null ? "No landing" : `${number(worst(t.shift_m)!)} m`}</td></tr>)}</tbody></table>
      <table><caption>Effect of switching off one part of the physics</caption><thead><tr><th>Switched off</th><th>Largest landing shift</th><th>What changes</th></tr></thead>
        <tbody>{c.effects.map((e) => <tr key={e.key}><th scope="row">{e.label}</th><td>{!e.on ? "Already off" : e.error ?? (worst(e.shift_m) === null ? "No landing to compare" : `${metres(worst(e.shift_m)!)}${worst(e.shift_m)! > 1 ? `, ${name(e.shift_m)}` : ""}`)}</td><td>{e.note}</td></tr>)}</tbody></table>
    </>
  );
}

function Reports({ v }: { v: Verification }) {
  return (
    <>
      <table><caption>Problems with a known answer</caption><thead><tr><th>Check</th><th>Error</th><th>Limit</th><th>Result</th></tr></thead>
        <tbody>{v.closed_form.map((x) => <tr key={x.name}><th scope="row">{x.name}<span className="hint"> {x.note}</span></th><td>{number(x.error)}{x.relative ? "" : ` ${x.unit}`}</td><td>{number(x.limit)}</td><td className={x.passed ? "pass" : "fail"}>{x.passed ? "Pass" : "Fail"}</td></tr>)}</tbody></table>
      <p className="hint">NASA cases: the reference is the average of NASA's own tools. Where the difference is smaller than the spread between those tools, the solver cannot be told apart from them.</p>
      {v.cases.map((c) => (
        <details key={c.case} className="more"><summary>Case {c.case}, {c.title}<span>{verdict(c)}</span></summary>
          <p className="hint">{c.exercises} {number(c.duration_s)} s, {c.tools} NASA tools.</p>
          <table><thead><tr><th>Quantity</th><th>Largest difference</th><th>Spread between tools</th></tr></thead>
            <tbody>{Object.entries(c.quantities).map(([k, q]) => <tr key={k}><th scope="row">{k}</th><td>{number(q.difference)} {q.unit}</td><td>{number(q.reference_spread)} {q.unit}</td></tr>)}</tbody></table>
        </details>
      ))}
    </>
  );
}
const verdict = (c: Verification["cases"][number]) => {
  const q = Object.values(c.quantities), n = q.filter((x) => x.difference <= x.reference_spread).length;
  return `${n} of ${q.length} within the spread`;
};
