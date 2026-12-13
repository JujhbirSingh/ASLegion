import { useEffect, useMemo, useState } from "react";
import { Explain } from "../ui/Glass";
import * as THREE from "three";
import { importOrk } from "../api";
import { number, partColour } from "../format";
import { aero, freshRocket, motor, newPart, trigger } from "../scenario";
import { useShell } from "../shell";
import type { Design, Origin, Part, Scenario } from "../types";
import { Field, useForm } from "../ui/fields";
import { arrange, tagValues } from "./assembly";
import { putFile } from "./files";
import { type Axis, bounds, fitPart, type Piece, readModel, toGlb, type UnitName, UNITS } from "./geometry";

let carried: File | null = null;
const MODELS = ".glb,.gltf,.stp,.step,.igs,.iges,.brep,.brp";

/** A design read from OpenRocket, as parts whose unknown values stay unknown. */
function fromDesign(d: Design, s: Scenario): Scenario {
  const parts: Part[] = [];
  for (const c of d.components) {
    const p = newPart(c.type ?? "custom", parts, c.stage ?? 1);
    parts.push({
      ...p, ...c, motor: c.motor ? motor({ ...c.motor, ignition: p.motor?.ignition ?? trigger({ kind: "time", time_s: 0 }) }) : null, aero: aero(), attach: c.attach ?? "inline", count: 1,
      material: { ...p.material, ...c.material, source: c.material ? "OpenRocket design file" : "" }, separation: { ...p.separation, trigger: trigger(), direction_deg: 180 },
      parachute: c.parachute ? { drag_area_m2: c.parachute.drag_area_m2, fill_time_s: null, attach_m: null, trigger: c.parachute.trigger ?? trigger({ kind: "altitude", altitude_m: 300 }) } : null,
    } as Part);
  }
  return tagValues(arrange({ ...s, name: d.name, configuration: d.stages > 1 ? "multistage" : "single", notes: [d.designer && `Designed by ${d.designer}.`, ...d.notes].filter(Boolean).join(" "), vehicle: { ...s.vehicle, name: d.name.slice(0, 60), components: parts } }, true), "imported");
}

