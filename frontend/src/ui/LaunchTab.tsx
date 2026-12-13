import { useState } from "react";
import { Explain } from "./Glass";
import { compass, number, utc } from "../format";
import type { Checks, PhysicsKey, Scenario, SimResult, WeatherLevel } from "../types";
import { AirChart } from "./AirChart";
import { Check, Choice, errorFor, Field, More, Num, NumberInput, Rows, useForm } from "./fields";
import { Vector } from "./RocketTab";

export const PHYSICS: [PhysicsKey, string, string][] = [
  ["wind", "Wind", "Off: no drift. Landing points ignore the weather."],
  ["aerodynamics", "Air forces", "Off: no drag, lift or air moments. Everything follows a vacuum arc."],
  ["rotation", "Rotation (six degrees of freedom)", "Off: objects become points. No attitude, tumbling or lift."],
  ["earth_rotation", "Earth's rotation", "Off: no Coriolis effect and no eastward start speed."],
  ["j2", "Earth's flattening in gravity", "Off: gravity is a plain central field."],
  ["variable_mass", "Changing inertia while burning", "Off: mass still falls, but the extra rotation terms are dropped."],
  ["limits", "Load limits", "Off: limits you entered are ignored."],
  ["heating", "Nose heating", "Off: no heat flux or wall temperature."],
];

export function LaunchTab({ result, models, picking, checks, onPick }: {
  result: SimResult | null; models: { id: string; name: string }[]; picking: boolean; checks: Checks | null; onPick: () => void;
}) {
  const f = useForm();
  const s = f.sc, l = s.launch;
  const inFlight = l.mode === "state";
  return (
    <>
      <section>
        <h3>{inFlight ? "Starting point" : "Launch site"}</h3>
        <button type="button" className={picking ? "quiet on" : "quiet"} aria-pressed={picking} onClick={onPick}>{picking ? "Click the globe, or press to cancel" : "Pick on the globe"}</button>
        <div className="grid2 gap">
          <Num p="launch.latitude_deg" label="Latitude" unit="° north" need />
          <Num p="launch.longitude_deg" label="Longitude" unit="° east" need />
          <Num p="launch.altitude_m" label="Height" unit="m" empty={0} hint="Above the WGS 84 ellipsoid" />
          <Choice p="launch.mode" label="Flight starts" options={[["pad", "On the pad, at rest"], ["state", "In flight"]]} />
        </div>
      </section>
      <section>
        <h3>Time</h3>
        <Field label={inFlight ? "Date and time at T+0" : "Launch date and time"} unit="UTC" id="launch-time" error={errorFor(f.errors, "launch.time_utc")}
          hint={l.time_utc ? undefined : "Without a time there is no forecast to use."}>
          <input id="launch-time" type="datetime-local" value={l.time_utc?.slice(0, 16) ?? ""} onChange={(e) => f.set("launch.time_utc", e.target.value ? `${e.target.value}:00Z` : null)} />
        </Field>
      </section>
      <Direction />
      <Steering />
      <WeatherSource result={result} models={models} />
      <section>
        <details className="more">
          <summary>Physics switches<span>{PHYSICS.filter(([k]) => !s.physics[k]).length ? `${PHYSICS.filter(([k]) => !s.physics[k]).length} off` : "all on"}</span></summary>
          <p className="hint">Turn a part of the physics off to see what it does. {checks ? "The distances show how far the landing points move without it." : "Solver checks, under Methods, measure each effect for your rocket."}</p>
          <div className="switches">
            {PHYSICS.map(([k, label, note]) => <Check key={k} p={`physics.${k}`} label={label} hint={<>{note}{effect(checks, k)}</>} />)}
          </div>
        </details>
        <details className="more">
          <summary>Landing height and time limit<span>{number(s.landing_height_m)} m</span></summary>
          <div className="grid2">
            <Num p="landing_height_m" label="Surface height" unit="m" empty={0} hint="One height for every landing. Terrain is not used." />
            <Num p="max_flight_time_s" label="Stop after" unit="s" empty={7200} />
          </div>
        </details>
      </section>
    </>
  );
}

