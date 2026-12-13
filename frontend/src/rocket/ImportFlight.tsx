import { useMemo, useState } from "react";
import { Explain } from "../ui/Glass";
import { metres, number, tplus } from "../format";
import { Field, NumberInput, useForm } from "../ui/fields";
import { putFile } from "./files";
import { type AltitudeRef, check, guess, type Mapping, readTable, type Table, type Target, TARGETS, toObservations } from "./flightdata";

const ROOM = 500;

/** Loads a flight log, maps its columns and shows every problem before anything is used. */
export function ImportFlight() {
  const f = useForm();
  const [file, setFile] = useState<{ name: string; data: ArrayBuffer; table: Table } | null>(null), [map, setMap] = useState<Mapping[]>([]), [ref, setRef] = useState<AltitudeRef>("unknown");
  const [track, setTrack] = useState("vehicle"), [use, setUse] = useState<"fit" | "compare">("compare"), [zero, setZero] = useState<number | null>(null), [problem, setProblem] = useState<string | null>(null), [done, setDone] = useState<string | null>(null);
  const load = async (x: File) => {
    setProblem(null); setDone(null); setFile(null);
    try {
      if (x.size > 40e6) throw new Error("The file is larger than 40 MB.");
      const data = await x.arrayBuffer(), table = readTable(x.name, new TextDecoder().decode(data));
      setFile({ name: x.name, data, table }); setMap(guess(table)); setRef(table.altitude); setZero(null);
    } catch (e) { setProblem((e as Error).message); }
  };
  const c = useMemo(() => (file ? check(file.table, map, ref) : null), [file, map, ref]);
  const launch = f.sc.launch.time_utc ? Date.parse(f.sc.launch.time_utc) / 1000 : null;
  const auto = !c ? 0 : c.absolute ? (launch !== null && launch >= c.first - 86400 && launch <= c.last ? launch : c.first) : 0;
  const at = zero === null ? auto : c?.absolute ? c.first + zero : zero;
  const left = ROOM - f.sc.observations.length, found = c && !c.problems.length ? toObservations(c, { zero: at, track, use, ground: f.sc.launch.altitude_m, ref, name: file!.name, limit: left }) : [];
  return (
    <div className="import">
      <label className="quiet file">Load a flight log (CSV, GPX or NMEA)<input type="file" accept=".csv,.txt,.gpx,.nmea,.log,.tsv" onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ""; if (x) void load(x); }} /></label>
      {problem && <p className="error" role="alert">{problem}</p>}
      {done && <p className="result-note" role="status">{done}</p>}
      {file && c && (
        <div className="review-box">
          <h3>{file.name}</h3>
          <p>{file.table.rows.length} rows. {file.table.notes.join(" ")}</p>
          <div className="table-scroll"><table className="edit"><caption>What each column holds</caption><thead><tr><th>Column</th><th>First value</th><th>Quantity</th><th>Unit</th></tr></thead><tbody>{file.table.columns.map((n, i) => {
            const m = map[i], set = (x: Partial<Mapping>) => setMap(map.map((o, k) => (k === i ? { ...o, ...x } : o)));
            return <tr key={i}><th scope="row">{n}</th><td>{(file.table.rows[0]?.[i] ?? "").slice(0, 24)}</td>
              <td><select aria-label={`Quantity in ${n}`} value={m.target} onChange={(e) => { const target = e.target.value as Target; set({ target, unit: target === "skip" ? "" : Object.keys(TARGETS[target].units)[0] }); }}><option value="skip">Leave out</option>{(Object.keys(TARGETS) as (keyof typeof TARGETS)[]).map((t) => <option key={t} value={t}>{TARGETS[t].label}</option>)}</select></td>
              <td>{m.target !== "skip" && <select aria-label={`Unit of ${n}`} value={m.unit} onChange={(e) => set({ unit: e.target.value })}>{Object.keys(TARGETS[m.target].units).map((u) => <option key={u} value={u}>{u || "none"}</option>)}</select>}</td></tr>;
          })}</tbody></table></div>
          <div className="grid2 gap">
            {map.some((m) => m.target === "altitude") && <Field label="Altitude is measured from" id="alt-ref"><select id="alt-ref" value={ref} onChange={(e) => setRef(e.target.value as AltitudeRef)}><option value="unknown">Choose…</option><option value="sea">Mean sea level</option><option value="ellipsoid">The WGS 84 ellipsoid</option><option value="ground">The launch site</option></select></Field>}
            <Field label="Measured on" id="obs-track"><select id="obs-track" value={track} onChange={(e) => setTrack(e.target.value)}><option value="vehicle">The whole rocket</option>{f.sc.vehicle.components.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
            <Field label="Liftoff in the file" unit={c.absolute ? "s after its first row" : "s on its clock"} id="obs-zero" hint={c.absolute && launch !== null && auto === launch ? "Starts at your launch time" : undefined}><NumberInput id="obs-zero" value={c.absolute ? +(at - c.first).toFixed(3) : at} placeholder="0" onChange={(v) => setZero(v ?? 0)} /></Field>
            <Field label="Use them" id="obs-use"><select id="obs-use" value={use} onChange={(e) => setUse(e.target.value as "fit" | "compare")}><option value="compare">To check the simulation</option><option value="fit">To fit unknown values</option></select></Field>
          </div>
          {c.problems.map((p) => <p key={p} className="error">{p}</p>)}
          {c.warnings.length > 0 && <ul className="why">{c.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
          {ref === "sea" && map.some((m) => m.target === "altitude") && <Explain>The simulation counts height from the ellipsoid. Sea level differs from it by up to about 100 m.</Explain>}
          {!c.problems.length && <p>{c.rows.length} usable rows over {number(c.last - c.first)} s. {found.length ? `${found.length} evenly spread values will be used, from ${tplus(found[0].t_s)} to ${tplus(found.at(-1)!.t_s)}${found.some((o) => o.quantity === "altitude") ? `, up to ${metres(Math.max(...found.filter((o) => o.quantity === "altitude").map((o) => o.value)))}` : ""}.` : "None is after liftoff."}</p>}
          <button type="button" className="primary full" disabled={!found.length} onClick={() => {
            void putFile(file.name, "flight", file.data).catch(() => undefined);
            f.set("observations", [...f.sc.observations, ...found]);
            setDone(`${found.length} measurements from ${file.name} were added.`); setFile(null);
          }}>Use these measurements</button>
        </div>
      )}
      <p className="hint">There is no public live feed for hobby rockets. Use your own records.</p>
    </div>
  );
}
