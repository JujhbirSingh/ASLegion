// Mirrors the backend contract. Field names carry their units; `pos` and `quat` are flat arrays.

export type Num = number | null;
export type Vec3 = [number, number, number];

export interface Trigger {
  kind: "never" | "time" | "after" | "altitude"; time_s: Num; event: "liftoff" | "ignition" | "burnout" | "separation" | "breakup";
  component: string | null; delay_s: number; altitude_m: Num; direction: "up" | "down";
}
export interface Propellant { name: string; grade: string; state: "unknown" | "solid" | "liquid" | "hybrid"; mixture_ratio: Num; density_kg_m3: Num; chamber_pressure_pa: Num; source: string }
export interface Motor {
  method: "thrust_curve" | "isp" | "engine" | "observed" | "unknown"; propellant: Propellant; propellant_mass_kg: Num; burn_duration_s: Num;
  thrust_curve: [number, number][] | null; mass_flow_curve: [number, number][] | null; mass_flow_kg_s: Num; isp_s: Num; reference: "vacuum" | "sea_level";
  exhaust_velocity_mps: Num; exit_pressure_pa: Num; exit_area_m2: Num;
  observed: { duration_s: Num; mass_before_kg: Num; mass_after_kg: Num; speed_after_mps: Num; speed_sigma_mps: Num };
  ignition: Trigger; gimbal_deg: number; misalignment_deg: number; misalignment_direction_deg: number; thrust_offset_m: Num; thrust_offset_direction_deg: number;
  propellant_cg_m: Num; propellant_length_m: Num;
}
export interface Aero {
  method: "geometry" | "constant" | "mach_table" | "polar" | "none"; reference_area_m2: Num; reference_length_m: Num; moment_reference_m: Num; drag_coefficient: Num;
  mach_table: number[][] | null; polar: number[][] | null; pitch_damping: Num; roll_damping: Num; source: string;
}
export interface Fins { count: number; root_chord_m: number; tip_chord_m: number; span_m: number; sweep_m: number; position_m: number }
export interface Material { name: string; density_kg_m3: Num; specific_heat_j_kgk: Num; conductivity_w_mk: Num; emissivity: Num; melt_start_k: Num; source: string }
export interface FragmentGroup { name: string; count: number; mass_kg: Num; mass_spread: number; area_m2: Num; drag_coefficient: Num; speed_spread_mps: Num }
export type PartType = "booster" | "core" | "upper" | "engine" | "tank" | "nose" | "fairing" | "payload_bay" | "payload" | "capsule" | "recovery" | "abort" | "custom";
export interface Part {
  id: string; name: string; type: PartType; stage: number; attach: "inline" | "strapped" | "enclosing"; count: number; radial_offset_m: Num; base_offset_m: number;
  shape: "cylinder" | "cone" | "ogive" | "frustum"; nose: "flat" | "cone" | "ogive" | "hemisphere"; nose_length_m: Num; length_m: Num; diameter_m: Num; top_diameter_m: Num;
  dry_mass_kg: Num; cg_m: Num; cg_offset_y_m: number; cg_offset_z_m: number; inertia_kg_m2: number[] | null; motor: Motor | null; aero: Aero; fins: Fins | null; material: Material;
  thermal: { nose_radius_m: Num; wall_thickness_m: Num; initial_temperature_k: Num };
  parachute: { drag_area_m2: Num; trigger: Trigger; fill_time_s: Num; attach_m: Num } | null;
  limits: { dynamic_pressure_pa: Num; axial_g: Num; lateral_g: Num; q_alpha_pa_rad: Num; wall_temperature_k: Num; aero_moment_nm: Num; impact_speed_mps: Num; source: string };
  separation: { trigger: Trigger; speed_mps: Num; impulse_ns: Num; direction_deg: number; clock_deg: number; tip_off_dps: Vec3 | null };
  breakup: { trigger: Trigger; on_limit: boolean; velocity_body_mps: Vec3; fragments: FragmentGroup[] };
  appearance: string | null; notes: string;
}
export type Origin = "measured" | "imported" | "default" | "example";
export interface UncertainSetting { key: string; enabled: boolean; distribution: "normal" | "uniform"; spread: number; basis: "assumed" | "measured" | "fitted" | "forecast" }
export type Quantity = "altitude" | "speed" | "vertical_speed" | "north_speed" | "east_speed" | "acceleration" | "latitude" | "longitude" | "mass" | "pitch" | "yaw" | "angular_rate" | "dynamic_pressure" | "mach";
export interface Observation { t_s: number; track: string; quantity: Quantity; value: number; sigma: Num; use: "fit" | "compare"; source: string }
export interface WeatherLevel { altitude_m: number; wind_from_deg: number; wind_mps: number; temperature_k: Num; pressure_pa: Num }
export type PhysicsKey = "rotation" | "earth_rotation" | "j2" | "aerodynamics" | "wind" | "heating" | "limits" | "variable_mass";
export interface Scenario {
  version: 2; name: string; mode: "exploratory" | "higher"; purpose: "planned" | "recorded" | "design"; configuration: "single" | "multistage" | "boosted" | "other";
  origins: Record<string, Origin>; targets: { altitude_m: Num; speed_mps: Num };
  vehicle: { name: string; components: Part[]; ascent_aero: Aero | null };
  launch: {
    mode: "pad" | "state"; latitude_deg: number; longitude_deg: number; time_utc: string | null; altitude_m: number; azimuth_deg: number; elevation_deg: number; roll_deg: number;
    rail_length_m: Num; speed_mps: Num; flight_path_deg: Num; course_deg: Num; rates_dps: Vec3;
  };
  steering: {
    mode: "none" | "hold" | "gravity_turn" | "program"; program: number[][] | null; end_s: Num; kick_start_s: Num; kick_duration_s: Num; kick_deg: number;
    bandwidth_rad_s: number; damping: number; thruster_moment_nm: Num;
  };
  weather: { source: "noaa_gfs" | "open_meteo" | "standard" | "bundled" | "custom"; model: string; along_path: boolean; custom: WeatherLevel[] };
  physics: Record<PhysicsKey, boolean>;
  vehicle_breakup: Trigger; landing_height_m: number; max_flight_time_s: number;
  uncertainty: { runs: number; until_stable: boolean; seed: number; inputs: UncertainSetting[] };
  observations: Observation[]; fit: string[]; adjustments: Record<string, number>; notes: string;
}

