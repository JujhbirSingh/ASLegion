import { useState } from "react";
import { Explain } from "./Glass";
import { mass, number, partColour } from "../format";
import { aero, newPart, removePart, trigger, TYPE_NAMES } from "../scenario";
import type { Fins, Material, Part, PartType, SimResult } from "../types";
import { Check, Choice, errorFor, More, Num, Rows, Text, TriggerField, useForm } from "./fields";
import { MotorFields } from "./MotorFields";
import { VehicleDrawing } from "./VehicleDrawing";

const NO_MATERIAL: Material = { name: "", density_kg_m3: null, specific_heat_j_kgk: null, conductivity_w_mk: null, emissivity: null, melt_start_k: null, source: "" };

export function RocketTab({ result, materials, open, onOpen }: { result: SimResult | null; materials: Material[]; open: string | null; onOpen: (id: string | null) => void }) {
  const f = useForm();
  const parts = f.sc.vehicle.components;
  const [adding, setAdding] = useState(false);
  const write = (components: Part[]) => f.set("vehicle.components", components);
  const move = (i: number, d: number) => {
    const next = [...parts];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    if (next[0].attach !== "inline") next[0] = { ...next[0], attach: "inline", count: 1 };
    write(next);
  };
  const add = (type: PartType) => { const p = newPart(type, parts); write([...parts, p]); onOpen(p.id); setAdding(false); };
  const total = parts.reduce((s, p) => s + (p.attach === "strapped" ? p.count : 1) * ((p.dry_mass_kg ?? 0) + (p.motor?.propellant_mass_kg ?? 0)), 0);
  const gaps = parts.some((p) => p.dry_mass_kg === null || (p.motor && p.motor.method !== "observed" && p.motor.propellant_mass_kg === null));
  return (
    <>
      <VehicleDrawing parts={parts} open={open} onOpen={onOpen} />
      <Text p="vehicle.name" label="Rocket name" />
      <section>
        <div className="head-row">
          <h3>Parts, nose first</h3>
          <button type="button" className={adding ? "quiet on" : "quiet"} aria-expanded={adding} onClick={() => setAdding(!adding)}>Add a part</button>
        </div>
        {adding && (
          <div className="type-grid">
            {(Object.keys(TYPE_NAMES) as PartType[]).map((t) => <button key={t} type="button" className="quiet" onClick={() => add(t)}>{TYPE_NAMES[t]}</button>)}
            <Explain>A new part goes on the nose, except boosters, which attach to the side of the part below. Its values start as unknown.</Explain>
          </div>
        )}
        <ol className="stages">
          {parts.map((c, i) => ({ c, i })).reverse().map(({ c, i }) => {
            const bad = errorFor(f.errors, `vehicle.components.${i}`);
            const on = open === c.id;
            return (
              <li key={c.id}>
                <div className="part-row">
                  <button type="button" className="stage-head" aria-expanded={on} onClick={() => onOpen(on ? null : c.id)}>
                    <span className="swatch" style={{ background: partColour(i) }}>{i + 1}</span>
                    <span className="name">{c.name}{c.attach === "strapped" && c.count > 1 ? ` × ${c.count}` : ""}</span>
                    <span className="figures">{summary(c)}</span>
                    {bad && !on && <span className="error">{bad}</span>}
                  </button>
                  <span className="movers">
                    <button type="button" aria-label={`Move ${c.name} towards the nose`} title="Towards the nose" disabled={i === parts.length - 1} onClick={() => move(i, 1)}><Arrow up /></button>
                    <button type="button" aria-label={`Move ${c.name} towards the base`} title="Towards the base" disabled={i === 0} onClick={() => move(i, -1)}><Arrow /></button>
                  </span>
                </div>
                {on && <PartEditor i={i} c={c} result={result} materials={materials} onRemove={parts.length > 1 ? () => { f.change(removePart(f.sc, c.id)); onOpen(null); } : undefined} />}
              </li>
            );
          })}
        </ol>
        <p className="totals">{mass(total)} at liftoff{gaps ? ", without the unknown masses" : ""}</p>
        {errorFor(f.errors, "vehicle") && ![...f.errors.keys()].some((k) => k.startsWith("vehicle.components.")) && <p className="error" role="alert">{errorFor(f.errors, "vehicle")}</p>}
      </section>
      <JoinedAero />
    </>
  );
}

