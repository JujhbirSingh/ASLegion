"""What a user can describe. Every physical value may be null, meaning "unknown".

Positions along a component are measured forward from its base. Body axes: x towards the nose,
y right, z down.
"""
from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

Num = float | None
Pos = Annotated[float, Field(gt=0, allow_inf_nan=False)] | None
NonNeg = Annotated[float, Field(ge=0, allow_inf_nan=False)] | None
Vec3 = tuple[float, float, float]


class M(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Trigger(M):
    kind: Literal["never", "time", "after", "altitude"] = "never"
    time_s: NonNeg = None
    event: Literal["liftoff", "ignition", "burnout", "separation", "breakup"] = "burnout"
    component: str | None = None
    delay_s: float = 0
    altitude_m: Num = None
    direction: Literal["up", "down"] = "down"


class Propellant(M):
    name: str = ""
    grade: str = ""
    state: Literal["unknown", "solid", "liquid", "hybrid"] = "unknown"
    mixture_ratio: Pos = None
    density_kg_m3: Pos = None
    chamber_pressure_pa: Pos = None
    source: str = ""


class ObservedBurn(M):
    """Measurements either side of a burn, used when the propulsion itself is unknown."""
    duration_s: Pos = None
    mass_before_kg: Pos = None
    mass_after_kg: Pos = None
    speed_after_mps: NonNeg = None          # relative to the ground
    speed_sigma_mps: Pos = None


class Motor(M):
    method: Literal["thrust_curve", "isp", "engine", "observed", "unknown"] = "unknown"
    propellant: Propellant = Field(default_factory=Propellant)
    propellant_mass_kg: NonNeg = None
    burn_duration_s: Pos = None
    thrust_curve: list[tuple[float, float]] | None = None         # s, N
    mass_flow_curve: list[tuple[float, float]] | None = None      # s, kg/s
    mass_flow_kg_s: Pos = None
    isp_s: Pos = None
    reference: Literal["vacuum", "sea_level"] = "vacuum"          # condition of thrust curve and Isp
    exhaust_velocity_mps: Pos = None
    exit_pressure_pa: NonNeg = None
    exit_area_m2: NonNeg = None
    observed: ObservedBurn = Field(default_factory=ObservedBurn)
    ignition: Trigger = Field(default_factory=Trigger)
    gimbal_deg: Annotated[float, Field(ge=0, le=30)] = 0
    misalignment_deg: Annotated[float, Field(ge=0, le=20)] = 0
    misalignment_direction_deg: float = 0
    thrust_offset_m: NonNeg = None
    thrust_offset_direction_deg: float = 0
    propellant_cg_m: Num = None
    propellant_length_m: Pos = None


class Aero(M):
    method: Literal["geometry", "constant", "mach_table", "polar", "none"] = "geometry"
    reference_area_m2: Pos = None
    reference_length_m: Pos = None
    moment_reference_m: Num = None
    drag_coefficient: NonNeg = None
    mach_table: list[tuple[float, float]] | None = None            # Mach, CD
    # Mach, angle of attack (deg, 0..180), CD, CL, Cm
    polar: list[tuple[float, float, float, float, float]] | None = None
    pitch_damping: Num = None
    roll_damping: Num = None
    source: str = ""


class Fins(M):
    count: Annotated[int, Field(ge=3, le=8)] = 4
    root_chord_m: Annotated[float, Field(gt=0)]
    tip_chord_m: Annotated[float, Field(ge=0)]
    span_m: Annotated[float, Field(gt=0)]
    sweep_m: float = 0
    position_m: float = 0                     # trailing edge of the root, from the component base


class Material(M):
    name: str = ""
    density_kg_m3: Pos = None
    specific_heat_j_kgk: Pos = None
    conductivity_w_mk: Pos = None
    emissivity: Annotated[float, Field(gt=0, le=1)] | None = None
    melt_start_k: Pos = None
    source: str = ""


class Thermal(M):
    nose_radius_m: Pos = None
    wall_thickness_m: Pos = None
    initial_temperature_k: Pos = None


class Parachute(M):
    drag_area_m2: Pos = None
    trigger: Trigger = Field(default_factory=lambda: Trigger(kind="altitude", altitude_m=3000))
    fill_time_s: Pos = None
    attach_m: Num = None


class Limits(M):
    """Loads or conditions the part is known to survive. Empty means unknown."""
    dynamic_pressure_pa: Pos = None
    axial_g: Pos = None
    lateral_g: Pos = None
    q_alpha_pa_rad: Pos = None
    wall_temperature_k: Pos = None
    aero_moment_nm: Pos = None
    impact_speed_mps: Pos = None
    source: str = ""


class FragmentGroup(M):
    name: str = "Fragments"
    count: Annotated[int, Field(ge=1, le=500)] = 1
    mass_kg: Pos = None                        # each
    mass_spread: Annotated[float, Field(ge=0, le=1.5)] = 0     # standard deviation of ln(mass)
    area_m2: Pos = None
    drag_coefficient: Pos = None
    speed_spread_mps: NonNeg = 0               # standard deviation of each velocity component


class Breakup(M):
    trigger: Trigger = Field(default_factory=Trigger)
    on_limit: bool = False
    velocity_body_mps: Vec3 = (0, 0, 0)
    fragments: list[FragmentGroup] = Field(default_factory=list)


class Separation(M):
    trigger: Trigger = Field(default_factory=Trigger)
    speed_mps: NonNeg = None                   # relative speed given to the pieces
    impulse_ns: NonNeg = None                  # alternative to speed
    direction_deg: Annotated[float, Field(ge=0, le=180)] = 180      # from the nose: 180 is straight back
    clock_deg: float = 0                       # direction around the body, 0 towards +z
    tip_off_dps: Vec3 | None = None


TYPES = ("booster", "core", "upper", "engine", "tank", "nose", "fairing", "payload_bay", "payload", "capsule", "recovery", "abort", "custom")


class Component(M):
    id: Annotated[str, Field(pattern=r"^[a-z0-9_-]{1,40}$")]
    name: Annotated[str, Field(min_length=1, max_length=60)]
    type: Literal[TYPES]
    stage: Annotated[int, Field(ge=1, le=8)] = 1       # which stage it belongs to, for organising and setup
    attach: Literal["inline", "strapped", "enclosing"] = "inline"
    count: Annotated[int, Field(ge=1, le=12)] = 1
    radial_offset_m: NonNeg = None
    base_offset_m: float = 0                   # strapped or enclosing parts: base above their host's base
    shape: Literal["cylinder", "cone", "ogive", "frustum"] = "cylinder"
    nose: Literal["flat", "cone", "ogive", "hemisphere"] = "flat"
    nose_length_m: Pos = None
    length_m: Pos = None
    diameter_m: Pos = None
    top_diameter_m: NonNeg = None
    dry_mass_kg: Pos = None
    cg_m: Num = None
    cg_offset_y_m: float = 0
    cg_offset_z_m: float = 0
    inertia_kg_m2: tuple[float, float, float, float, float, float] | None = None    # xx yy zz xy xz yz
    motor: Motor | None = None
    aero: Aero = Field(default_factory=Aero)
    fins: Fins | None = None
    material: Material = Field(default_factory=Material)
    thermal: Thermal = Field(default_factory=Thermal)
    parachute: Parachute | None = None
    limits: Limits = Field(default_factory=Limits)
    separation: Separation = Field(default_factory=Separation)
    breakup: Breakup = Field(default_factory=Breakup)
    appearance: str | None = None
    notes: str = ""


class Vehicle(M):
    name: Annotated[str, Field(min_length=1, max_length=80)]
    components: Annotated[list[Component], Field(min_length=1, max_length=24)]
    ascent_aero: Aero | None = None            # replaces the geometry estimate while parts are joined


class Launch(M):
    mode: Literal["pad", "state"] = "pad"
    latitude_deg: Annotated[float, Field(ge=-89, le=89)]
    longitude_deg: Annotated[float, Field(ge=-180, le=180)]
    time_utc: datetime | None = None
    altitude_m: Annotated[float, Field(ge=-450, le=400_000)] = 0
    azimuth_deg: Annotated[float, Field(ge=0, le=360)] = 90
    elevation_deg: Annotated[float, Field(ge=-90, le=90)] = 90
    roll_deg: float = 0
    rail_length_m: NonNeg = None
    # Used when mode is "state"; speed is relative to the ground
    speed_mps: NonNeg = None
    flight_path_deg: Annotated[float, Field(ge=-90, le=90)] | None = None
    course_deg: Annotated[float, Field(ge=0, le=360)] | None = None
    rates_dps: Vec3 = (0, 0, 0)


class Steering(M):
    mode: Literal["none", "hold", "gravity_turn", "program"] = "none"
    program: list[tuple[float, float]] | None = None      # s after liftoff, elevation in degrees, seen from the launch site
    end_s: NonNeg = None                                  # null: steering stops when the last motor burns out
    kick_start_s: NonNeg = 10
    kick_duration_s: Pos = 5
    kick_deg: Annotated[float, Field(ge=0, le=60)] = 3
    bandwidth_rad_s: Annotated[float, Field(gt=0, le=20)] = 1.0
    damping: Annotated[float, Field(gt=0, le=3)] = 0.9
    thruster_moment_nm: NonNeg = 0


class WeatherLevel(M):
    altitude_m: Annotated[float, Field(ge=-500, le=100_000)]
    wind_from_deg: Annotated[float, Field(ge=0, le=360)]
    wind_mps: Annotated[float, Field(ge=0, le=200)]
    temperature_k: Pos = None
    pressure_pa: Pos = None


class Weather(M):
    source: Literal["noaa_gfs", "open_meteo", "standard", "bundled", "custom"] = "noaa_gfs"
    model: Literal["best_match", "gfs_seamless", "ecmwf_ifs025", "icon_seamless"] = "best_match"
    along_path: bool = True
    custom: list[WeatherLevel] = Field(default_factory=list, max_length=200)


class Physics(M):
    rotation: bool = True
    earth_rotation: bool = True
    j2: bool = True
    aerodynamics: bool = True
    wind: bool = True
    heating: bool = True
    limits: bool = True
    variable_mass: bool = True


class UncertainInput(M):
    key: str
    enabled: bool = True
    distribution: Literal["normal", "uniform"] = "normal"
    spread: Annotated[float, Field(ge=0)]
    basis: Literal["assumed", "measured", "fitted", "forecast"] = "assumed"


class Uncertainty(M):
    runs: Annotated[int, Field(ge=20, le=5000)] = 400      # at most this many
    until_stable: bool = True                              # stop earlier once the landing areas stop changing
    seed: Annotated[int, Field(ge=0, le=2**31 - 1)] = 1
    inputs: list[UncertainInput] = Field(default_factory=list)


KINDS = ("altitude", "speed", "vertical_speed", "north_speed", "east_speed", "acceleration", "latitude",
         "longitude", "mass", "pitch", "yaw", "angular_rate", "dynamic_pressure", "mach")


class Observation(M):
    t_s: Annotated[float, Field(ge=0)]
    track: str = "vehicle"                     # "vehicle" or a component id
    quantity: Literal[KINDS]
    value: float
    sigma: Pos = None
    use: Literal["fit", "compare"] = "fit"
    source: str = ""


class Targets(M):
    """What the flight should reach. Only used for the readiness report."""
    altitude_m: Pos = None
    speed_mps: Pos = None


class Scenario(M):
    version: Literal[2] = 2
    name: Annotated[str, Field(min_length=1, max_length=80)]
    mode: Literal["exploratory", "higher"] = "exploratory"
    purpose: Literal["planned", "recorded", "design"] = "design"
    configuration: Literal["single", "multistage", "boosted", "other"] = "other"
    vehicle: Vehicle
    launch: Launch
    steering: Steering = Field(default_factory=Steering)
    weather: Weather = Field(default_factory=Weather)
    physics: Physics = Field(default_factory=Physics)
    vehicle_breakup: Trigger = Field(default_factory=Trigger)
    landing_height_m: Annotated[float, Field(ge=-450, le=8000)] = 0
    max_flight_time_s: Annotated[float, Field(ge=10, le=43_200)] = 7200
    uncertainty: Uncertainty = Field(default_factory=Uncertainty)
    # Where given values came from, by "part id.field". Anything not listed was typed in.
    origins: dict[str, Literal["measured", "imported", "default", "example"]] = Field(default_factory=dict)
    targets: Targets = Field(default_factory=Targets)
    observations: Annotated[list[Observation], Field(max_length=500)] = Field(default_factory=list)
    fit: list[str] = Field(default_factory=list)
    # Fitted corrections to inputs that have no value of their own in the scenario, such as a drag
    # estimate from the shape. Percent for scale factors, otherwise the unit of the input.
    adjustments: dict[str, float] = Field(default_factory=dict)
    notes: str = ""


class ScenarioProblem(Exception):
    """A scenario that cannot be computed, as (path, sentence) pairs."""

    def __init__(self, problems: list[tuple[str, str]]):
        self.problems = problems
        super().__init__("; ".join(m for _, m in problems))