export interface StartResponse { examples: { id: string; scenario: Scenario }[]; weather_models: { id: string; name: string }[]; materials: Material[]; orbit_groups: { id: string; name: string }[] }

export interface Impact {
  t_s: number; latitude_deg: number; longitude_deg: number; speed_mps: number; vertical_mps: number; horizontal_mps: number; course_deg: number; path_angle_deg: number; mass_kg: number; mach: number;
  energy_j: number; pitch_deg: Num; yaw_deg: Num; roll_deg: Num; spin_dps: Num; heat_load_j_m2: Num; wall_k: Num; range_m: number;
}
export interface Track {
  id: string; label: string; kind: "vehicle" | "part" | "fragment"; parent: string | null; group: string; rotation: boolean; start_s: number; end_s: number; end: string;
  t: number[]; lat: number[]; lon: number[]; pos: number[]; quat?: number[]; cg: Vec3[]; spans: { from_s: number; to_s: number; units: string[] }[]; ch: Record<string, (number | null)[]>;
  impact: Impact | null; parachute_s: Num; fragment: { mass_kg: number; area_m2: number; drag_coefficient: number; represents: number; part: string } | null;
  state: { label: string; why: string[]; controls: string[]; notes: string[]; peak: Record<string, { value: number; t_s: number }> };
}
export interface Unit {
  id: string; part: string; label: string; type: PartType; x0: number; y: number; z: number; length_m: Num; diameter_m: Num; outline: [number, number][] | null; fins: Fins | null;
  appearance: string | null; estimates: string[]; cg: Vec3; dry_kg: number; inertia: Vec3 | null;
}
export interface SimEvent { name: string; t_s: number; label: string; kind: "launch" | "ignition" | "burnout" | "separation" | "breakup" | "parachute" | "limit" | "impact"; track: string }
export interface WeatherInfo {
  source: string; model_name: string; valid_time_utc: string | null; fetched_at_utc: string | null; from_cache: boolean; fallback: boolean; fallback_reason: string | null;
  level_count: number; profile_top_m: number; lat_deg: number; lon_deg: number; filled?: string[]; missing_columns?: number; cycle_utc?: string | null; resolution_deg?: number; spread?: { altitude_m: number[]; wind_mps: number[] } | null;
}
export interface WeatherColumn { info: WeatherInfo; altitude_m: number[]; temperature_k: number[]; pressure_pa: number[]; density: number[]; wind_east: number[]; wind_north: number[] }
export interface Compared { index: number; t_s: number; track: string; flown_by: string | null; quantity: Quantity; unit: string; observed: number; sigma: number; sigma_assumed: boolean; simulated: Num; use: string; residual: Num; normalised: Num }
export interface UncertainInput extends UncertainSetting { label: string; unit: string; multiplier: boolean; measure: string; nominal: Num }
export interface SimResult {
  name: string; vehicle_name: string; mode: string; tracks: Track[]; events: SimEvent[]; parts: Unit[];
  burns: { part: string; name: string; count: number; notes: string[]; isp_vac_s: number; duration_s: number; propellant_kg: number; used_kg: number; exit_area_m2: number; curve: Vec3[]; ideal_dv_mps: Num }[];
  observed_burns: { part: string; name: string; thrust_n: number; thrust_sigma_n: Num; specific_impulse_s: number; simulated_mass_after_kg: number; measured_mass_after_kg: number; note: string }[];
  weather: WeatherInfo & { columns: WeatherColumn[]; standard_density: number[]; layers: { name: string; from_m: number; to_m: number; note: string }[]; vertical_datum: string; interpolation: string };
  wind_effect: { track: string; shift: { distance_m: number; bearing_deg: number } | null; path: Vec3[] }[];
  end_s: number; readiness: { part: string; path: string; label: string; status: "given" | "estimated" | "unknown"; required: boolean; effect: string; estimate: string | null }[];
  fidelity: { track: string; model: string; note: string }[]; estimates: string[]; warnings: string[]; comparison: Compared[]; vehicle_length_m: number;
  numerics: { accepted: number; rejected: number; rtol: number; quaternion_error: number; finite: boolean; lowest_mass_kg: number };
  channels: Record<string, { label: string; unit: string; group: string; note: string }>; assumptions: string[]; uncertain_inputs: UncertainInput[];
}