const Arrow = ({ up }: { up?: boolean }) => <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d={up ? "M8 3v10M3.5 7.5 8 3l4.5 4.5" : "M8 13V3M3.5 8.5 8 13l4.5-4.5"} fill="none" stroke="currentColor" strokeWidth="2" /></svg>;

function summary(c: Part) {
  const dry = c.dry_mass_kg === null ? "Dry mass unknown" : `${mass(c.dry_mass_kg)} dry`;
  if (!c.motor) return `${dry}, no motor`;
  return `${dry}, ${c.motor.propellant_mass_kg === null ? (c.motor.method === "observed" ? "motor from measurements" : "propellant unknown") : `${mass(c.motor.propellant_mass_kg)} propellant`}`;
}

function JoinedAero() {
  const f = useForm();
  const a = f.sc.vehicle.ascent_aero;
  return (
    <details className="more">
      <summary>Air data for the joined rocket<span>{a ? "entered" : "from the outline"}</span></summary>
      <Explain>Use wind-tunnel or published coefficients for the whole rocket when you have them. Otherwise they are estimated from the outline.</Explain>
      <button type="button" className="quiet" onClick={() => f.set("vehicle.ascent_aero", a ? null : aero({ method: "mach_table" }))}>{a ? "Use the outline instead" : "Enter coefficients"}</button>
      {a && <div className="grid2"><AeroFields p="vehicle.ascent_aero" joined /></div>}
    </details>
  );
}

export function AeroFields({ p, joined }: { p: string; joined?: boolean }) {
  const f = useForm();
  const m = f.get(`${p}.method`) as string;
  return (
    <>
      <div className="wide">
        <Choice p={`${p}.method`} label="Drag and lift come from"
          options={[["geometry", "The outline (estimate)"], ["constant", "One drag coefficient"], ["mach_table", "Drag coefficient against Mach"], ["polar", "Full table with angle of attack"], ["none", "No air forces"]]}
          hint={m === "constant" || m === "mach_table" ? "Drag only. Without lift, the air neither steadies nor turns the body." : m === "geometry" ? "A clean shape. Protrusions, gaps and plumes are not included." : undefined} />
      </div>
      {m === "constant" && <Num p={`${p}.drag_coefficient`} label="Drag coefficient" need />}
      {m === "mach_table" && <Rows p={`${p}.mach_table`} label="Drag coefficient" columns={["Mach", "CD"]} need />}
      {m === "polar" && (
        <Rows p={`${p}.polar`} label="Coefficients" columns={["Mach", "angle", "CD", "CL", "Cm"]} need
          hint="Angle of attack from 0 to 180°. CL acts across the airflow. Cm is positive nose-up. Values are interpolated between rows and held beyond the first and last Mach number." />
      )}
      {m !== "none" && <>
        <Num p={`${p}.reference_area_m2`} label="Reference area" unit="m²" hint="Empty: frontal area" />
        <Num p={`${p}.reference_length_m`} label="Reference length" unit="m" hint="Empty: diameter" />
      </>}
      {m === "polar" && <Num p={`${p}.moment_reference_m`} label="Moment point" unit="m from the base" hint={joined ? "Base of the rocket" : "Base of this part"} />}
      {(m === "polar" || m === "geometry") && <>
        <Num p={`${p}.pitch_damping`} label="Pitch damping Cmq" hint="Per qL/2V" />
        <Num p={`${p}.roll_damping`} label="Roll damping Clp" hint="Per pL/2V" />
      </>}
      <div className="wide"><Text p={`${p}.source`} label="Where these values come from" /></div>
    </>
  );
}

