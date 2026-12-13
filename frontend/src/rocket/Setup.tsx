import { useEffect, useRef, useState } from "react";
import { Explain } from "../ui/Glass";
import { getSite } from "../api";
import { compass, lat, lon, mass, metres, number, partColour, quantity, utc } from "../format";
import { motor, removePart, type Saved, trigger, TYPE_NAMES } from "../scenario";
import { SiteBoxes } from "../ui/Sites";
import { useShell } from "../shell";
import type { Part, PartType, Scenario, SimResult, SiteWeather, StartResponse, Trigger } from "../types";
import { DataTab } from "../ui/DataTab";
import { Choice, errorFor, type Errors, More, Num, Tag, TriggerField, useForm } from "../ui/fields";
import { Direction, Steering, WeatherSource } from "../ui/LaunchTab";
import { LineChart } from "../ui/LineChart";
import { MotorFields } from "../ui/MotorFields";
import { AeroFields, FinFields, MaterialFields } from "../ui/RocketTab";
import { ago, fromZone, toZone, zoned } from "../world";
import { arrange, impulse, insert, parseEng, setStages, stageCount, stageTop, startFins, totals } from "./assembly";
import { Guide, guided } from "./Guide";
import { ImportDesign } from "./ImportDesign";
import { ImportFlight } from "./ImportFlight";
import { Preview } from "./Preview";
import { Review } from "./Review";

export type StepId = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
export const STEPS = ["Start", "Name", "Stages", "Properties", "3D model", "Propulsion", "Flight", "Site and weather", "Review"];

export interface SetupProps {
  step: StepId; onStep: (s: StepId) => void; has: boolean; result: SimResult | null; errors: Errors; problem: string | null; busy: boolean; saved: Saved[]; start: StartResponse; picking: boolean;
  selected: string | null; onSelect: (id: string | null) => void;
  onBlank: () => void; onExample: (id: string) => void; onSaved: (name: string) => void; onForget: (name: string) => void; onFile: (f: File) => void; onScenario: (s: Scenario, step: StepId) => void; onHistory: () => void;
  onPick: () => void; onSite: (lat: number, lon: number, done?: { altitude_m: number | null }) => void; onFly: () => void; onFitted: (s: Scenario) => void;
}

/** Nine steps from nothing to a rocket that can fly. Every step can be left and reopened without losing anything. */
export function Setup(p: SetupProps) {
  const f = useForm(), { step } = p, scroll = useRef<HTMLDivElement>(null);
  const [guide, setGuide] = useState(() => !guided());
  useEffect(() => { scroll.current?.scrollTo(0, 0); }, [step]);
  return (
    <>
      {p.has && <ol className="progress" aria-label="Setup steps">{STEPS.map((n, i) => (
        <li key={n}><button type="button" aria-current={step === i + 1 ? "step" : undefined} className={i + 1 < step ? "past" : undefined} onClick={() => p.onStep((i + 1) as StepId)} title={n}><span>{i + 1}</span><em>{n}</em></button></li>
      ))}</ol>}
      <div className="setup">
        <div className="scroll" ref={scroll} key={step}>
          {step === 1 && <Start {...p} onBlank={() => { setGuide(true); p.onBlank(); }} />}
          {step === 2 && <Name />}
          {step === 3 && <Stages selected={p.selected} onSelect={p.onSelect} />}
          {step === 4 && <Properties {...p} />}
          {step === 5 && <div data-guide="model"><ImportDesign onSelect={p.onSelect} onScenario={(s) => p.onScenario(s, 5)} /></div>}
          {step === 6 && <Propulsion {...p} />}
          {step === 7 && <Flight {...p} />}
          {step === 8 && <Site {...p} />}
          {step === 9 && <Review result={p.result} errors={p.errors} problem={p.problem} busy={p.busy} onStep={p.onStep} onSelect={p.onSelect} onFly={p.onFly} />}
        </div>
        {step !== 8 && <Preview parts={p.has ? f.sc.vehicle.components : NO_PARTS} selected={p.selected} onSelect={p.onSelect} />}
      </div>
      {p.has && <footer className="setup-foot">
        <button type="button" className="quiet" disabled={step === 1} onClick={() => p.onStep((step - 1) as StepId)}>Back</button>
        <span className="hint">Step {step} of 9. Your work is kept in this browser.</span>
        {step > 1 && <button type="button" className="quiet" onClick={() => setGuide(true)}>Guide me</button>}
        {step < 9 ? <button type="button" className="primary" onClick={() => p.onStep((step + 1) as StepId)}>Continue</button> : <button type="button" className="primary" data-guide="fly" disabled={!p.result} onClick={p.onFly}>Run the simulation</button>}
      </footer>}
      {guide && p.has && step > 1 && !p.picking && <Guide step={step} steps={STEPS} onStep={(x) => p.onStep(x as StepId)} onClose={() => setGuide(false)} />}
    </>
  );
}
const NO_PARTS: Part[] = [];