export interface Influence { key: string; label: string; spread: number; unit: string; basis: string; share: number; shift_km: number; east_km: Num; north_km: Num }
export interface LandingCell {
  ring: [number, number][]; n: number; share: number; runs: number[]; tracks: string[]; t_s: Num; speed_mps: Num; mass_kg: Num; pitch_deg: Num; spin_dps: Num; why: { label: string; direction: number }[];
}
export interface LandingGroup {
  grid: { size_m: number; cells: LandingCell[]; most: number } | null;
  id: string; label: string; kind: string; runs: number; points: [number, number][]; contours: { share: number; rings: [number, number][][] }[]; median: [number, number];
  spread_km: { major: number; minor: number; bearing_deg: number }; speed_mps: Pct; time_s: Pct; influence: { r2: number; inputs: Influence[] };
}
export interface Pct { p5: number; p50: number; p95: number }
export interface Ensemble {
  stable: boolean; even_bounds: boolean; history: { runs: number; change: Num }[]; paths: { run: number; id: string; group: string; points: [number, number, number, number][] }[];
  runs: number; completed: number; failed: number; failure_reasons: string[]; seed: number; inputs: UncertainInput[]; groups: LandingGroup[];
  ranking: { key: string; label: string; share: number; basis: string; measure: string; spread: number; unit: string }[]; measured: boolean; statement: string;
  exceeded_share: number; breakup_share: number; aloft_share: number; wind_correlation_m: number; rtol: number;
}
export interface Job { status: "running" | "done" | "failed" | "cancelled"; done: number; total: number; version: number; result: Ensemble | null; error: string | null; fields: FieldError[] }
export interface FitResult {
  parameters: { key: string; label: string; unit: string; multiplier: boolean; nominal: Num; change: number; standard_error: number; prior_spread: number; constrained: boolean; observations: { t_s: number; quantity: Quantity }[] }[];
  correlated: { a: string; b: string; correlation: number }[]; rms_before: Num; rms_after: Num; rms_check_before: Num; rms_check_after: Num; observations: Compared[]; evaluations: number; converged: boolean; note: string;
  scenario: Scenario;
}
export interface Checks {
  tolerances: { rtol: number; steps: number; shift_m: Record<string, Num> }[]; reference_rtol: number; used_rtol: number;
  effects: { key: PhysicsKey; label: string; note: string; on: boolean; shift_m: Record<string, Num> | null; error: string | null }[]; tracks: { id: string; label: string }[];
}
export interface Verification {
  cases: { case: number; title: string; exercises: string; duration_s: number; tools: number; quantities: Record<string, { difference: number; reference_spread: number; nearest_tool: number; unit: string }> }[];
  closed_form: { name: string; value: number; expected: number; unit: string; error: number; relative: boolean; limit: number; passed: boolean; note: string }[];
}
export interface Reference {
  accessed: string; sources: { id: string; title: string; publisher: string; url: string | null; use: string; version: string; units: string; valid: string; uncertainty: string; checked: string }[];
  numerics: { method: string; tolerances: string; steps: string; events: string[]; frames: string[]; rotation: string; thermal: string };
}