/** Material values. Choosing a listed material fills density and thermal values with their source, and nothing about strength or drag. */
export function MaterialFields({ p, c, materials }: { p: string; c: Part; materials: Material[] }) {
  const f = useForm();
  return (
    <>
      <div className="field wide">
        <label htmlFor={`${p}-mat`}>Fill from a listed material</label>
        <select id={`${p}-mat`} value={materials.some((m) => m.name === c.material.name) ? c.material.name : ""}
          onChange={(e) => { const m = materials.find((x) => x.name === e.target.value); f.tagged(`${p}.material`, { ...(m ?? NO_MATERIAL) }, m ? "default" : null); }}>
          <option value="">Unknown, or entered below</option>{materials.map((m) => <option key={m.name}>{m.name}</option>)}
        </select>
        <Explain>The material sets wall heating only. It does not set strength or drag, or decide whether the part breaks.</Explain>
      </div>
      <Num p={`${p}.material.density_kg_m3`} label="Density" unit="kg/m³" />
      <Num p={`${p}.material.specific_heat_j_kgk`} label="Specific heat" unit="J/(kg·K)" />
      <Num p={`${p}.material.conductivity_w_mk`} label="Conductivity" unit="W/(m·K)" />
      <Num p={`${p}.material.emissivity`} label="Emissivity" unit="0 to 1" />
      <Num p={`${p}.material.melt_start_k`} label="Melting starts" unit="K" />
      <div className="wide"><Text p={`${p}.material.source`} label="Source of the material values" /></div>
    </>
  );
}