// ---------- 1

function Start({ start, saved, onBlank, onExample, onSaved, onForget, onFile, onScenario, onHistory, onSelect }: SetupProps) {
  const [importing, setImporting] = useState(false);
  return (
    <>
      <h2>How do you want to start?</h2>
      <ul className="choices">
        <li><button type="button" onClick={onBlank}><strong>Build a rocket</strong><span>Start with an empty rocket and add stages and parts one at a time.</span></button></li>
        <li><button type="button" aria-expanded={importing} onClick={() => setImporting(!importing)}><strong>Import a design</strong><span>Read an OpenRocket design, or start from a 3D model.</span></button>
          {importing && <ImportDesign fresh onSelect={onSelect} onScenario={(s) => onScenario(s, 5)} />}</li>
        <li className="with-list"><div><strong>Open a saved rocket</strong><span>Rockets are saved in this browser, on this computer. Export one to keep a copy or move it.</span></div>
          <ul className="plain">{saved.map((s) => <li key={s.name}><button type="button" className="link" onClick={() => onSaved(s.name)}>{s.name}</button><span className="hint">{utc(s.saved)}</span><button type="button" className="link" aria-label={`Remove ${s.name}`} onClick={() => onForget(s.name)}>Remove</button></li>)}
            {!saved.length && <li className="hint">Nothing is saved here yet.</li>}</ul>
          <label className="quiet file">Open an exported file<input type="file" accept=".json,application/json" onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ""; if (x) onFile(x); }} /></label></li>
        <li className="with-list"><div><strong>Try an editable example</strong><span>Examples are for learning. Replace their values with your own before drawing conclusions.</span></div>
          <ul className="plain">{start.examples.map((x) => <li key={x.id}><button type="button" className="link" onClick={() => onExample(x.id)}>{x.scenario.name}</button><span className="badge small">Example</span></li>)}</ul></li>
      </ul>
      <p className="hint">You can also <button type="button" className="link" onClick={onHistory}>replay four documented flights</button> from published records.</p>
    </>
  );
}

// ---------- 2

function Name() {
  const f = useForm();
  return (
    <>
      <h2>Name your rocket</h2>
      <div className="field" data-guide="name"><label htmlFor="r-name">Rocket name</label><input id="r-name" value={f.sc.vehicle.name} maxLength={60} onChange={(e) => f.change({ ...f.sc, name: e.target.value, vehicle: { ...f.sc.vehicle, name: e.target.value } })} /></div>
      <Choice p="configuration" label="Configuration" options={[["single", "One stage"], ["multistage", "Several stages, one above the other"], ["boosted", "Core with boosters on the side"], ["other", "Something else"]]} />
      <fieldset className="radios" data-guide="purpose"><legend>What is this for?</legend>
        {([["planned", "A planned flight", "You intend to fly it and want to prepare."], ["recorded", "A recorded flight", "It has flown, and you have measurements to compare with."], ["design", "An exploratory design", "You are trying ideas."]] as const).map(([v, n, h]) => (
          <label key={v}><input type="radio" name="purpose" checked={f.sc.purpose === v} onChange={() => f.set("purpose", v)} /><strong>{n}</strong><span>{h}</span></label>
        ))}
      </fieldset>
      <div className="field" data-guide="notes"><label htmlFor="r-notes">Description <span className="unit">optional</span></label><textarea id="r-notes" rows={3} value={f.sc.notes} onChange={(e) => f.set("notes", e.target.value)} /></div>
      <p className="hint">These choices only organise your project. They never change the physics.</p>
    </>
  );
}

// ---------- 3