export function Direction() {
  const { sc } = useForm(), inFlight = sc.launch.mode === "state";
  return (
      <section>
        <h3>{inFlight ? "State at T+0" : "Direction"}</h3>
        <div className="grid2">
          {inFlight && <>
            <Num p="launch.speed_mps" label="Speed" unit="m/s" need hint="Relative to the ground" />
            <Num p="launch.flight_path_deg" label="Climb angle" unit="° above horizon" need />
            <Num p="launch.course_deg" label="Course" unit="° from north" need />
          </>}
          <Num p="launch.azimuth_deg" label={inFlight ? "Nose heading" : "Launch direction"} unit="° from true north" empty={90} />
          <Num p="launch.elevation_deg" label="Nose elevation" unit="° above horizon" empty={90} />
          <Num p="launch.roll_deg" label="Roll" unit="°" empty={0} />
          {!inFlight && <Num p="launch.rail_length_m" label="Rail length" unit="m" hint="Empty: no rail" />}
          {inFlight && <Vector p="launch.rates_dps" label="Rotation at T+0, body axes" unit="°/s" names={["Roll", "Pitch", "Yaw"]} />}
        </div>
      </section>
  );
}

function effect(c: Checks | null, k: PhysicsKey) {
  const e = c?.effects.find((x) => x.key === k);
  if (!e?.shift_m) return null;
  const v = Object.values(e.shift_m).filter((x): x is number => x !== null);
  return v.length ? <strong> Up to {Math.max(...v) >= 1000 ? `${(Math.max(...v) / 1000).toFixed(1)} km` : `${Math.max(...v).toFixed(0)} m`}.</strong> : null;
}

export function Steering() {
  const f = useForm();
  const m = f.sc.steering.mode;
  const names: Record<Scenario["steering"]["mode"], string> = { none: "none", hold: "hold direction", gravity_turn: "gravity turn", program: "pitch program" };
  return (
    <section>
      <details className="more">
        <summary>Steering<span>{names[m]}</span></summary>
        <Explain>Steering turns the motor's nozzle, or uses thrusters, to point the rocket. It needs a nozzle that can turn or a thruster moment.</Explain>
        <div className="grid2">
          <div className="wide"><Choice p="steering.mode" label="The rocket" options={[["none", "Is not steered"], ["hold", "Holds its launch direction"], ["gravity_turn", "Tips over, then follows its path"], ["program", "Follows a pitch program"]]}
            hint={m === "gravity_turn" ? "It follows its path over the ground, so wind changes where it goes." : undefined} /></div>
          {m === "program" && <Rows p="steering.program" label="Nose elevation" columns={["seconds", "degrees"]} need hint="Seconds after liftoff. Degrees above the horizon at the launch site." />}
          {m === "gravity_turn" && <>
            <Num p="steering.kick_start_s" label="Tip starts" unit="s" />
            <Num p="steering.kick_duration_s" label="Tip lasts" unit="s" />
            <Num p="steering.kick_deg" label="Tip angle" unit="°" empty={3} />
          </>}
          {m !== "none" && <>
            <Num p="steering.thruster_moment_nm" label="Thruster moment" unit="kN·m" scale={1000} empty={0} />
            <Num p="steering.end_s" label="Steering ends" unit="s" hint="Empty: at the last burnout" />
            <Num p="steering.bandwidth_rad_s" label="Response" unit="rad/s" empty={1} />
            <Num p="steering.damping" label="Damping ratio" empty={0.9} />
          </>}
        </div>
      </details>
    </section>
  );
}