function PartEditor({ i, c, result, materials, onRemove }: { i: number; c: Part; result: SimResult | null; materials: Material[]; onRemove?: () => void }) {
  const f = useForm();
  const p = `vehicle.components.${i}`;
  const unit = result?.parts.find((u) => u.part === c.id);
  const sized = c.aero.method === "geometry";
  const limited = Object.entries(c.limits).some(([k, v]) => k !== "source" && v !== null);
  const own = f.errors.get(p);
  return (
    <div className="part-body">
      {own && <p className="error" role="alert">{own}</p>}
      <div className="grid2">
        <Text p={`${p}.name`} label="Name" />
        <Choice p={`${p}.type`} label="Type" options={Object.entries(TYPE_NAMES) as [PartType, string][]} />
        <Num p={`${p}.stage`} label="Stage" empty={1} />
        {i > 0 && <Choice p={`${p}.attach`} label="Position" options={[["inline", "On top"], ["strapped", "On the side"], ["enclosing", "Inside the part below"]]} />}
        {c.attach === "strapped" && <Num p={`${p}.count`} label="How many" empty={1} hint="Spread evenly around" />}
        <Num p={`${p}.length_m`} label="Length" unit="m" need={sized} />
        <Num p={`${p}.diameter_m`} label="Diameter" unit="m" need={sized} />
        <Num p={`${p}.dry_mass_kg`} label="Dry mass" unit={c.attach === "strapped" && c.count > 1 ? "kg each" : "kg"} need />
        <Choice p={`${p}.shape`} label="Shape" options={[["cylinder", "Cylinder"], ["cone", "Cone"], ["ogive", "Ogive"], ["frustum", "Cut cone"]]} />
      </div>
      <MotorFields p={p} c={c} result={result} />
      <section>
        <h4>Separation</h4>
        <div className="grid2">
          <TriggerField p={`${p}.separation.trigger`} label={c.attach === "inline" ? "This part leaves, with everything below it" : "This part leaves"} what="separation" never="Stays attached" />
          {c.separation.trigger.kind !== "never" && <Num p={`${p}.separation.speed_mps`} label="Separation speed" unit="m/s" hint="Between the two pieces" />}
        </div>
      </section>

      <div className="advanced">
        <p className="hint">The groups below improve the result. Leave unknown values empty.</p>
        <More title="Shape and mass distribution" note={c.inertia_kg_m2 && c.cg_m !== null ? "entered" : "estimated"}>
          {c.shape === "cylinder" && <Choice p={`${p}.nose`} label="Nose" options={[["flat", "Flat"], ["cone", "Cone"], ["ogive", "Ogive"], ["hemisphere", "Half sphere"]]} />}
          {c.shape === "cylinder" && c.nose !== "flat" && <Num p={`${p}.nose_length_m`} label="Nose length" unit="m" hint="Included in the length" />}
          {c.shape === "frustum" && <Num p={`${p}.top_diameter_m`} label="Top diameter" unit="m" />}
          {c.attach !== "inline" && <Num p={`${p}.base_offset_m`} label="Base height" unit="m" empty={0} hint="Above the base of the part that carries it" />}
          {c.attach === "strapped" && <Num p={`${p}.radial_offset_m`} label="Distance from centre line" unit="m" hint="Empty: touching" />}
          <Num p={`${p}.cg_m`} label="Dry centre of mass" unit="m from the base" hint={unit && c.cg_m === null ? `Estimated at ${number(unit.cg[0] - unit.x0)} m` : undefined} />
          <Num p={`${p}.cg_offset_y_m`} label="Centre of mass, right" unit="m" empty={0} />
          <Num p={`${p}.cg_offset_z_m`} label="Centre of mass, down" unit="m" empty={0} />
          <Inertia p={`${p}.inertia_kg_m2`} value={c.inertia_kg_m2} estimate={unit?.inertia ?? null} />
        </More>
        <More title="Air forces and fins" note={{ geometry: "estimated from shape", constant: "entered", mach_table: "entered", polar: "entered", none: "off" }[c.aero.method]}>
          <AeroFields p={`${p}.aero`} />
          <FinFields p={`${p}.fins`} fins={c.fins} d={c.diameter_m ?? 1} />
        </More>
        <More title="Separation push and spin" note={c.separation.tip_off_dps || c.separation.impulse_ns !== null ? "entered" : "straight, no spin"}>
          <Num p={`${p}.separation.impulse_ns`} label="Separation impulse" unit="N·s" hint="Used when the speed is empty" />
          <Num p={`${p}.separation.direction_deg`} label="Direction" unit="° from the nose" empty={180} hint="180 is straight back, 90 sideways" />
          <Num p={`${p}.separation.clock_deg`} label="Around the body" unit="°" empty={0} hint={c.attach === "strapped" ? "0 is outwards" : "0 is down, 90 right"} />
          <Vector p={`${p}.separation.tip_off_dps`} label="Spin given to this part" unit="°/s" names={["Roll", "Pitch", "Yaw"]} nullable />
        </More>
        <More title="Heating and material" note={c.material.name || (c.thermal.nose_radius_m ? "entered" : "unknown")}>
          <Num p={`${p}.thermal.nose_radius_m`} label="Nose radius" unit="m" hint="Needed for heat flux" />
          <Num p={`${p}.thermal.wall_thickness_m`} label="Wall thickness" unit="mm" scale={0.001} hint="Needed for wall temperature" />
          <MaterialFields p={p} c={c} materials={materials} />
          <Num p={`${p}.thermal.initial_temperature_k`} label="Starting temperature" unit="K" />
        </More>
        <More title="Parachute" note={c.parachute ? "fitted" : "none"}>
          <div className="wide">
            <button type="button" className="quiet" onClick={() => f.set(`${p}.parachute`, c.parachute ? null : { drag_area_m2: null, trigger: trigger({ kind: "altitude", altitude_m: 3000 }), fill_time_s: null, attach_m: null })}>
              {c.parachute ? "Remove the parachute" : "Add a parachute"}
            </button>
          </div>
          {c.parachute && <>
            <Num p={`${p}.parachute.drag_area_m2`} label="Drag area" unit="CD × m²" need />
            <Num p={`${p}.parachute.fill_time_s`} label="Opening time" unit="s" />
            <TriggerField p={`${p}.parachute.trigger`} label="Opens" what="opening" kinds={["time", "after", "altitude"]} />
          </>}
        </More>
        <More title="Load limits" note={limited ? "entered" : "unknown"}>
          <p className="hint wide">Enter only values from tests or documents. Without them the app cannot say whether this part survives.</p>
          <Num p={`${p}.limits.dynamic_pressure_pa`} label="Dynamic pressure" unit="kPa" scale={1000} />
          <Num p={`${p}.limits.q_alpha_pa_rad`} label="Pressure × angle" unit="kPa·rad" scale={1000} />
          <Num p={`${p}.limits.axial_g`} label="Axial load" unit="g" />
          <Num p={`${p}.limits.lateral_g`} label="Lateral load" unit="g" />
          <Num p={`${p}.limits.aero_moment_nm`} label="Air moment" unit="kN·m" scale={1000} />
          <Num p={`${p}.limits.wall_temperature_k`} label="Wall temperature" unit="K" />
          <Num p={`${p}.limits.impact_speed_mps`} label="Landing speed it survives" unit="m/s" />
          <div className="wide"><Text p={`${p}.limits.source`} label="Source of these limits" /></div>
          <div className="wide"><Check p={`${p}.breakup.on_limit`} label="Break up when a limit is passed" hint="Otherwise the event is only reported." /></div>
        </More>
      </div>
      <div className="wide"><Text p={`${p}.notes`} label="Notes" /></div>
      {onRemove && <button type="button" className="quiet remove" onClick={onRemove}>Remove {c.name}</button>}
    </div>
  );
}