const GALLERY: { type: PartType | "fins" | "chute"; name: string; icon: string }[] = [
  { type: "booster", name: "Booster", icon: "M9 28V9l3-5 3 5v19ZM9 28l-2 3h10l-2-3" }, { type: "core", name: "Core stage", icon: "M7 4h10v24H7ZM8 28l-2 3h12l-2-3" }, { type: "upper", name: "Upper stage", icon: "M6 10h12v13H6ZM9 23l-1 4h8l-1-4" },
  { type: "engine", name: "Motor or engine", icon: "M9 8h6v7H9ZM9 15C8 20 6 23 5 27h14c-1-4-3-7-4-12" }, { type: "tank", name: "Fuel and oxidizer tanks", icon: "M7 9c0-4 10-4 10 0v15c0 4-10 4-10 0ZM7 16h10" }, { type: "nose", name: "Nose cone", icon: "M6 26C6 15 10 8 12 5c2 3 6 10 6 21Z" },
  { type: "fairing", name: "Payload fairing", icon: "M6 28V14c0-5 4-8 6-10 2 2 6 5 6 10v14ZM12 4v24" }, { type: "payload_bay", name: "Payload bay", icon: "M6 8h12v18H6ZM9 12h6v10H9Z" }, { type: "payload", name: "Payload", icon: "M9 12h6v8H9ZM2 13h5v6H2ZM17 13h5v6h-5ZM7 16h2M15 16h2" },
  { type: "capsule", name: "Capsule", icon: "M8 9h8l5 15H3Z" }, { type: "fins", name: "Fins", icon: "M9 4h6v24H9ZM9 16 3 25v4l6-2M15 16l6 9v4l-6-2" }, { type: "chute", name: "Recovery equipment", icon: "M3 14c0-11 18-11 18 0ZM3 14l9 14 9-14M9 14l3 14 3-14" }, { type: "custom", name: "Custom body", icon: "M6 7h12v18H6Z" },
];

function shift(sc: Scenario, id: string, d: 1 | -1): Scenario {
  const parts = sc.vehicle.components.map((x) => ({ ...x })), i = parts.findIndex((x) => x.id === id), me = parts[i], next = parts[i + d];
  if (next && next.stage === me.stage) { [parts[i], parts[i + d]] = [next, me]; }
  else {
    const stage = me.stage + d;
    if (stage < 1 || stage > stageCount(parts) || parts.filter((x) => x.stage === me.stage).length < 2) return sc;
    me.stage = stage;
  }
  return arrange({ ...sc, vehicle: { ...sc.vehicle, components: parts } });
}
function drop(sc: Scenario, id: string): Scenario {
  const gone = sc.vehicle.components.find((x) => x.id === id)!, s = removePart(sc, id);
  const empty = !s.vehicle.components.some((x) => x.stage === gone.stage);
  return arrange({ ...s, vehicle: { ...s.vehicle, components: s.vehicle.components.map((x) => (empty && x.stage > gone.stage ? { ...x, stage: x.stage - 1 } : x)) } });
}

