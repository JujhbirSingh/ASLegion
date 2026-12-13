import { useState } from "react";
import { CalcError, practiceBreakup } from "../api";
import { elapsed, lat, lon } from "../format";
import { FALLS, STAYS } from "../scene/PracticeLayer";
import type { HistoryCase, Practice, PracticeQuery } from "../types";
import { NumberInput } from "./fields";

type Inputs = Pick<PracticeQuery, "pieces" | "push_mps" | "light_kg_m2" | "heavy_kg_m2" | "hours">;
const ROWS: { key: keyof Inputs; label: string; unit: string }[] = [
  { key: "pieces", label: "Number of pieces", unit: "2 to 150" }, { key: "push_mps", label: "Strongest push from the breakup", unit: "m/s" },
  { key: "light_kg_m2", label: "Lightest piece for its size", unit: "kg/m²" }, { key: "heavy_kg_m2", label: "Heaviest piece for its size", unit: "kg/m²" }, { key: "hours", label: "Time to follow", unit: "hours, up to 24" },
];

/** Starting values to change, not data about any vehicle. */
export const PRACTICE_START: Inputs = { pieces: 40, push_mps: 60, light_kg_m2: 30, heavy_kg_m2: 500, hours: 6 };
/** Breaks the replayed vehicle apart at the playhead. It belongs to practice and never changes the record. */
export function PracticePanel({ data, now, result, onResult, onSeek }: { data: HistoryCase; now: () => number; result: Practice | null; onResult: (p: Practice | null) => void; onSeek: (t: number) => void }) {
  const [v, setV] = useState<Partial<Inputs>>(PRACTICE_START);
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null), [seed, setSeed] = useState(1);
  const full = ROWS.every((r) => typeof v[r.key] === "number");
  const run = async (next: number) => {
    setBusy(true); setProblem(null); setSeed(next);
    try { onResult(await practiceBreakup({ case: data.id, t_s: result ? result.t_s : now(), seed: next, ...(v as Inputs), pieces: Math.round(v.pieces!) })); }
    catch (e) { const f = (e as CalcError).fields?.[0]; setProblem(f ? f.message : (e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <details className="group practice" >
      <summary>Break-up settings</summary>
      <div className="practice-body">
        <p className="badge made-up">Practice only. {data.practice!.note}</p>
        <div className="grid2">{ROWS.map((r) => <label key={r.key} className="field"><span>{r.label} <span className="unit">{r.unit}</span></span><NumberInput value={v[r.key] ?? null} placeholder="Needed" onChange={(x) => setV({ ...v, [r.key]: x ?? undefined })} /></label>)}</div>
        <p className="hint">These are starting values to change, not data about {data.vehicle_label}. Mass for size is the mass divided by drag coefficient and area: a thin panel is low, an engine is high.</p>
        <div className="row">
          <button type="button" className="primary" disabled={!full || busy} onClick={() => void run(seed)}>{busy ? "Following the pieces…" : result ? "Run again with these values" : "Break it up here"}</button>
          {result && <button type="button" className="quiet" disabled={busy || !full} onClick={() => void run(seed + 1)}>Another random set</button>}
          {result && <button type="button" className="quiet" disabled={busy} onClick={() => onResult(null)}>Remove the breakup</button>}
        </div>
        {problem && <p className="error" role="alert">{problem}</p>}
        {result && (
          <>
            <ul className="pieces-key">
              <li><i style={{ background: FALLS }} />{result.landed} {result.landed === 1 ? "piece reaches" : "pieces reach"} the ground</li>
              <li><i style={{ background: STAYS }} />{result.aloft} still up after {result.inputs.hours} {result.inputs.hours === 1 ? "hour" : "hours"}</li>
            </ul>
            <p><button type="button" className="link" onClick={() => onSeek(result.t_s)}>Breakup at {elapsed(result.t_s)}</button>
              {result.first_landing_s !== null && <>. <button type="button" className="link" onClick={() => onSeek(result.first_landing_s!)}>First landing at {elapsed(result.first_landing_s)}</button></>}
              {result.last_landing_s !== null && result.landed > 1 && <>. <button type="button" className="link" onClick={() => onSeek(result.last_landing_s!)}>Last at {elapsed(result.last_landing_s)}</button></>}</p>
            {result.landed > 0 && <details className="more"><summary>Landing points</summary>
              <table className="plain"><thead><tr><th>Piece</th><th>Time</th><th>Place</th></tr></thead>
                <tbody>{result.pieces.filter((p) => p.landed).sort((a, b) => a.end_s - b.end_s).map((p) => <tr key={p.id}><td>{p.id}</td><td>{elapsed(p.end_s)}</td><td>{lat(p.lat_deg, 2)}, {lon(p.lon_deg, 2)}</td></tr>)}</tbody></table>
            </details>}
            <ul className="hint">{result.notes.map((n) => <li key={n}>{n}</li>)}</ul>
          </>
        )}
      </div>
    </details>
  );
}
