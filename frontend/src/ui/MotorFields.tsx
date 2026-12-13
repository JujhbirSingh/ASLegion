import { mass, number, quantity } from "../format";
import { Explain } from "./Glass";
import { motor } from "../scenario";
import type { Motor, Part, SimResult } from "../types";
import { Choice, errorFor, More, Num, Rows, Text, TriggerField, useForm } from "./fields";

const METHODS: [Motor["method"], string][] = [
  ["isp", "Specific impulse and mass flow"], ["thrust_curve", "Thrust curve"], ["engine", "Exhaust velocity and nozzle"], ["observed", "Measurements before and after the burn"], ["unknown", "Unknown"],
];
const PROPELLANTS = ["APCP solid", "Double-base solid", "RP-1 and liquid oxygen", "Liquid hydrogen and liquid oxygen", "Methane and liquid oxygen", "MMH and N₂O₄", "Aerozine 50 and N₂O₄", "Hydrazine", "HTPB and nitrous oxide"];

export function MotorFields({ p, c, result }: { p: string; c: Part; result: SimResult | null }) {
  const f = useForm();
  const m = c.motor, q = `${p}.motor`;
  if (!m) return <section><h4>Motor</h4><button type="button" className="quiet" onClick={() => f.set(q, motor())}>Add a motor</button></section>;
  const burn = result?.burns.find((b) => b.part === c.id);
  const obs = result?.observed_burns.find((b) => b.part === c.id);
  const each = c.attach === "strapped" && c.count > 1 ? " each" : "";
  const error = f.errors.get(q) ?? f.errors.get(`${q}.method`);
  const known = m.method !== "unknown";
  return (
    <section>
      <h4>Motor</h4>
      <div className="grid2">
        <div className="wide"><Choice p={`${q}.method`} label="What you know about it" options={METHODS} /></div>
        {error && <p className="error wide" role="alert">{error}</p>}
        {!known && (
          <p className="hint wide">An unknown motor cannot be flown, because nothing sets its thrust. If you have speeds or masses from before and after the burn, choose that option. Or start the flight after the burn, under Launch.</p>
        )}
        {m.method === "isp" && <>
          <Num p={`${q}.isp_s`} label="Specific impulse" unit="s" need />
          <Reference q={q} />
        </>}
        {m.method === "thrust_curve" && <>
          <Rows p={`${q}.thrust_curve`} label={`Thrust${each}`} columns={["seconds", "newtons"]} need />
          <Reference q={q} />
        </>}
        {m.method === "engine" && <>
          <Num p={`${q}.exhaust_velocity_mps`} label="Exhaust velocity" unit="m/s" need />
          <Num p={`${q}.exit_pressure_pa`} label="Exit pressure" unit="kPa" scale={1000} hint="With the exit area, adds pressure thrust" />
        </>}
        {m.method === "observed" && <>
          <p className="hint wide">Mean thrust is adjusted until the simulated burnout speed matches yours. The result is an estimate, and it absorbs any error in drag and mass.</p>
          <Num p={`${q}.observed.duration_s`} label="Burn duration" unit="s" need />
          <Num p={`${q}.observed.speed_after_mps`} label="Speed at burnout" unit="m/s" need hint="Relative to the ground" />
          <Num p={`${q}.observed.mass_before_kg`} label="Vehicle mass before" unit="kg" need />
          <Num p={`${q}.observed.mass_after_kg`} label="Vehicle mass after" unit="kg" need />
          <Num p={`${q}.observed.speed_sigma_mps`} label="Error of that speed" unit="± m/s" hint="One standard deviation" />
        </>}
        {known && m.method !== "observed" && <>
          <Num p={`${q}.propellant_mass_kg`} label="Propellant mass" unit={`kg${each}`} need />
          {m.method !== "thrust_curve" && <Num p={`${q}.burn_duration_s`} label="Burn duration" unit="s" hint="Or enter the mass flow below" />}
        </>}
        {known && <TriggerField p={`${q}.ignition`} label="Ignites" what="ignition" kinds={["time", "after", "altitude"]} />}
      </div>
      {obs && (
        <p className="result-note">
          Estimated mean thrust {quantity(obs.thrust_n, "N")}{obs.thrust_sigma_n ? ` ± ${quantity(obs.thrust_sigma_n, "N")}` : ""}, which implies a specific impulse of {number(obs.specific_impulse_s)} s. Informed by the burn duration, the speed at burnout{m.observed.speed_sigma_mps ? ` (± ${number(m.observed.speed_sigma_mps)} m/s)` : ""} and the masses before and after. {obs.note}
        </p>
      )}
      {burn && !obs && (
        <p className="result-note">
          In the last flight: {number(burn.isp_vac_s)} s vacuum specific impulse, {mass(burn.used_kg)} burned in {number(burn.duration_s)} s
          {burn.ideal_dv_mps ? `. Ideal speed gain ${number(burn.ideal_dv_mps)} m/s, before gravity and drag` : ""}. {burn.notes.join(" ")}
        </p>
      )}
      <More title="Propellant" note={m.propellant.name || "unknown"}>
        <div className="field wide">
          <label htmlFor={`${q}-name`}>Propellant</label>
          <input id={`${q}-name`} list="propellants" placeholder="Unknown" value={m.propellant.name} onChange={(e) => f.set(`${q}.propellant.name`, e.target.value)} />
          <datalist id="propellants">{PROPELLANTS.map((n) => <option key={n} value={n} />)}</datalist>
          <Explain>The name does not fill in specific impulse or thrust. Those depend on the engine, so enter them from its data.</Explain>
        </div>
        <Choice p={`${q}.propellant.state`} label="Kind" options={[["unknown", "Unknown"], ["solid", "Solid"], ["liquid", "Liquid"], ["hybrid", "Hybrid"]]} hint="Sets how its mass moves as it burns" />
        <Text p={`${q}.propellant.grade`} label="Grade or composition" />
        <Num p={`${q}.propellant.mixture_ratio`} label="Mixture ratio" unit="oxidiser / fuel" hint="Recorded, not used" />
        <Num p={`${q}.propellant.density_kg_m3`} label="Density" unit="kg/m³" hint="Recorded, not used" />
        <Num p={`${q}.propellant.chamber_pressure_pa`} label="Chamber pressure" unit="MPa" scale={1e6} hint="Recorded, not used" />
        <Num p={`${q}.propellant_cg_m`} label="Propellant centre" unit="m from the base" hint="Empty: estimated" />
        <Num p={`${q}.propellant_length_m`} label="Propellant length" unit="m" hint="Empty: estimated" />
        <div className="wide"><Text p={`${q}.propellant.source`} label="Source of the propellant data" /></div>
      </More>
      <More title="Nozzle and mass flow" note={m.exit_area_m2 === null ? "exit area unknown" : "entered"}>
        <Num p={`${q}.exit_area_m2`} label="Nozzle exit area" unit="m²" hint="Lets thrust change with air pressure" />
        {(m.method === "isp" || m.method === "engine") && <Num p={`${q}.mass_flow_kg_s`} label="Mass flow" unit="kg/s" hint="Empty: propellant mass over burn duration" />}
        {m.method === "thrust_curve" && <Num p={`${q}.isp_s`} label="Specific impulse" unit="s" hint="Empty: all propellant is used by the end of the curve" />}
        {known && m.method !== "observed" && <Rows p={`${q}.mass_flow_curve`} label="Mass flow curve" columns={["seconds", "kg/s"]} />}
        <Num p={`${q}.gimbal_deg`} label="Nozzle can turn" unit="°" empty={0} hint="Needed for steering by thrust" />
        <Num p={`${q}.misalignment_deg`} label="Thrust misalignment" unit="°" empty={0} />
        <Num p={`${q}.misalignment_direction_deg`} label="Misalignment direction" unit="° around body" empty={0} />
        <Num p={`${q}.thrust_offset_m`} label="Thrust line offset" unit="m" hint="Empty: on the centre line" />
        {m.thrust_offset_m !== null && <Num p={`${q}.thrust_offset_direction_deg`} label="Offset direction" unit="° around body" empty={0} />}
      </More>
      {errorFor(f.errors, `${q}.ignition`) && m.ignition.kind === "never" && <p className="error">{errorFor(f.errors, `${q}.ignition`)}</p>}
      <button type="button" className="quiet" onClick={() => f.set(q, null)}>Remove the motor</button>
    </section>
  );
}

const Reference = ({ q }: { q: string }) => (
  <Choice p={`${q}.reference`} label="Measured" options={[["vacuum", "In vacuum"], ["sea_level", "At sea level"]]} hint="Sea level is converted with the exit area" />
);