function Stages({ selected, onSelect }: { selected: string | null; onSelect: (id: string | null) => void }) {
  const f = useForm(), parts = f.sc.vehicle.components, n = stageCount(parts);
  const [adding, setAdding] = useState<number | null>(null), [said, setSaid] = useState<string | null>(null);
  const add = (type: (typeof GALLERY)[number]["type"], stage: number) => {
    setAdding(null);
    if (type === "fins" || type === "chute") {
      const mine = parts.filter((x) => x.stage === stage), to = (type === "fins" ? mine.find((x) => x.attach === "inline") : stageTop(parts, stage)) ?? mine[0], i = parts.indexOf(to);
      if (type === "fins") { f.change({ ...f.sc, origins: { ...f.sc.origins, [`${to.id}.fins`]: "default" }, vehicle: { ...f.sc.vehicle, components: parts.map((x, k) => (k === i ? { ...x, fins: x.fins ?? startFins(x.diameter_m ?? 1) } : x)) } }); setSaid(`Four fins were added to ${to.name}. Their sizes are starting values to change.`); }
      else { f.set(`vehicle.components.${i}.parachute`, to.parachute ?? { drag_area_m2: null, trigger: trigger({ kind: "altitude", altitude_m: 3000 }), fill_time_s: null, attach_m: null }); setSaid(`A parachute was added to ${to.name}. It needs a drag area in the next step.`); }
      onSelect(to.id);
      return;
    }
    const r = insert(f.sc, type, stage);
    f.change(r.sc);
    onSelect(r.id);
    setSaid(null);
  };
  return (
    <>
      <h2>Stages and parts</h2>
      <div className="stepper" data-guide="stages"><span id="n-stages">How many stages?</span>
        <button type="button" className="quiet" aria-label="One stage fewer" disabled={n <= 1} onClick={() => { const gone = parts.filter((x) => x.stage === n); if (gone.every((x) => x.dry_mass_kg === null) || confirm(`Remove stage ${n} with ${gone.map((x) => x.name).join(", ")}?`)) f.change(setStages(f.sc, n - 1)); }}>−</button>
        <output aria-labelledby="n-stages">{n}</output><button type="button" className="quiet" aria-label="One stage more" disabled={n >= 6} onClick={() => f.change(setStages(f.sc, n + 1))}>+</button></div>
      {said && <p className="result-note" role="status">{said}</p>}
      {Array.from({ length: n }, (_, k) => n - k).map((s) => {
        const mine = parts.map((c, i) => ({ c, i })).filter(({ c }) => c.stage === s), top = stageTop(parts, s);
        return (
          <section key={s} className="stage-box" data-guide="stage-box">
            <div className="head-row"><h3>Stage {s}{s === n && n > 1 ? ", at the top" : s === 1 && n > 1 ? ", at the base" : ""}</h3><button type="button" className="quiet" aria-expanded={adding === s} onClick={() => setAdding(adding === s ? null : s)}>{adding === s ? "Close" : "Add a part"}</button></div>
            {adding === s && <div className="gallery">{GALLERY.map((g) => <button key={g.type} type="button" onClick={() => add(g.type, s)}><svg viewBox="0 0 24 34" aria-hidden="true"><path d={g.icon} /></svg>{g.name}</button>)}</div>}
            <ol className="stages">{[...mine].reverse().map(({ c, i }) => (
              <li key={c.id} className={selected === c.id ? "on" : undefined} onFocus={() => onSelect(c.id)}>
                <div className="part-row">
                  <button type="button" className="swatch" style={{ background: partColour(i) }} aria-label={`Show ${c.name} in the preview`} onClick={() => onSelect(c.id)}>{i + 1}</button>
                  <div className="part-name"><input aria-label={`Name of part ${i + 1}`} value={c.name} maxLength={60} onChange={(e) => f.set(`vehicle.components.${i}.name`, e.target.value)} />
                    <span className="hint">{[TYPE_NAMES[c.type], c.attach === "strapped" ? `${c.count} on the side` : c.attach === "enclosing" ? "inside the part below" : "", c.fins ? `${c.fins.count} fins` : "", c.parachute ? "parachute" : ""].filter(Boolean).join(", ")}</span></div>
                  <span className="movers">
                    <button type="button" aria-label={`Move ${c.name} up`} title="Towards the nose" disabled={i === parts.length - 1 && (s === n || mine.length < 2)} onClick={() => f.change(shift(f.sc, c.id, 1))}>↑</button>
                    <button type="button" aria-label={`Move ${c.name} down`} title="Towards the base" disabled={i === 0} onClick={() => f.change(shift(f.sc, c.id, -1))}>↓</button>
                    <button type="button" aria-label={`Remove ${c.name}`} title="Remove" disabled={parts.length < 2} onClick={() => { f.change(drop(f.sc, c.id)); onSelect(null); }}>×</button>
                  </span>
                </div>
                {selected === c.id && i > 0 && <div className="grid2 gap">
                  <Choice p={`vehicle.components.${i}.attach`} label="Place in the rocket" options={[["inline", "On top"], ["strapped", "On the side"], ["enclosing", "Inside the part below"]]} />
                  {c.attach === "strapped" && <Num p={`vehicle.components.${i}.count`} label="How many" empty={1} />}
                </div>}
                {c.attach === "strapped" && <div className="gap"><TriggerField p={`vehicle.components.${i}.separation.trigger`} label={`${c.name} separates`} what="separation" never="Stays attached" /></div>}
              </li>
            ))}</ol>
            {s < n && top && <div className="split"><TriggerField p={`vehicle.components.${parts.indexOf(top)}.separation.trigger`} label={`Stage ${s} leaves`} what="separation" never="Stays attached" />{f.sc.origins[`${top.id}.separation.trigger`] === "default" && <p className="hint">A starting value. Change it to match your rocket.</p>}</div>}
          </section>
        );
      })}
      <p className="hint">The pink rings in the preview mark where the rocket separates, numbered in order.</p>
    </>
  );
}

// ---------- 4

/** One button for every part, in the colour used in the preview and on the globe. */
function PartPicker({ parts, value, onPick, only }: { parts: Part[]; value: Part; onPick: (id: string) => void; only?: (p: Part) => boolean }) {
  return <div className="part-picker" role="group" aria-label="Part">{parts.map((c, i) => (!only || only(c)) && <button key={c.id} type="button" aria-pressed={c.id === value.id} onClick={() => onPick(c.id)}><i style={{ background: partColour(i) }}>{i + 1}</i>{c.name}</button>)}</div>;
}

