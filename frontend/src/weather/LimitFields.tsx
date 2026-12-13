import { useId } from "react";
import type { Limits } from "../types";
import { NumberInput } from "../ui/fields";
import { START_LIMITS } from "./limits";

const FIELDS: [keyof Limits, string, string, number, boolean?][] = [
  ["surface_wind_mps", "Surface wind", "m/s", 1], ["gust_mps", "Gusts", "m/s", 1], ["aloft_wind_mps", "Wind aloft", "m/s", 1], ["aloft_top_m", "Check wind up to", "km", 1000], ["rain_mm_h", "Precipitation", "mm/h", 1], ["cloud_percent", "Cloud cover", "%", 1],
  ["visibility_m", "Visibility, at least", "km", 1000], ["storm_km", "Distance from storms, at least", "km", 1], ["storm_dbz", "A storm is an echo above", "dBZ", 1], ["cape_j_kg", "Storm energy (CAPE)", "J/kg", 1],
  ["path_wind_mps", "Wind along the flight", "m/s", 1, true], ["landing_wind_mps", "Wind at landing", "m/s", 1, true], ["wind_drift_m", "Drift by wind", "km", 1000, true],
];
const ALWAYS = ["aloft_top_m", "storm_dbz"];

/** Adjustable limits. An empty limit is not checked. */
export function LimitFields({ value, onChange, flight }: { value: Limits; onChange: (l: Limits) => void; flight?: boolean }) {
  const id = useId();
  return (
    <>
      <div className="grid2">{FIELDS.filter((x) => flight || !x[4]).map(([k, label, unit, scale]) => (
        <div key={k} className="field"><label htmlFor={`${id}${k}`}>{label} <span className="unit">{unit}</span></label>
          <NumberInput id={`${id}${k}`} value={value[k]} scale={scale} placeholder={ALWAYS.includes(k) ? String((START_LIMITS[k] ?? 0) / scale) : "Not checked"} onChange={(v) => onChange({ ...value, [k]: v !== null && v < 0 ? null : v ?? (ALWAYS.includes(k) ? START_LIMITS[k] : null) })} /></div>
      ))}</div>
      <button type="button" className="link gap" onClick={() => onChange(START_LIMITS)}>Restore the starting limits</button>
    </>
  );
}