export function WeatherSource({ result, models }: { result: SimResult | null; models: { id: string; name: string }[] }) {
  const f = useForm();
  const s = f.sc.weather, w = result?.weather;
  const value = s.source === "open_meteo" ? s.model : s.source;
  const pick = (v: string) => f.set("weather", { ...s, ...(["noaa_gfs", "standard", "bundled", "custom"].includes(v) ? { source: v } : { source: "open_meteo", model: v }) });
  return (
    <section>
      <h3>Weather and wind</h3>
      <Field label="Weather source" id="weather" p="weather" error={f.errors.get("weather") ?? f.errors.get("weather.source") ?? errorFor(f.errors, "weather.model")}>
        <select id="weather" value={value} onChange={(e) => pick(e.target.value)}>
          <optgroup label="Forecast for the launch time"><option value="noaa_gfs">NOAA GFS, with ensemble spread</option>{models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</optgroup>
          <optgroup label="Fixed">
            <option value="custom">My own wind measurements</option>
            <option value="standard">Standard atmosphere, no wind</option>
            <option value="bundled">Bundled sample weather, synthetic</option>
          </optgroup>
        </select>
      </Field>
      {s.source === "custom" && <Levels />}
      {(s.source === "open_meteo" || s.source === "noaa_gfs") && <div className="gap"><Check p="weather.along_path" label="Also use weather near each landing point" /></div>}
      {w && (
        <div className={w.fallback ? "weather fallback" : "weather"} role="status">
          <strong>{w.model_name}</strong>
          {w.fallback && <p>The chosen forecast could not be used. {w.fallback_reason}</p>}
          {w.valid_time_utc && <p>For {utc(w.valid_time_utc)}, fetched {w.fetched_at_utc ? utc(w.fetched_at_utc) : "earlier"}{w.from_cache ? " and reused from the local cache" : ""}.</p>}
          {w.level_count > 0 && <p>{w.columns.length > 1 ? `${w.columns.length} places along the flight, ` : ""}{w.level_count} levels up to {(w.profile_top_m / 1000).toFixed(0)} km. Above that: standard air, and the top wind fading out.</p>}
          {!!w.missing_columns && <p className="warn">{w.missing_columns} of the places near landing points could not be fetched.</p>}
          {!!w.filled?.length && <p>Missing {w.filled.join(" and ")} values come from the standard atmosphere.</p>}
        </div>
      )}
      {w && <AirChart result={result!} />}
      {w && <More title="How the weather is used"><div className="wide notes-text"><p>{w.interpolation}</p><p>{w.vertical_datum}</p><p>Wind pushes on an object through its airspeed. Light objects with large drag drift the most, and they drift longest high up where wind is strong and the fall is long.</p></div></More>}
    </section>
  );
}

function Levels() {
  const f = useForm();
  const rows = f.sc.weather.custom;
  const [draft, setDraft] = useState(0);
  const set = (i: number, k: keyof WeatherLevel, v: number | null) => f.set("weather.custom", rows.map((r, j) => (j === i ? { ...r, [k]: v ?? (k === "temperature_k" || k === "pressure_pa" ? null : 0) } : r)));
  return (
    <div className="gap">
      <div className="table-scroll"><table className="edit">
        <caption>Wind by height. Temperature and pressure are optional.</caption>
        <thead><tr><th>Height, m</th><th>From, °</th><th>Wind, m/s</th><th>Temp, K</th><th>hPa</th><th><span className="sr">Remove</span></th></tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={`${draft}-${i}`}>
            <td><NumberInput label={`Height, row ${i + 1}`} value={r.altitude_m} placeholder="0" onChange={(v) => set(i, "altitude_m", v)} /></td>
            <td><NumberInput label={`Wind from, row ${i + 1}`} value={r.wind_from_deg} placeholder="0" onChange={(v) => set(i, "wind_from_deg", v)} /></td>
            <td><NumberInput label={`Wind speed, row ${i + 1}`} value={r.wind_mps} placeholder="0" onChange={(v) => set(i, "wind_mps", v)} /></td>
            <td><NumberInput label={`Temperature, row ${i + 1}`} value={r.temperature_k} placeholder="" onChange={(v) => set(i, "temperature_k", v)} /></td>
            <td><NumberInput label={`Pressure, row ${i + 1}`} value={r.pressure_pa} scale={100} placeholder="" onChange={(v) => set(i, "pressure_pa", v)} /></td>
            <td><button type="button" className="close" aria-label={`Remove row ${i + 1}`} onClick={() => { setDraft(draft + 1); f.set("weather.custom", rows.filter((_, j) => j !== i)); }}>×</button></td>
          </tr>
        ))}</tbody>
      </table></div>
      <button type="button" className="quiet" onClick={() => f.set("weather.custom", [...rows, { altitude_m: rows.length ? rows[rows.length - 1].altitude_m + 1000 : 0, wind_from_deg: rows.at(-1)?.wind_from_deg ?? 270, wind_mps: 0, temperature_k: null, pressure_pa: null }])}>Add a height</button>
      {errorFor(f.errors, "weather.custom") && <p className="error" role="alert">{errorFor(f.errors, "weather.custom")}</p>}
      {rows.length > 0 && <p className="hint">Lowest row: wind from the {compass(rows[0].wind_from_deg)}, blowing towards the {compass(rows[0].wind_from_deg + 180)}.</p>}
    </div>
  );
}