function Properties({ selected, onSelect, result, start }: SetupProps) {
  const f = useForm(), parts = f.sc.vehicle.components, c = parts.find((x) => x.id === selected) ?? parts[0], i = parts.indexOf(c), p = `vehicle.components.${i}`;
  const each = c.attach === "strapped" && c.count > 1 ? "kg each" : "kg", geometry = c.aero.method === "geometry";
  return (
    <>
      <h2>What do you know about each part?</h2>
      <p className="key-row"><Tag level="required" /> needed to fly <Tag level="improves" /> estimated without it <Tag level="advanced" /> for detailed studies</p>
      <div data-guide="parts"><PartPicker parts={parts} value={c} onPick={onSelect} /></div>
      <section className="part-body" key={c.id}>
        <div className="grid2">
          <Num p={`${p}.dry_mass_kg`} label="Dry mass" unit={each} level="required" hint="Without propellant" />
          {c.motor && c.motor.method !== "observed" ? <Num p={`${p}.motor.propellant_mass_kg`} label="Propellant mass" unit={each} level="required" hint="Fuel and oxidizer together" /> : <div />}
          <Num p={`${p}.length_m`} label="Length" unit="m" level={geometry ? "required" : "improves"} />
          <Num p={`${p}.diameter_m`} label="Diameter" unit="m" level={geometry ? "required" : "improves"} />
          <Choice p={`${p}.shape`} label="Shape" options={[["cylinder", "Cylinder"], ["cone", "Cone"], ["ogive", "Ogive"], ["frustum", "Cut cone"]]} />
          {c.shape === "cylinder" && <Choice p={`${p}.nose`} label="Top end" options={[["flat", "Flat"], ["cone", "Cone"], ["ogive", "Ogive"], ["hemisphere", "Half sphere"]]} />}
          {c.shape === "cylinder" && c.nose !== "flat" && <Num p={`${p}.nose_length_m`} label="Nose length" unit="m" hint="Included in the length" level="improves" unknown />}
          {c.shape === "frustum" && <Num p={`${p}.top_diameter_m`} label="Top diameter" unit="m" level="improves" unknown />}
        </div>
        {c.parachute && <><h4>Parachute</h4><div className="grid2"><Num p={`${p}.parachute.drag_area_m2`} label="Drag area" unit="CD × m²" level="required" hint="Drag coefficient times canopy area" /><Num p={`${p}.parachute.fill_time_s`} label="Opening time" unit="s" level="improves" unknown /><TriggerField p={`${p}.parachute.trigger`} label="Opens" what="opening" kinds={["time", "after", "altitude"]} /></div>
          <button type="button" className="link" onClick={() => f.set(`${p}.parachute`, null)}>Remove the parachute</button></>}
        {c.fins && <><h4>Fins</h4><div className="grid2"><FinFields p={`${p}.fins`} fins={c.fins} d={c.diameter_m ?? 1} /></div></>}
        <More title="Material" note={c.material.name || "unknown"}><div className="wide"><Tag level="improves" /></div><MaterialFields p={p} c={c} materials={start.materials} /></More>
        <More title="Centre of mass" note={c.cg_m === null ? "estimated" : `${number(c.cg_m)} m`}><Num p={`${p}.cg_m`} label="Dry centre of mass" unit="m from the base" level="improves" unknown hint="Unknown: taken from the shape" /></More>
        <More title="Drag and lift coefficients" note={geometry ? "from the shape" : "entered"}><div className="wide"><Tag level="advanced" /></div><AeroFields p={`${p}.aero`} /></More>
        <Explain>Engine and motor data come in step 6. Every other value is under Rocket once you fly.</Explain>
      </section>
      <Totals result={result} />
    </>
  );
}

function Totals({ result }: { result: SimResult | null }) {
  const { sc } = useForm(), t = totals(sc.vehicle.components);
  const row = (a: string, v: string, gap: string[]) => <tr><th scope="row">{a}</th><td>{v}</td><td className="hint">{gap.length ? `without ${gap.slice(0, 2).join(", ")}${gap.length > 2 ? ` and ${gap.length - 2} more` : ""}` : ""}</td></tr>;
  return (
    <section>
      <h3>The whole rocket so far</h3>
      <table><tbody>
        {row("Dry mass", mass(t.dry), t.noDry)}
        {row("Propellant", mass(t.propellant), t.noPropellant)}
        {row("Launch mass", mass(t.launch), [...new Set([...t.noDry, ...t.noPropellant])])}
        {row("Length and width", t.length ? `${number(t.length)} × ${number(t.diameter)} m` : "Unknown", t.noSize)}
      </tbody></table>
      <PropellantChart result={result} />
    </section>
  );
}

