import { useState } from "react";
import { Explain } from "./Glass";
import { runFit } from "../api";
import { number, tplus } from "../format";
import type { FitResult, Observation, Quantity, Scenario, SimResult } from "../types";
import { errorFor, NumberInput, useForm } from "./fields";

export const QUANTITIES: Record<Quantity, [string, string]> = {
  altitude: ["Altitude", "m"], speed: ["Speed over ground", "m/s"], vertical_speed: ["Climb rate", "m/s"], north_speed: ["Velocity north", "m/s"], east_speed: ["Velocity east", "m/s"],
  acceleration: ["Accelerometer reading", "m/s²"], latitude: ["Latitude", "°"], longitude: ["Longitude", "°"], mass: ["Mass", "kg"], pitch: ["Pitch", "°"], yaw: ["Heading", "°"],
  angular_rate: ["Rotation rate", "°/s"], dynamic_pressure: ["Dynamic pressure", "Pa"], mach: ["Mach number", ""],
};

export function DataTab({ result, onSeek, onFitted }: { result: SimResult | null; onSeek: (t: number) => void; onFitted: (s: Scenario) => void }) {
  const f = useForm();
  const rows = f.sc.observations;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [fit, setFit] = useState<FitResult | null>(null);
  const [version, setVersion] = useState(0);
  const write = (o: Observation[]) => { setFit(null); f.set("observations", o); };
  const set = (i: number, patch: Partial<Observation>) => write(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const parts = f.sc.vehicle.components;
  const inputs = (result?.uncertain_inputs ?? []).filter((u) => !["wind", "tipoff", "misalign"].includes(u.key.split(":")[0]));
  const go = async () => {
    setBusy(true); setProblem(null); setFit(null);
    try { setFit(await runFit(f.sc)); } catch (e) { setProblem((e as Error).message + fieldText(e)); } finally { setBusy(false); }
  };
  return (
    <>
      <p className="lead">Enter anything you measured, at any time. The app compares it with the flight and can adjust the inputs you choose until they agree.</p>
      <section>
        <h3>Measurements</h3>
        {rows.length > 0 && (
          <div className="obs">{rows.map((o, i) => {
            const c = result?.comparison.find((x) => x.index === i);
            const bad = errorFor(f.errors, `observations.${i}`);
            return (
              <fieldset key={`${version}-${i}`} className={bad ? "obs-row bad" : "obs-row"}>
                <label>Time, s<NumberInput value={o.t_s} placeholder="0" onChange={(v) => set(i, { t_s: v ?? 0 })} /></label>
                <label>Object<select value={o.track} onChange={(e) => set(i, { track: e.target.value })}><option value="vehicle">Rocket</option>{parts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
                <label className="two">Quantity<select value={o.quantity} onChange={(e) => set(i, { quantity: e.target.value as Quantity })}>{(Object.keys(QUANTITIES) as Quantity[]).map((q) => <option key={q} value={q}>{QUANTITIES[q][0]}{QUANTITIES[q][1] && `, ${QUANTITIES[q][1]}`}</option>)}</select></label>
                <label>Value<NumberInput value={o.value} placeholder="0" onChange={(v) => set(i, { value: v ?? 0 })} /></label>
                <label>Error, ±<NumberInput value={o.sigma} placeholder="Assumed" onChange={(v) => set(i, { sigma: v })} /></label>
                <label>Use<select value={o.use} onChange={(e) => set(i, { use: e.target.value as "fit" | "compare" })}><option value="fit">To fit</option><option value="compare">To check only</option></select></label>
                <button type="button" className="quiet low" onClick={() => { setVersion(version + 1); write(rows.filter((_, j) => j !== i)); }}>Remove</button>
                {bad ? <p className="error">{bad}</p> : c && <p className="hint">
                  {c.simulated === null ? "Not available in this flight at that time." : <><button type="button" className="link" onClick={() => onSeek(c.t_s)}>Simulated {number(c.simulated)}</button>, {number(Math.abs(c.residual!))} {c.unit} {c.residual! > 0 ? "above" : "below"} the simulation, {number(Math.abs(c.normalised!))} times its error{c.sigma_assumed ? `, assumed ±${number(c.sigma)}` : ""}</>}
                </p>}
              </fieldset>
            );
          })}</div>
        )}
        <div className="row gap">
          <button type="button" className="quiet" onClick={() => write([...rows, { t_s: rows.at(-1)?.t_s ?? 0, track: "vehicle", quantity: "altitude", value: 0, sigma: null, use: "fit", source: "" }])}>Add a measurement</button>
          <label className="quiet file">Load a CSV file<input type="file" accept=".csv,text/csv,text/plain" onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            const got = parseCsv(await file.text(), parts.map((p) => p.id));
            if (typeof got === "string") setProblem(got); else { setProblem(null); setVersion(version + 1); write([...rows, ...got].slice(0, 500)); }
          }} /></label>
        </div>
        <Explain>CSV columns: time_s, quantity, value, then optionally sigma, object, use. Quantities are written like vertical_speed.</Explain>
      </section>
      <section>
        <h3>Fit the flight to the measurements</h3>
        {!rows.some((r) => r.use === "fit") ? <p className="hint">Add at least one measurement marked “To fit”.</p> : <>
          <p className="hint">Choose what may change. Fewer choices give a clearer answer.</p>
          <ul className="fit-list">{inputs.map((u) => (
            <li key={u.key} className="check"><input type="checkbox" id={`fit-${u.key}`} checked={f.sc.fit.includes(u.key)} onChange={(e) => f.set("fit", e.target.checked ? [...f.sc.fit, u.key] : f.sc.fit.filter((k) => k !== u.key))} /><label htmlFor={`fit-${u.key}`}>{u.label}</label></li>
          ))}</ul>
          <button type="button" className="primary full" disabled={busy || !f.sc.fit.length} onClick={() => void go()}>{busy ? "Fitting…" : "Fit the chosen inputs"}</button>
        </>}
        {Object.keys(f.sc.adjustments).length > 0 && <>
          <h4>Corrections in use</h4>
          <Explain>These inputs are estimated by the app, so a fit corrects them here instead of changing a value under Rocket. They come from your measurements and are not independently checked.</Explain>
          <ul className="fixes">{Object.entries(f.sc.adjustments).map(([k, v]) => {
            const u = result?.uncertain_inputs.find((x) => x.key === k);
            return <li key={k}><span>{u?.label ?? k}</span><b>{v > 0 ? "+" : "−"}{number(Math.abs(v))} {u?.unit ?? ""}</b><button type="button" className="link" onClick={() => f.set("adjustments", Object.fromEntries(Object.entries(f.sc.adjustments).filter(([x]) => x !== k)))}>Remove</button></li>;
          })}</ul>
        </>}
        {problem && <p className="error" role="alert">{problem}</p>}
        {fit && <FitReport fit={fit} onUse={() => onFitted(fit.scenario)} />}
      </section>
    </>
  );
}