export interface FieldError { field: string; message: string }

export type RecordType = "path_point" | "event" | "recovery" | "impact_estimate" | "search_area";
export interface Source { title: string; url: string; page: string }

export interface HistoryRecord {
  id: string;
  type: RecordType;
  title: string;
  t_s: number | null;
  time_text: string | null;
  lat_deg: number | null;
  lon_deg: number | null;
  alt_m: number | null;
  position_basis: "published" | "digitised" | "interpolated" | "calculated" | "none";
  accuracy: string | null;
  note: string;
  source: Source;
  phase: "before" | "flight" | "after";
  cls?: "mission" | "debris" | "breakup";
  circle_m?: number;
  radius_note?: string;
  ellipse?: { semi_major_m: number; semi_minor_m: number; azimuth_deg: number };
  polygon?: [number, number][];
}

export interface LaunchSite {
  id: string; name: string; country: string; kind: "ground" | "sea" | "air" | "centre"; lat_deg: number; lon_deg: number; error_deg: number; launches: number; first: string | null; last: string | null; last_year: number | null;
  rockets: string[]; codes: string[]; note: string | null; url: string;
}

export interface HistoryPath {
  id: string;
  label: string;
  role: "vehicle" | "object";
  note: string;
  source: Source;
  points: { t_s: number; lat_deg: number; lon_deg: number; alt_m: number; alt_basis: string }[];
}

/** One stretch of orbit between two burns. Angles are degrees, rates degrees a second. */
export interface OrbitSegment {
  t_s: number; until: number; a_m: number; e: number; i_deg: number; node_deg: number; perigee_deg: number; mean_deg: number; mean_rate: number; node_rate: number; perigee_rate: number;
  label: string; apogee_m: number; perigee_m: number;
}
/** The model shown until a time. Its nose is along +Y in the file. */
export interface CaseModel { until_s: number; url: string; length_m: number; label: string; tail_first?: boolean }
/** A film of the event. zero_s is the place in the film that shows time zero of the replay, or null when that is not known. */
export interface CaseVideo { title: string; url: string; page: string; credit: string; length_s: number; zero_s: number | null; note: string }
export interface PracticePiece { id: number; kg_m2: number; push_mps: number; landed: boolean; end_s: number; lat_deg: number; lon_deg: number; apogee_m: number | null; perigee_m: number; t: number[]; p: number[] }
export interface PracticeQuery { case: string; t_s: number; pieces: number; push_mps: number; light_kg_m2: number; heavy_kg_m2: number; hours: number; seed: number }
export interface Practice { case: string; t_s: number; until_s: number; inputs: PracticeQuery; pieces: PracticePiece[]; landed: number; aloft: number; first_landing_s: number | null; last_landing_s: number | null; notes: string[] }

export type CaseId = "challenger" | "columbia" | "apollo9" | "starship15";
export interface HistoryCase {
  id: CaseId;
  name: string;
  date: string;
  summary: string;
  time_style: "T+" | "UTC";
  epoch_utc: string;
  start_s: number;
  end_s: number;
  default_speed: number;
  vehicle_label: string;
  model_note: string;
  paths: HistoryPath[];
  end_of_path_note: string;
  vehicle_hidden_after_s?: number;
  records: HistoryRecord[];
  coverage: string;
  home: { lat_deg: number; lon_deg: number; range_m: number };
  /** Without this list the Shuttle model is drawn for the whole replay. */
  models?: CaseModel[];
  model_credit?: { text: string; url: string };
  orbit?: { segments: OrbitSegment[]; note: string; source: Source };
  /** Present when the replay offers a practice breakup. */
  practice?: { note: string };
  videos?: CaseVideo[];
}