/** Propellant left on board against time, from the burns of the last simulated flight. */
function PropellantChart({ result }: { result: SimResult | null }) {
  if (!result?.burns.length) return <p className="hint gap">Propellant remaining during the burn appears here once the flight can be calculated.</p>;
  const burns = result.burns.flatMap((b) => {
    const at = result.events.find((e) => e.name === `ignition:${b.part}`)?.t_s;
    if (at === undefined) return [];
    let used = 0;
    const pts = b.curve.map(([t, , m], i): [number, number] => { if (i) used += ((m + b.curve[i - 1][2]) / 2) * (t - b.curve[i - 1][0]); return [at + t, used * b.count]; });
    return [{ total: b.propellant_kg * b.count, pts }];
  });
  if (!burns.length) return null;
  const last = Math.max(...burns.map((b) => b.pts.at(-1)![0])), all = result.burns.reduce((s, b) => s + b.propellant_kg * b.count, 0);
  const usedBy = (b: (typeof burns)[number], t: number) => { if (t <= b.pts[0][0]) return 0; const i = b.pts.findIndex((x) => x[0] >= t); if (i < 0) return b.pts.at(-1)![1]; const [a, c] = [b.pts[i - 1], b.pts[i]]; return a[1] + ((c[1] - a[1]) * (t - a[0])) / (c[0] - a[0] || 1); };
  const x = Array.from({ length: 81 }, (_, i) => (last * 1.04 * i) / 80);
  return <LineChart title="Propellant remaining" xLabel="seconds after T+0" unit="kg" x={x} series={[{ name: "All stages", colour: "#b89a00", y: x.map((t) => Math.max(0, all - burns.reduce((s, b) => s + usedBy(b, t), 0))) }]} zero />;
}

// ---------- 6

function Propulsion({ selected, onSelect, result }: SetupProps) {
  const f = useForm(), parts = f.sc.vehicle.components, powered = parts.filter((x) => x.motor), c = powered.find((x) => x.id === selected) ?? powered[0];
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  const i = c ? parts.indexOf(c) : -1, p = `vehicle.components.${i}`;
  const load = async (file: File) => {
    const got = parseEng(await file.text());
    if (typeof got === "string") { setNote({ bad: true, text: got }); return; }
    const key = `${c.id}.motor`, m = c.motor!;
    f.change({ ...f.sc, origins: { ...f.sc.origins, [`${key}.thrust_curve`]: "imported", [`${key}.propellant_mass_kg`]: "imported" }, vehicle: { ...f.sc.vehicle, components: parts.map((x, k) => (k === i ? { ...x, motor: { ...m, method: "thrust_curve", reference: "sea_level", thrust_curve: got.curve, propellant_mass_kg: got.propellant_kg, burn_duration_s: null, isp_s: null, mass_flow_curve: null, mass_flow_kg_s: null, exhaust_velocity_mps: null, exit_pressure_pa: null, exit_area_m2: null, propellant: { ...m.propellant, source: `${file.name}, ${got.name}` } } } : x)) } });
    setNote({ bad: false, text: `${got.name}: ${got.curve.length} points, ${quantity(impulse(got.curve), "N")}·s in total, ${number(got.propellant_kg)} kg of propellant. Add the empty casing, ${number(got.total_kg - got.propellant_kg)} kg, to the dry mass if it is not included. ${m.exit_area_m2 !== null ? "The nozzle size entered for the earlier motor was cleared." : ""}`.trim() });
  };
  const without = parts.filter((x) => !x.motor);
  return (
    <>
      <h2>Motors and engines</h2>
      {!c ? <p className="lead">No part has a motor yet. Add one to a part below.</p> : <>
        <div data-guide="motor-parts"><PartPicker parts={parts} value={c} onPick={onSelect} only={(x) => !!x.motor} /></div>
        <div className="part-body" key={c.id}>
          <label className="quiet file" data-guide="motor-file">Load a thrust curve (.eng)<input type="file" accept=".eng,text/plain" onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ""; if (x) void load(x); }} /></label>
          {note && <p className={note.bad ? "error" : "result-note"} role="status">{note.text}</p>}
          <MotorFields p={p} c={c} result={result} />
          <Explain>If you do not know the motor, choose “Measurements before and after the burn”. The app then finds the mean thrust that explains your measurements. It never picks a propellant or a thrust curve for you.</Explain>
        </div>
      </>}
      {without.length > 0 && <More title="Add a motor to another part" note={`${without.length} without`}>{without.map((x) => <button key={x.id} type="button" className="quiet" onClick={() => { f.set(`vehicle.components.${parts.indexOf(x)}.motor`, motor()); onSelect(x.id); }}>{x.name}</button>)}</More>}
    </>
  );
}

// ---------- 7

