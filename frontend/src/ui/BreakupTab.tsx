import { mass, tplus } from "../format";
import type { FragmentGroup, SimResult } from "../types";
import { Check, errorFor, More, Num, Text, TriggerField, useForm } from "./fields";
import { Vector } from "./RocketTab";

/** Breakup is always the user's scenario: a time, an event, or a limit they entered. */
export function BreakupTab({ result, t, plan, onPlan, onBreakAt }: {
  result: SimResult | null; t: number; plan: number | null; onPlan: (t: number | null) => void; onBreakAt: (t: number | null) => void;
}) {
  const f = useForm();
  const parts = f.sc.vehicle.components;
  const done = result?.events.find((e) => e.kind === "breakup" && e.track === "vehicle");
  return (
    <>
      <p className="lead">Breakup happens when you say so: at a time you observed or want to test, or when a part passes a load limit you entered. The app does not predict it from the material.</p>
      <section>
        <h3>The whole rocket</h3>
        {plan !== null ? (
          <div className="row">
            <button type="button" className="danger" onClick={() => onBreakAt(plan)}>Break up at {tplus(plan)}</button>
            <button type="button" className="quiet" onClick={() => onPlan(null)}>Cancel</button>
            <p className="hint">Drag the red marker on the timeline, or use its arrow keys.</p>
          </div>
        ) : (
          <div className="row">
            <button type="button" className="danger" disabled={!result || t <= 0 || t >= result.tracks[0].end_s} onClick={() => onBreakAt(t)}>Break up now, {tplus(t)}</button>
            <button type="button" className="quiet" disabled={!result} onClick={() => onPlan(Math.min(Math.max(t, 1), result!.tracks[0].end_s - 1))}>Choose on the timeline</button>
          </div>
        )}
        <div className="gap"><TriggerField p="vehicle_breakup" label="Joined parts come apart" what="breakup" /></div>
        {done && <p className="result-note">In this flight the rocket breaks up at {tplus(done.t_s)}. Every part still joined continues on its own path. <button type="button" className="link" onClick={() => onBreakAt(null)}>Remove the breakup</button></p>}
      </section>
      <section>
        <h3>Each part</h3>
        <p className="hint">Set how each part leaves the breakup, and whether it splits into fragments.</p>
        {parts.map((c, i) => {
          const p = `vehicle.components.${i}.breakup`, k = c.breakup;
          const set = (fragments: FragmentGroup[]) => f.set(`${p}.fragments`, fragments);
          const given = k.fragments.reduce((s, g) => s + g.count * (g.mass_kg ?? 0), 0);
          const note = [k.trigger.kind !== "never" && "own breakup", k.on_limit && "breaks at its limit", k.fragments.length && `${k.fragments.reduce((s, g) => s + g.count, 0)} fragments`].filter(Boolean).join(", ") || "stays whole";
          return (
            <More key={c.id} title={c.name} note={note}>
              <TriggerField p={`${p}.trigger`} label="This part breaks on its own" what="breakup" />
              <div className="wide"><Check p={`${p}.on_limit`} label="Break when a load limit is passed" hint="Limits are entered under Rocket, for each part." /></div>
              <Vector p={`${p}.velocity_body_mps`} label="Extra velocity when the rocket breaks up" unit="m/s, body axes" names={["Forward", "Right", "Down"]} />
              <div className="wide">
                <h4>Fragments</h4>
                {!k.fragments.length && <p className="hint">None. The part continues in one piece with its own mass and drag.</p>}
                {k.fragments.map((_, j) => (
                  <fieldset key={j} className="grid2 frag">
                    <Text p={`${p}.fragments.${j}.name`} label="Group" />
                    <Num p={`${p}.fragments.${j}.count`} label="How many" empty={1} />
                    <Num p={`${p}.fragments.${j}.mass_kg`} label="Mass of each" unit="kg" need />
                    <Num p={`${p}.fragments.${j}.mass_spread`} label="Mass spread" unit="of ln(mass)" empty={0} />
                    <Num p={`${p}.fragments.${j}.area_m2`} label="Frontal area" unit="m²" need />
                    <Num p={`${p}.fragments.${j}.drag_coefficient`} label="Drag coefficient" need />
                    <Num p={`${p}.fragments.${j}.speed_spread_mps`} label="Release speed" unit="± m/s" empty={0} hint="Spread in each direction" />
                    <button type="button" className="quiet low" onClick={() => set(k.fragments.filter((_x, n) => n !== j))}>Remove group</button>
                  </fieldset>
                ))}
                <button type="button" className="quiet" onClick={() => set([...k.fragments, { name: `Fragments ${k.fragments.length + 1}`, count: 10, mass_kg: null, mass_spread: 0, area_m2: null, drag_coefficient: null, speed_spread_mps: 0 }])}>Add a group of fragments</button>
                {k.fragments.length > 0 && <p className="hint">Entered: {mass(given)}{c.dry_mass_kg !== null ? ` of ${mass(c.dry_mass_kg)} dry mass` : ""}. Fragments fly as points, without attitude.</p>}
                {errorFor(f.errors, `${p}.fragments`) && <p className="error" role="alert">{errorFor(f.errors, `${p}.fragments`)}</p>}
              </div>
            </More>
          );
        })}
      </section>
    </>
  );
}