export function FinFields({ p, fins, d }: { p: string; fins: Fins | null; d: number }) {
  const f = useForm();
  return (
    <>
      <div className="wide">
        <button type="button" className="quiet" onClick={() => f.set(p, fins ? null : { count: 4, root_chord_m: d, tip_chord_m: d / 2, span_m: d, sweep_m: d / 2, position_m: 0 })}>{fins ? "Remove the fins" : "Add fins"}</button>
        {!fins && <p className="hint">Starts with four fins one diameter wide, to change to your own.</p>}
      </div>
      {fins && <>
        <Num p={`${p}.count`} label="Number of fins" empty={4} />
        <Num p={`${p}.span_m`} label="Span of one fin" unit="m" empty={d} />
        <Num p={`${p}.root_chord_m`} label="Chord at the body" unit="m" empty={d} />
        <Num p={`${p}.tip_chord_m`} label="Chord at the tip" unit="m" empty={0} />
        <Num p={`${p}.sweep_m`} label="Leading edge sweep" unit="m" empty={0} />
        <Num p={`${p}.position_m`} label="Rear edge" unit="m from the base" empty={0} />
      </>}
    </>
  );
}

function Inertia({ p, value, estimate }: { p: string; value: number[] | null; estimate: number[] | null }) {
  const f = useForm();
  if (!value) return (
    <div className="wide">
      <p className="hint">{estimate ? `Moments of inertia are estimated from shape and mass: ${estimate.map((v) => number(v)).join(", ")} kg·m² about x, y and z.` : "Moments of inertia are estimated from shape and mass."}</p>
      <button type="button" className="quiet" onClick={() => f.set(p, [...(estimate?.map((v) => Math.round(v)) ?? [1, 1, 1]), 0, 0, 0])}>Enter moments of inertia</button>
    </div>
  );
  const error = f.errors.get(p);
  return (
    <div className="wide">
      <Vector p={p} label="Dry inertia about its centre of mass" unit="kg·m²" names={["xx", "yy", "zz", "xy", "xz", "yz"]} />
      {error && <p className="error" role="alert">{error}</p>}
      <button type="button" className="quiet" onClick={() => f.set(p, null)}>Use the estimate</button>
    </div>
  );
}

export function Vector({ p, label, unit, names, nullable }: { p: string; label: string; unit: string; names: string[]; nullable?: boolean }) {
  const f = useForm();
  const v = f.get(p) as number[] | null;
  return (
    <fieldset className="vector wide">
      <legend>{label} <span className="unit">{unit}</span></legend>
      {v ? names.map((n, i) => <Num key={n} p={`${p}.${i}`} label={n} empty={0} />) : <button type="button" className="quiet wide" onClick={() => f.set(p, names.map(() => 0))}>Unknown, taken as zero. Enter values</button>}
      {v && nullable && <button type="button" className="quiet wide" onClick={() => f.set(p, null)}>Set to unknown</button>}
    </fieldset>
  );
}