const when = (t: Trigger, parts: Part[]) => t.kind === "never" ? "stays attached" : t.kind === "time" ? `T+${t.time_s ?? "?"} s` : t.kind === "altitude" ? `at ${t.altitude_m === null ? "?" : metres(t.altitude_m)} ${t.direction === "up" ? "climbing" : "descending"}` : `${t.delay_s} s after ${t.event}${t.component && !["liftoff", "breakup"].includes(t.event) ? ` of ${parts.find((p) => p.id === t.component)?.name ?? "?"}` : ""}`;

function Flight({ result, onFitted, onStep }: SetupProps) {
  const f = useForm(), parts = f.sc.vehicle.components, n = f.sc.observations.length;
  return (
    <>
      <h2>How the flight starts</h2>
      <Choice p="launch.mode" label="Flight starts" options={[["pad", "On the pad, at rest"], ["state", "In flight, from a known state"]]} />
      <Direction />
      <Steering />
      <section data-guide="events"><div className="head-row"><h3>Order of events</h3><button type="button" className="link" onClick={() => onStep(3)}>Change separations</button></div>
        <table><thead><tr><th>Part</th><th>Ignites</th><th>Separates</th></tr></thead><tbody>{parts.filter((c) => c.motor || c.separation.trigger.kind !== "never").map((c) => <tr key={c.id}><th scope="row">{c.name}</th><td>{c.motor ? when(c.motor.ignition, parts).replace("stays attached", "never") : "No motor"}</td><td>{when(c.separation.trigger, parts)}</td></tr>)}</tbody></table></section>
      <section data-guide="measurements"><h3>Measurements from a flight</h3>
        <p className="hint">Optional. Load your own flight log to compare it with the simulation or to estimate unknown values. {n ? `${n} measurements are loaded.` : ""}</p>
        <ImportFlight />
        <details className="more"><summary>Edit and fit measurements<span>{n || "none"}</span></summary><DataTab result={result} onSeek={() => undefined} onFitted={onFitted} /></details>
      </section>
    </>
  );
}

// ---------- 8

