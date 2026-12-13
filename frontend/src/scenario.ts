// Creating, editing and storing scenarios. New parts leave every physical value unknown.
import type { Aero, Motor, Part, PartType, Scenario, Trigger } from "./types";

export const TYPE_NAMES: Record<PartType, string> = {
  booster: "Booster", core: "Core stage", upper: "Upper stage", engine: "Motor or engine", tank: "Fuel and oxidizer tanks", nose: "Nose cone", fairing: "Payload fairing", payload_bay: "Payload bay", payload: "Payload", capsule: "Capsule", recovery: "Recovery equipment", abort: "Abort system", custom: "Custom body",
};

export const trigger = (t: Partial<Trigger> = {}): Trigger => ({ kind: "never", time_s: null, event: "burnout", component: null, delay_s: 0, altitude_m: null, direction: "down", ...t });
export const aero = (a: Partial<Aero> = {}): Aero => ({
  method: "geometry", reference_area_m2: null, reference_length_m: null, moment_reference_m: null, drag_coefficient: null, mach_table: null, polar: null, pitch_damping: null, roll_damping: null, source: "", ...a,
});
export const motor = (m: Partial<Motor> = {}): Motor => ({
  method: "isp", propellant: { name: "", grade: "", state: "unknown", mixture_ratio: null, density_kg_m3: null, chamber_pressure_pa: null, source: "" },
  propellant_mass_kg: null, burn_duration_s: null, thrust_curve: null, mass_flow_curve: null, mass_flow_kg_s: null, isp_s: null, reference: "vacuum", exhaust_velocity_mps: null,
  exit_pressure_pa: null, exit_area_m2: null, observed: { duration_s: null, mass_before_kg: null, mass_after_kg: null, speed_after_mps: null, speed_sigma_mps: null },
  ignition: trigger({ kind: "time", time_s: 0 }), gimbal_deg: 0, misalignment_deg: 0, misalignment_direction_deg: 0, thrust_offset_m: null, thrust_offset_direction_deg: 0,
  propellant_cg_m: null, propellant_length_m: null, ...m,
});

export function newPart(type: PartType, parts: Part[], stage = Math.max(1, ...parts.map((p) => p.stage))): Part {
  let n = parts.length + 1;
  while (parts.some((p) => p.id === `part-${n}`)) n++;
  const below = [...parts].reverse().find((p) => p.attach === "inline");
  const same = parts.filter((p) => p.type === type).length;
  const has = type === "booster" || type === "core" || type === "upper" || type === "engine" || type === "abort";
  return {
    id: `part-${n}`, name: same ? `${TYPE_NAMES[type]} ${same + 1}` : TYPE_NAMES[type], type, stage,
    attach: type === "booster" && below ? "strapped" : type === "payload" && below ? "enclosing" : "inline", count: type === "booster" && below ? 2 : 1, radial_offset_m: null, base_offset_m: 0,
    shape: type === "capsule" ? "frustum" : type === "nose" ? "ogive" : "cylinder", nose: type === "fairing" ? "ogive" : type === "booster" || type === "abort" ? "cone" : "flat", nose_length_m: null,
    length_m: null, diameter_m: null, top_diameter_m: null, dry_mass_kg: null, cg_m: null, cg_offset_y_m: 0, cg_offset_z_m: 0, inertia_kg_m2: null,
    motor: has ? motor(type === "upper" && below ? { ignition: trigger({ kind: "after", event: "separation", component: below.id, delay_s: 2 }) } : type === "abort" ? { ignition: trigger() } : {}) : null,
    aero: aero(), fins: null, material: { name: "", density_kg_m3: null, specific_heat_j_kgk: null, conductivity_w_mk: null, emissivity: null, melt_start_k: null, source: "" },
    thermal: { nose_radius_m: null, wall_thickness_m: null, initial_temperature_k: null }, parachute: null,
    limits: { dynamic_pressure_pa: null, axial_g: null, lateral_g: null, q_alpha_pa_rad: null, wall_temperature_k: null, aero_moment_nm: null, impact_speed_mps: null, source: "" },
    separation: { trigger: trigger(type === "booster" ? { kind: "after", event: "burnout", component: `part-${n}`, delay_s: 2 } : {}), speed_mps: null, impulse_ns: null, direction_deg: type === "booster" ? 90 : 180, clock_deg: 0, tip_off_dps: null },
    breakup: { trigger: trigger(), on_limit: false, velocity_body_mps: [0, 0, 0], fragments: [] }, appearance: null, notes: "",
  };
}