export type Selection =
  | { kind: "track"; id: string }
  | { kind: "record"; id: string };

export interface Check { key: string; label: string; state: "ok" | "caution" | "no_go" | "unknown"; text: string; numbers: { label: string; value: number | string | null; unit: string }[]; formula: string | null }
export interface Figures { twr: Num; launch_mass_kg: Num; margin_cal: Num; apogee_m: Num; top_speed_mps: Num; lost: string | null }
export interface Readiness { checks: Check[]; verdict: "ready" | "caution" | "no_go"; figures: Figures; weather: WeatherInfo; statement: string }
export interface Sensitivity { rows: { key: string; label: string; spread: number; unit: string; basis: string; measure: string; shift_m: number; object: string }[] }
export interface Fix { title: string; why: string; changes: { path: string; label: string; text: string }[]; before: Figures; after: Figures; scenario: Scenario }
export interface Comparison {
  available: boolean; reasons?: string[]; version?: string; until_s?: number; until?: string; static_margin_rocketpy?: number; rows?: { label: string; unit: string; ours: number; rocketpy: number; difference: number }[]; apart_m?: number;
  t?: number[]; altitude_ours?: number[]; altitude_rocketpy?: number[]; speed_ours?: number[]; speed_rocketpy?: number[]; notes?: string[];
}

export interface Limits {
  surface_wind_mps: Num; gust_mps: Num; aloft_wind_mps: Num; aloft_top_m: number; rain_mm_h: Num; cloud_percent: Num; visibility_m: Num; storm_km: Num; storm_dbz: number; cape_j_kg: Num; path_wind_mps: Num; landing_wind_mps: Num; wind_drift_m: Num;
}
export interface Surface {
  wind_mps: Num; wind_from_deg: Num; gust_mps: Num; temperature_k: Num; pressure_pa: Num; rain_mm_h: Num; cloud_percent: Num; visibility_m: Num; cape_j_kg: Num; reflectivity_dbz: Num; storm_km: Num; storm_known: boolean; wind_sigma_mps: Num;
}
export interface ForecastInfo { model: string; cycle_utc: string; lead_h: number; valid_time_utc: string; fetched_at_utc: string; archive: string; resolution_deg: number; step_h: number; top_hpa: number; levels: number; missing: string[]; ensemble_spread: boolean }
export interface LimitCheck { key: string; label: string; unit: string; where: string; value: Num; limit: number; sigma: Num; note: string; state: "ok" | "caution" | "exceeded" | "unknown"; reason: string }
export type Rating = "favourable" | "caution" | "no_go" | "none" | "unavailable";
export interface PeriodFlight {
  apogee_m: number; strongest: { wind_mps: number; altitude_m: number; t_s: number; object: string } | null; landings: { id: string; label: string; latitude_deg: number; longitude_deg: number; t_s: number; speed_mps: number; drift_m: Num; surface: Surface }[];
  paths: { id: string; label: string; points: number[][]; wind: number[][] }[]; warnings: string[];
}
export interface Period {
  valid_time_utc: string; info?: ForecastInfo; surface?: Surface; aloft?: { wind_mps: number; altitude_m: number; sigma_mps: Num }; checks: LimitCheck[]; rating: Rating; error?: string; flight: PeriodFlight | null; flight_problem?: string | null; change?: string[] | null;
}
export interface PlanState { status: "running" | "done" | "cancelled"; done: number; total: number; periods: Period[]; error: string | null }
export interface SiteWeather {
  info: ForecastInfo; requested_utc: string; surface: Surface; spread: { altitude_m: number[]; wind_mps: number[] } | null;
  profile: Record<"altitude_m" | "pressure_pa" | "temperature_k" | "wind_u_mps" | "wind_v_mps" | "density_kg_m3", number[]>; standard: Record<"temperature_k" | "pressure_pa" | "density_kg_m3", number[]>;
}
export interface ForecastStatus { model: string; ensemble: string; cycle_utc: string; first_utc: string; last_utc: string; step_h: number; resolution_deg: number; levels_hpa: number[]; layers: { id: string; label: string; unit: string }[] }
export interface Drift { speed_mps: number; towards_deg: number; valid_time_utc: string; source: string }
export interface Design { name: string; stages: number; components: Partial<Part>[]; motors: { part: string; name: string; diameter_m: Num; length_m: Num }[]; notes: string[]; designer: string }