const fieldText = (e: unknown) => { const x = (e as { fields?: { message: string }[] }).fields?.[0]?.message; return x ? ` ${x}` : ""; };

function FitReport({ fit, onUse }: { fit: FitResult; onUse: () => void }) {
  const name = (k: string) => fit.parameters.find((p) => p.key === k)?.label ?? k;
  return (
    <div className="fit">
      <div className="table-scroll"><table>
        <thead><tr><th>Estimated input</th><th>Change</th><th>Error</th><th>Set by</th></tr></thead>
        <tbody>{fit.parameters.map((p) => (
          <tr key={p.key}>
            <th scope="row">{p.label}</th><td className="nowrap">{p.change > 0 ? "+" : "−"}{number(Math.abs(p.change))} {p.unit}</td><td className="nowrap">± {number(p.standard_error)}</td>
            <td>{p.constrained ? [...new Set(p.observations.map((o) => `${QUANTITIES[o.quantity][0].toLowerCase()} at ${tplus(o.t_s, 0)}`))].slice(0, 3).join(", ") : "Not by these measurements. Its starting range remains."}</td>
          </tr>
        ))}</tbody>
      </table></div>
      {fit.correlated.map((c) => <p key={c.a + c.b} className="hint">{name(c.a)} and {name(c.b)} cannot be told apart well here (correlation {c.correlation.toFixed(2)}). Their separate values are weak.</p>)}
      <p className="hint">Typical miss, in multiples of the measurement error: {number(fit.rms_before ?? 0)} before, {number(fit.rms_after ?? 0)} after the fit.
        {fit.rms_check_after !== null ? ` On measurements kept for checking: ${number(fit.rms_check_before ?? 0)} before, ${number(fit.rms_check_after)} after.` : " No measurement was kept back for checking, so this agreement is not independent evidence."}</p>
      {!fit.converged && <p className="warn">The fit stopped before it settled. Treat it as unfinished.</p>}
      <p className="hint">{fit.note}</p>
      <button type="button" className="quiet" onClick={onUse}>Use these values in the scenario</button>
    </div>
  );
}

/** Returns rows, or a sentence that says what is wrong with the file. */
export function parseCsv(text: string, ids: string[]): Observation[] | string {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  if (!lines.length) return "The file is empty.";
  let cols = ["time_s", "quantity", "value", "sigma", "object", "use"];
  const split = (l: string) => l.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ""));
  if (!Number.isFinite(parseFloat(split(lines[0])[0]))) cols = split(lines.shift()!).map((c) => c.toLowerCase());
  for (const need of ["time_s", "quantity", "value"]) if (!cols.includes(need)) return `The file has no ${need} column.`;
  const out: Observation[] = [];
  for (const [n, l] of lines.entries()) {
    const c = split(l), get = (k: string) => (cols.includes(k) ? c[cols.indexOf(k)] ?? "" : "");
    const t = Number(get("time_s")), value = Number(get("value")), quantity = get("quantity").toLowerCase().replace(/ /g, "_") as Quantity;
    if (!Number.isFinite(t) || get("value") === "" || !Number.isFinite(value)) return `Data row ${n + 1}: the time and value must be numbers.`;
    if (!(quantity in QUANTITIES)) return `Data row ${n + 1}: “${get("quantity")}” is not a known quantity. Use one of ${Object.keys(QUANTITIES).join(", ")}.`;
    const track = get("object") || "vehicle";
    if (track !== "vehicle" && !ids.includes(track)) return `Data row ${n + 1}: no object called “${track}”. Use vehicle or ${ids.join(", ")}.`;
    out.push({ t_s: t, track, quantity, value, sigma: get("sigma") ? Number(get("sigma")) || null : null, use: get("use") === "compare" ? "compare" : "fit", source: "CSV file" });
  }
  return out;
}