function Site({ onPick, picking, onSite, result, start }: SetupProps) {
  const f = useForm(), s = useShell(), l = f.sc.launch;
  const [zone, setZone] = useState<string | null>(s.place.zone), [local, setLocal] = useState(true), [elevation, setElevation] = useState<number | null>(null);
  const [wx, setWx] = useState<SiteWeather | string | null>(null);
  useEffect(() => {
    let on = true;
    const id = setTimeout(() => void import("../api").then((a) => a.describePlace(l.latitude_deg, l.longitude_deg)).then((d) => { if (on) { setZone(d.time_zone); setElevation(d.elevation_m); } }).catch(() => undefined), 500);
    return () => { on = false; clearTimeout(id); };
  }, [l.latitude_deg, l.longitude_deg]);
  const gfs = f.sc.weather.source === "noaa_gfs";
  useEffect(() => {
    setWx(null);
    if (!gfs || !l.time_utc) return;
    let on = true;
    const id = setTimeout(() => { setWx("Loading the forecast…"); getSite(l.latitude_deg, l.longitude_deg, l.time_utc!, 35).then((x) => { if (on) setWx(x); }).catch((e: Error) => { if (on) setWx(e.message); }); }, 700);
    return () => { on = false; clearTimeout(id); };
  }, [gfs, l.latitude_deg, l.longitude_deg, l.time_utc]);
  const z = local ? zone : null, ms = l.time_utc ? Date.parse(l.time_utc) : NaN, launch = (p: object) => f.change({ ...f.sc, launch: { ...l, ...p } });
  return (
    <>
      <h2>Where and when</h2>
      <section data-guide="site">
        <h3>Launch site</h3>
        <div className="row"><button type="button" className={picking ? "quiet on" : "primary"} aria-pressed={picking} onClick={() => (picking ? s.setPicking(null) : onPick())}>{picking ? "Click the globe, or cancel" : "Pick on the globe"}</button>
          <button type="button" className="quiet" onClick={() => { onSite(s.place.lat, s.place.lon, { altitude_m: s.place.altitude }); s.scene.current?.flyToPlace(s.place.lat, s.place.lon); }}>Use {s.place.name}</button></div>
        <details className="more"><summary>Choose a real launch site</summary>
          <SiteBoxes centres={false} chosen={s.sites.find((x) => Math.abs(x.lat_deg - l.latitude_deg) < 1e-4 && Math.abs(x.lon_deg - l.longitude_deg) < 1e-4)?.id}
            onPick={(x) => { s.scene.current?.flyToPlace(x.lat_deg, x.lon_deg); void import("../api").then((a) => a.describePlace(x.lat_deg, x.lon_deg)).then((d) => d.elevation_m, () => null).then((h) => onSite(x.lat_deg, x.lon_deg, { altitude_m: h })); }} />
        </details>
        <dl className="confirm">
          <div><dt>Coordinates</dt><dd>{lat(l.latitude_deg)}, {lon(l.longitude_deg)}</dd></div>
          <div><dt>Height</dt><dd>{metres(l.altitude_m)} above the WGS 84 ellipsoid</dd></div>
          <div><dt>Time zone</dt><dd>{zone?.replace(/_/g, " ") ?? "Unknown"}</dd></div>
          <div><dt>Launch, UTC</dt><dd>{l.time_utc ? utc(l.time_utc) : "Not set"}</dd></div>
        </dl>
        {f.sc.origins["launch.altitude_m"] === "default" && <p className="hint">The height is ground elevation above mean sea level{elevation !== null && Math.abs(elevation - l.altitude_m) < 1 ? " from Open-Meteo" : " for the place you chose"}. The ellipsoid differs from sea level by up to about 100 m, so enter a surveyed height if it matters.</p>}
        <More title="Enter coordinates and heights"><Num p="launch.latitude_deg" label="Latitude" unit="° north" level="required" /><Num p="launch.longitude_deg" label="Longitude" unit="° east" level="required" /><Num p="launch.altitude_m" label="Launch height" unit="m" empty={0} /><Num p="landing_height_m" label="Height of the landing surface" unit="m" empty={0} hint="One height for every landing. Terrain is not used." /></More>
      </section>
      <section>
        <h3>Date and time</h3>
        <div className="row end" data-guide="when">
          <div className="field grow when"><label htmlFor="when">{f.sc.launch.mode === "state" ? "At T+0" : "Launch"} <span className="unit">{z ? z.replace(/_/g, " ") : "UTC"}</span></label>
            <input id="when" type="datetime-local" value={Number.isFinite(ms) ? toZone(ms, z) : ""} onChange={(e) => { const v = fromZone(e.target.value, z); launch({ time_utc: Number.isFinite(v) ? new Date(v).toISOString().slice(0, 19) + "Z" : null }); }} /></div>
          {zone && <div className="segmented small" role="group" aria-label="Clock"><button type="button" aria-pressed={local} onClick={() => setLocal(true)}>Local</button><button type="button" aria-pressed={!local} onClick={() => setLocal(false)}>UTC</button></div>}
          <button type="button" className="quiet" onClick={() => launch({ time_utc: new Date(Math.ceil(s.world.now() / 3600000) * 3600000).toISOString().slice(0, 19) + "Z" })}>Use the globe’s time</button>
        </div>
        {errorFor(f.errors, "launch.time_utc") && <p className="error">{errorFor(f.errors, "launch.time_utc")}</p>}
      </section>
      <WeatherSource result={result} models={start.weather_models} />
      {gfs && (wx === null ? <p className="hint">{l.time_utc ? "" : "Set a date and time to load a forecast."}</p> : typeof wx === "string" ? <p className="hint" role="status">{wx}</p> : (
        <dl className="confirm">
          <div><dt>Model</dt><dd>{wx.info.model}</dd></div>
          <div><dt>Valid for</dt><dd>{zoned(Date.parse(wx.info.valid_time_utc), z)}</dd></div>
          <div><dt>Forecast age</dt><dd>Started {utc(wx.info.cycle_utc)}, {ago(Date.now() - Date.parse(wx.info.cycle_utc))} ago. Fetched {utc(wx.info.fetched_at_utc)}</dd></div>
          <div><dt>Coverage</dt><dd>Global, every {wx.info.resolution_deg}°. {wx.info.levels} pressure levels up to {wx.info.top_hpa} hPa, about {metres(Math.max(...wx.profile.altitude_m))}</dd></div>
          <div><dt>At the ground</dt><dd>{wx.surface.wind_mps === null ? "Wind missing" : `${number(wx.surface.wind_mps)} m/s from ${compass(wx.surface.wind_from_deg ?? 0)}`}{wx.surface.gust_mps !== null ? `, gusts ${number(wx.surface.gust_mps)}` : ""}{wx.surface.cloud_percent !== null ? `, cloud ${Math.round(wx.surface.cloud_percent)} %` : ""}</dd></div>
          <div><dt>Uncertainty</dt><dd>{wx.spread ? `Ensemble spread of wind ${number(Math.min(...wx.spread.wind_mps))} to ${number(Math.max(...wx.spread.wind_mps))} m/s over height` : "No ensemble spread for this time"}</dd></div>
          {wx.info.missing.length > 0 && <div><dt>Missing</dt><dd>{wx.info.missing.join(", ")}</dd></div>}
        </dl>
      ))}
    </>
  );
}