export function blank(from: Scenario): Scenario {
  return {
    ...structuredClone(from), name: "New rocket", purpose: "design", configuration: "single", mode: "exploratory", origins: {}, targets: { altitude_m: null, speed_mps: null }, vehicle: { name: "New rocket", components: [newPart("core", [], 1)], ascent_aero: null }, steering: { ...from.steering, mode: "none", program: null, thruster_moment_nm: 0 },
    vehicle_breakup: trigger(), observations: [], fit: [], adjustments: {}, uncertainty: { runs: 400, until_stable: true, seed: 1, inputs: [] }, notes: "",
  };
}

/** An empty rocket at the place the user is looking at. Direction, rail and time are starting values and are marked as such. */
export function freshRocket(from: Scenario, p: { lat: number; lon: number; altitude: number | null }): Scenario {
  const s = blank(from), h = p.altitude ?? 0, mark = ["launch.latitude_deg", "launch.longitude_deg", "launch.altitude_m", "launch.heading_deg", "launch.elevation_deg", "launch.roll_deg", "launch.rail_length_m", "launch.time_utc", "landing_height_m"];
  return { ...s, origins: Object.fromEntries(mark.map((k) => [k, "default"])), launch: { ...s.launch, latitude_deg: p.lat, longitude_deg: p.lon, altitude_m: h }, landing_height_m: h };
}

/** Removes a part and every reference to it. */
export function removePart(s: Scenario, id: string): Scenario {
  const clean = (t: Trigger): Trigger => (t.kind === "after" && t.component === id ? trigger() : t);
  const components = s.vehicle.components.filter((c) => c.id !== id).map((c) => ({
    ...c, motor: c.motor && { ...c.motor, ignition: clean(c.motor.ignition) }, separation: { ...c.separation, trigger: clean(c.separation.trigger) },
    breakup: { ...c.breakup, trigger: clean(c.breakup.trigger) }, parachute: c.parachute && { ...c.parachute, trigger: clean(c.parachute.trigger) },
  }));
  if (components.length && components[0].attach !== "inline") components[0] = { ...components[0], attach: "inline", count: 1 };
  return {
    ...s, vehicle: { ...s.vehicle, components }, vehicle_breakup: clean(s.vehicle_breakup), observations: s.observations.filter((o) => o.track !== id),
    fit: s.fit.filter((k) => k.split(":")[1] !== id), adjustments: Object.fromEntries(Object.entries(s.adjustments).filter(([k]) => k.split(":")[1] !== id)), uncertainty: { ...s.uncertainty, inputs: s.uncertainty.inputs.filter((u) => u.key.split(":")[1] !== id) },
  };
}

/** Immutable write at a dotted path. */
export function put<T>(o: T, path: string, value: unknown): T {
  const [k, ...rest] = path.split(".");
  const copy = (Array.isArray(o) ? [...o] : { ...o }) as Record<string, unknown>;
  copy[k] = rest.length ? put(copy[k], rest.join("."), value) : value;
  return copy as T;
}
export const read = (o: unknown, path: string): unknown => path.split(".").reduce<unknown>((v, k) => (v as Record<string, unknown> | null)?.[k], o);

const KEY = "fallline.scenarios.v2";
export interface Saved { name: string; saved: string; scenario: Scenario }
export const listSaved = (): Saved[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? "[]"); } catch { return []; } };
export function save(s: Scenario): Saved[] {
  const all = [{ name: s.name, saved: new Date().toISOString(), scenario: s }, ...listSaved().filter((x) => x.name !== s.name)];
  localStorage.setItem(KEY, JSON.stringify(all));
  return all;
}
export function forget(name: string): Saved[] {
  const all = listSaved().filter((x) => x.name !== name);
  localStorage.setItem(KEY, JSON.stringify(all));
  return all;
}