export function ImportDesign({ fresh, onSelect, onScenario }: { fresh?: boolean; onSelect: (id: string | null) => void; onScenario: (s: Scenario) => void }) {
  const f = useForm(), shell = useShell(), base = shell.start!.examples[0].scenario;
  const [busy, setBusy] = useState<string | null>(null), [problem, setProblem] = useState<string | null>(null), [model, setModel] = useState<{ name: string; pieces: Piece[]; note: string; unit: UnitName; axis: Axis } | null>(null);
  const [design, setDesign] = useState<Design | null>(null), [done, setDone] = useState<string | null>(null);
  const ork = async (file: File) => {
    setBusy("Reading the design…"); setProblem(null);
    try { setDesign(await importOrk(await file.arrayBuffer())); } catch (e) { const x = e as Error & { fields?: { message: string }[] }; setProblem(x.fields?.[0]?.message ?? x.message); } finally { setBusy(null); }
  };
  const read = async (file: File) => {
    setBusy("Reading the 3D file. Large CAD files can take a minute."); setProblem(null); setDone(null); setModel(null);
    try { const m = await readModel(file); setModel({ name: file.name, pieces: m.pieces, note: m.unitNote, unit: m.unit, axis: m.axis }); } catch (e) { setProblem((e as Error).message); } finally { setBusy(null); }
  };
  useEffect(() => { if (!fresh && carried) { const x = carried; carried = null; void read(x); } }, [fresh]);
  const pick = (accept: string, text: string, use: (x: File) => void, cls = "quiet file") => <label className={cls}>{text}<input type="file" accept={accept} disabled={!!busy} onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ""; if (x) use(x); }} /></label>;

  return (
    <div className="import">
      {!fresh && <><h2>Use a 3D model</h2><p className="lead">Optional. A model gives your parts their shape and size. It does not say how heavy they are or how much propellant they hold, so those values stay yours to enter.</p></>}
      <div className="row">
        {pick(".ork", "OpenRocket design (.ork)", (x) => void ork(x))}
        {pick(MODELS, "3D model (GLB, glTF, STEP, IGES, BREP)", (x) => { if (fresh) { carried = x; onScenario(freshRocket(base, shell.place)); } else void read(x); })}
      </div>
      {busy && <p className="hint" role="status">{busy}</p>}
      {problem && <p className="error" role="alert">{problem}</p>}
      {design && (
        <div className="review-box">
          <h3>{design.name}</h3>
          <p>{design.components.length} parts in {design.stages} {design.stages === 1 ? "stage" : "stages"}{design.motors.length ? `. Motors named: ${design.motors.map((m) => m.name).join(", ")}` : ""}.</p>
          <table><thead><tr><th>Part</th><th>Length</th><th>Diameter</th><th>Dry mass</th></tr></thead><tbody>{[...design.components].reverse().map((c) => <tr key={c.id}><th scope="row">{c.name}</th><td>{number(c.length_m ?? 0)} m</td><td>{number(c.diameter_m ?? 0)} m</td><td>{c.dry_mass_kg ? `${number(c.dry_mass_kg)} kg` : "Unknown"}</td></tr>)}</tbody></table>
          {design.notes.length > 0 && <ul className="why">{design.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
          <Explain>Dry masses are added up from sizes and materials in the file. Check them against a scale.</Explain>
          <div className="row"><button type="button" className="primary" onClick={() => { const s = fromDesign(design, fresh ? freshRocket(base, shell.place) : { ...f.sc, observations: [], fit: [], origins: Object.fromEntries(Object.entries(f.sc.origins).filter(([k]) => k.startsWith("launch.") || k === "landing_height_m")) }); setDesign(null); onScenario(s); }}>{fresh ? "Use this design" : "Replace my rocket with this design"}</button><button type="button" className="quiet" onClick={() => setDesign(null)}>Cancel</button></div>
        </div>
      )}
      {model && <Assign key={model.name} {...model} onSelect={onSelect} onDone={(n) => { setModel(null); setDone(n); }} />}
      {done && <p className="result-note" role="status">{done}</p>}
      {!fresh && f.sc.vehicle.components.some((c) => c.appearance?.startsWith("file:")) && <section><h3>Parts with an imported shape</h3><ul className="plain">{f.sc.vehicle.components.map((c, i) => c.appearance?.startsWith("file:") && <li key={c.id}><span>{c.name}</span><button type="button" className="link" onClick={() => f.set(`vehicle.components.${i}.appearance`, null)}>Use the simple shape</button></li>)}</ul></section>}
      <ul className="wip">
        <li aria-disabled="true"><strong>Recognise a rocket from a photo</strong><span className="badge small">Work in progress</span><span>Not available yet.</span></li>
        <li aria-disabled="true"><strong>Estimate masses automatically</strong><span className="badge small">Work in progress</span><span>Not available yet. Enter masses yourself.</span></li>
      </ul>
    </div>
  );
}

const AXES: [Axis, string][] = [["+x", "+X"], ["-x", "−X"], ["+y", "+Y"], ["-y", "−Y"], ["+z", "+Z"], ["-z", "−Z"]];

/** Review of an imported model: which piece belongs to which part, its unit and its direction. */
function Assign({ name, pieces, note, unit: u0, axis: a0, onSelect, onDone }: { name: string; pieces: Piece[]; note: string; unit: UnitName; axis: Axis; onSelect: (id: string) => void; onDone: (text: string) => void }) {
  const f = useForm(), parts = f.sc.vehicle.components;
  const [unit, setUnit] = useState<UnitName>(u0), [axis, setAxis] = useState<Axis>(a0), [sizes, setSizes] = useState(true), [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);
  const [to, setTo] = useState<string[]>(() => pieces.map((p) => parts.find((c) => p.name && c.name.toLowerCase() === p.name.toLowerCase())?.id ?? (pieces.length === 1 ? parts[0].id : "")));
  const whole = useMemo(() => bounds(pieces).getSize(new THREE.Vector3()).multiplyScalar(UNITS[unit]), [pieces, unit]);
  const used = parts.map((c) => ({ c, list: pieces.filter((_, i) => to[i] === c.id) })).filter((x) => x.list.length);
  const fits = useMemo(() => used.map((x) => { const r = fitPart(x.list, axis, UNITS[unit]); r.geometry.dispose(); return { id: x.c.id, length: r.length, width: r.width }; }), [to, axis, unit]);
  const apply = async () => {
    setBusy(true); setProblem(null);
    try {
      let next = parts;
      const origins: Record<string, Origin> = { ...f.sc.origins };
      for (const x of used) {
        const r = fitPart(x.list, axis, UNITS[unit]);
        if (!sizes && x.c.length_m) { const k = x.c.length_m / r.length; r.geometry.scale(k, k, k); } // keeps the shape at the size entered for the part
        const key = await putFile(name, "model", await toGlb(r.geometry));
        r.geometry.dispose();
        next = next.map((c) => (c.id === x.c.id ? { ...c, appearance: `file:${key}`, ...(sizes ? { length_m: +r.length.toFixed(5), diameter_m: +r.width.toFixed(5) } : {}) } : c));
        if (sizes) { origins[`${x.c.id}.length_m`] = "imported"; origins[`${x.c.id}.diameter_m`] = "imported"; }
      }
      f.change(arrange({ ...f.sc, origins, vehicle: { ...f.sc.vehicle, components: next } }));
      onSelect(used[0].c.id);
      onDone(`${used.map((x) => x.c.name).join(", ")}: shape${sizes ? " and size" : ""} taken from ${name}. Masses were not changed.`);
    } catch (e) { setProblem((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="review-box">
      <h3>{name}</h3>
      <div className="grid2">
        <Field label="Unit in the file" id="unit" hint={note}><select id="unit" value={unit} onChange={(e) => setUnit(e.target.value as UnitName)}>{([["m", "Metres"], ["cm", "Centimetres"], ["mm", "Millimetres"], ["in", "Inches"], ["ft", "Feet"]] as const).map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></Field>
        <Field label="The nose points to" id="axis" hint="The longest side is the first guess."><select id="axis" value={axis} onChange={(e) => setAxis(e.target.value as Axis)}>{AXES.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></Field>
      </div>
      <p>The whole model measures <strong>{[whole.x, whole.y, whole.z].map((v) => number(v)).join(" × ")} m</strong>. Does that fit your rocket?</p>
      <table><caption>Choose the part each piece belongs to.</caption><thead><tr><th>Piece</th><th>Part</th></tr></thead><tbody>{pieces.slice(0, 200).map((p, i) => (
        <tr key={i}><th scope="row">{p.name}</th><td><select aria-label={`Part for ${p.name}`} value={to[i]} onChange={(e) => setTo(to.map((x, k) => (k === i ? e.target.value : x)))}><option value="">Leave out</option>{parts.map((c, k) => <option key={c.id} value={c.id}>{k + 1}. {c.name}</option>)}</select></td></tr>
      ))}</tbody></table>
      {pieces.length > 200 && <p className="hint">Only the first 200 of {pieces.length} pieces are listed.</p>}
      {pieces.length > 1 && <div className="row">{parts.map((c, k) => <button key={c.id} type="button" className="quiet" onClick={() => setTo(to.map((x) => x || c.id))}><i className="dot" style={{ background: partColour(k) }} />All others to {c.name}</button>)}</div>}
      {fits.length > 0 && <ul className="plain">{fits.map((x) => { const c = parts.find((q) => q.id === x.id)!; return <li key={x.id}><strong>{c.name}</strong><span>{number(x.length)} m long, {number(x.width)} m wide{c.length_m !== null ? `. Now ${number(c.length_m)} × ${c.diameter_m === null ? "?" : number(c.diameter_m)} m` : ""}</span></li>; })}</ul>}
      <div className="check"><input type="checkbox" id="sizes" checked={sizes} onChange={(e) => setSizes(e.target.checked)} /><label htmlFor="sizes">Use these lengths and diameters</label><p className="hint">{sizes ? "The width includes fins when they are in the same piece. Correct the diameter in step 4 if so." : "The model is scaled to the length entered for the part."}</p></div>
      {problem && <p className="error" role="alert">{problem}</p>}
      <button type="button" className="primary full" disabled={!used.length || busy} onClick={() => void apply()}>{busy ? "Saving the shapes…" : "Apply to my rocket"}</button>
      <Explain>The flight uses the simple shape from step 4 for drag, never the surface of this model. Masses, propellant and drag are not taken from it.</Explain>
    </div>
  );
}
