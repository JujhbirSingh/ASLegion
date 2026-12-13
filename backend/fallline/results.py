"""Turns engine output into what the browser shows, with the reason behind every statement.

Positions are ECEF (EPSG:4978) of each object's centre of mass. Quaternions are x, y, z, w and rotate
body axes (x nose, y right, z down) into ECEF.
"""
from __future__ import annotations

import math

import numpy as np

from . import kernel as K
from .atmosphere import GRID, LAYERS, standard
from .constants import OMEGA_EARTH, STEFAN_BOLTZMANN
from .engine import LIMIT_NAMES, Model, Run
from .geo import great_circle_m
from .schema import Scenario

IX = {n: i for i, n in enumerate(K.DIAG)}
CHANNELS = {
    # key: (label, unit, group, what it means and where it comes from)
    "alt_m": ("Altitude", "m", "motion", "Height of the centre of mass above the WGS 84 ellipsoid. Mean sea level can differ by up to about 100 m."),
    "speed": ("Speed over ground", "m/s", "motion", "Relative to the rotating Earth."),
    "vn": ("Velocity north", "m/s", "motion", "Relative to the ground, along local true north."),
    "ve": ("Velocity east", "m/s", "motion", "Relative to the ground, along local true east."),
    "climb": ("Climb rate", "m/s", "motion", "Relative to the ground, upwards positive."),
    "v_inertial": ("Inertial speed", "m/s", "motion", "Relative to axes that do not turn with the Earth. On the pad it equals the Earth's own rotation speed there."),
    "accel": ("Coordinate acceleration", "m/s²", "motion", "Rate of change of inertial velocity, gravity included."),
    "vrel": ("Airspeed", "m/s", "air", "Vehicle velocity minus air velocity. The air turns with the Earth and carries the wind."),
    "mach": ("Mach number", "", "air", "Airspeed divided by the local speed of sound."),
    "q_pa": ("Dynamic pressure", "Pa", "air", "Half of air density times airspeed squared."),
    "aero_total_deg": ("Angle of attack", "deg", "air", "Total angle between the nose and the oncoming air, 0 to 180."),
    "alpha_deg": ("Angle of attack, pitch plane", "deg", "air", "atan2(w, u) of the airspeed in body axes."),
    "beta_deg": ("Sideslip", "deg", "air", "asin(v / V) of the airspeed in body axes."),
    "reynolds": ("Reynolds number", "", "air", "On the reference length of the object."),
    "knudsen": ("Knudsen number", "", "air", "Mean free path over reference length. Above about 0.01 the continuum coefficients used here lose accuracy."),
    "density": ("Air density", "kg/m³", "air", "From the weather column."),
    "temp_k": ("Air temperature", "K", "air", "From the weather column."),
    "wind_e": ("Wind towards east", "m/s", "air", "From the weather column."),
    "wind_n": ("Wind towards north", "m/s", "air", "From the weather column."),
    "ballistic": ("Ballistic coefficient", "kg/m²", "air", "Mass over drag coefficient times area. High values fall faster and drift less."),
    "mass": ("Mass", "kg", "propulsion", "Dry mass plus the propellant left, from the integrated mass flow."),
    "thrust": ("Thrust", "N", "propulsion", "Vacuum thrust minus air pressure times nozzle exit area."),
    "ax_g": ("Axial load", "g", "loads", "Force other than gravity along the body axis, as an accelerometer would read."),
    "lat_g": ("Lateral load", "g", "loads", "Force other than gravity across the body axis."),
    "drag_n": ("Drag", "N", "loads", "Force opposite the airspeed."),
    "lift_n": ("Lift", "N", "loads", "Force across the airspeed."),
    "moment_nm": ("Aerodynamic moment", "N·m", "loads", "About the centre of mass, damping included."),
    "pitch_deg": ("Pitch", "deg", "attitude", "Nose above the local horizon."),
    "yaw_deg": ("Heading", "deg", "attitude", "Direction of the nose, clockwise from true north."),
    "roll_deg": ("Roll", "deg", "attitude", "About the body axis, 3-2-1 Euler angles."),
    "p_dps": ("Roll rate", "deg/s", "attitude", "Body axes, relative to the rotating Earth."),
    "q_dps": ("Pitch rate", "deg/s", "attitude", "Body axes, relative to the rotating Earth."),
    "r_dps": ("Yaw rate", "deg/s", "attitude", "Body axes, relative to the rotating Earth."),
    "gimbal_deg": ("Nozzle deflection", "deg", "attitude", "Angle the steering asks of the gimballed motor."),
    "heat_flux": ("Stagnation heat flux", "W/m²", "heat", "Convective, at the nose only, from Sutton and Graves. Heat flux is a rate and does not give a temperature by itself."),
    "heat_load": ("Heat load", "J/m²", "heat", "Stagnation heat flux added up over time."),
    "wall_k": ("Wall temperature at the nose", "K", "heat", "One temperature through the wall: heat flux in, radiation out, heat stored in the wall."),
}
ROTATION_ONLY = {"alpha_deg", "beta_deg", "aero_total_deg", "pitch_deg", "yaw_deg", "roll_deg", "p_dps", "q_dps", "r_dps", "lift_n",
                 "moment_nm", "gimbal_deg", "lat_g"}
KEEP = 1100


def _thin(n, forced):
    """Indices to send: all phase limits plus an even choice of solver steps."""
    idx = np.unique(np.concatenate([np.linspace(0, n - 1, min(n, KEEP)).astype(int), forced]))
    return idx


def _round(a, digits=6):
    a = np.asarray(a, float)
    out = np.zeros_like(a)
    ok = np.isfinite(a) & (a != 0)
    mag = 10.0 ** (digits - 1 - np.floor(np.log10(np.abs(a[ok]))))
    out[ok] = np.round(a[ok] * mag) / mag
    return [float(x) if f else None for x, f in zip(out, np.isfinite(a))]


def _quat_ecef(q, t, omega):
    """Scalar-first body-to-ECI quaternions to scalar-last body-to-ECEF, with continuous sign."""
    h = -0.5 * omega * t
    c, s = np.cos(h), np.sin(h)
    w, x, y, z = q.T
    out = np.column_stack([c * x - s * y, c * y + s * x, c * z + s * w, c * w - s * z])
    flip = np.cumprod(np.where(np.sum(out[1:] * out[:-1], axis=1) < 0, -1, 1))
    out[1:] *= flip[:, None]
    return out


def track_json(tr, run: Run):
    sc = run.sc
    om = OMEGA_EARTH if sc.physics.earth_rotation else 0.0
    t, y, d, cg = np.concatenate(tr.t), np.vstack(tr.y), np.vstack(tr.d), np.vstack(tr.cg)
    ends = np.cumsum([len(a) for a in tr.t])
    idx = _thin(len(t), np.concatenate([ends - 1, ends[:-1]]).astype(int))
    t, y, d, cg = t[idx], y[idx], d[idx], cg[idx]
    c, s = np.cos(om * t), np.sin(om * t)
    pos = np.column_stack([c * y[:, 0] + s * y[:, 1], -s * y[:, 0] + c * y[:, 1], y[:, 2]])
    heat = sc.physics.heating and np.any(d[:, IX["heat_flux"]] > 0)
    hot = heat and np.ptp(d[:, IX["wall_k"]]) > 0
    ch = {}
    for k in CHANNELS:
        if k in ROTATION_ONLY and not tr.rotation:
            continue
        if k in ("heat_flux", "heat_load") and not heat or k == "wall_k" and not hot:
            continue
        if k == "gimbal_deg" and tr.id != "vehicle":
            continue
        if k == "climb":
            v = -d[:, IX["vd"]]
        elif k == "ballistic":
            drag = d[:, IX["drag_n"]]
            v = np.where((drag > 1e-3) & (d[:, IX["q_pa"]] > 1), d[:, IX["mass"]] * d[:, IX["q_pa"]] / np.maximum(drag, 1e-9), np.nan)
        else:
            v = d[:, IX[k]]
        ch[k] = _round(v, 5)
    out = dict(
        id=tr.id, label=tr.label, kind=tr.kind, parent=tr.parent, group=tr.group, rotation=tr.rotation, start_s=float(tr.t0), end_s=float(tr.t_end),
        end=tr.end, t=[round(float(x), 4) for x in t], lat=_round(d[:, 0], 9), lon=_round(d[:, 1], 9), pos=[round(float(x), 1) for x in pos.ravel()],
        cg=[[round(float(x), 3) for x in r] for r in cg], spans=[dict(from_s=a, to_s=b, units=u) for a, b, u in tr.spans if b > a],
        ch=ch, impact=tr.impact, parachute_s=tr.chute_t, fragment=tr.info or None)
    if tr.rotation:
        out["quat"] = [round(float(x), 5) for x in _quat_ecef(y[:, 6:10], t, om).ravel()]
    out["state"] = landing_state(tr, run, t, d)
    return out


def landing_state(tr, run: Run, t, d):
    """Peaks, a transparent label, and why. Nothing is called intact unless the limits for it were entered."""
    sc = run.sc
    parts = [run.m.unit[u] for u in (tr.spans[-1][2] if tr.spans else [])]
    if tr.kind == "fragment":
        parts = []
    peak = {}
    for k in ("q_pa", "ax_g", "lat_g", "heat_flux", "wall_k", "mach", "alt_m", "speed"):
        v = np.abs(d[:, IX[k]])
        if not np.isfinite(v).any():
            continue
        i = int(np.nanargmax(v))
        peak[k] = dict(value=float(v[i]), t_s=float(t[i]))
    why, unknown = [], []
    for e in tr.exceeded:
        why.append(f"{e['part']} passed its {e['limit']} limit of {_si(e['limit'], e['value'])} at T+{e['t_s']:.1f} s.")
    hit = tr.impact
    label = None
    if tr.kind == "fragment":
        g = tr.info
        return dict(label="Fragment by assumption", why=[f"Its mass of {g['mass_kg']:,.0f} kg, area of {g['area_m2']:.2g} m² and drag coefficient of {g['drag_coefficient']:g} were entered, not computed."],
                    controls=["Fragment mass and area", "Breakup time", "Wind"], peak=peak, notes=[])
    if tr.end == "breakup":
        label = "Broke up in this scenario"
        why.append("Breakup was set by you or by a limit you entered. It was not predicted from the material.")
    notes = []
    melted = False
    for u in parts:
        c = u.c
        m, th = c.material, c.thermal
        wall = peak.get("wall_k")
        if m.melt_start_k and wall and m.specific_heat_j_kgk and u is max(parts, key=lambda p: p.x0 + (p.c.length_m or 0)):
            if wall["value"] > m.melt_start_k:
                melted = True
                why.append(f"The nose wall of {u.label} reaches {wall['value']:.0f} K, above the {m.melt_start_k:.0f} K at which its material starts to melt.")
            q = peak["heat_flux"]["value"]
            if m.conductivity_w_mk and th.wall_thickness_m:
                dT = q * th.wall_thickness_m / (2 * m.conductivity_w_mk)
                if dT > 0.1 * wall["value"]:
                    notes.append(f"One wall temperature is not adequate here: the peak heat flux implies about {dT:.0f} K between the two faces.")
                else:
                    notes.append(f"One wall temperature is adequate: the peak heat flux implies about {dT:.0f} K between the two faces.")
            elif th.wall_thickness_m:
                notes.append("Without the conductivity there is no check on whether one wall temperature is adequate.")
    structural = [(u, [k for k in ("dynamic_pressure_pa", "axial_g", "lateral_g", "q_alpha_pa_rad", "aero_moment_nm") if getattr(u.c.limits, k) is not None]) for u in parts]
    has_limits = bool(parts) and all(ks for _, ks in structural)
    impact_known = bool(parts) and all(u.c.limits.impact_speed_mps for u in parts)
    over = []
    if hit:
        for u in parts:
            v = u.c.limits.impact_speed_mps
            if v and hit["speed_mps"] > v:
                over.append(u)
                why.append(f"{u.label} reaches the surface at {hit['speed_mps']:.0f} m/s, above the {v:.0f} m/s it is known to survive.")
    if label is None:
        if tr.exceeded or over or melted:
            label = "Possible fragmentation"
        elif hit and has_limits and impact_known and sc.physics.limits:
            label = "Likely intact under these assumptions"
            why.append("It stayed inside every limit entered for it, in flight and at the surface.")
        elif hit:
            label = "Unknown from available data"
        else:
            label = "Still flying at the end of the simulation"
    if label == "Unknown from available data":
        miss = [u.label for u, ks in structural if not ks]
        if not sc.physics.limits:
            unknown.append("Load limits are switched off.")
        elif miss:
            unknown.append(f"No load limit was entered for {', '.join(miss)}.")
        if not impact_known:
            unknown.append("No survivable impact speed was entered.")
    q = d[:, IX["heat_flux"]]
    if sc.physics.heating and q.max() > 1e4:
        near = q > 0.2 * q.max()
        h, p = d[near, IX["stag_enthalpy"]] / 1e6, d[near, IX["stag_pressure"]] / 101325
        if h.min() < 2.3 or h.max() > 116.2 or p.min() < 0.001 or p.max() > 100:
            notes.append(f"Heating is partly outside the range Sutton and Graves covered (2.3 to 116.2 MJ/kg, 0.001 to 100 atm): here {h.min():.1f} to {h.max():.1f} MJ/kg and {p.min():.2g} to {p.max():.2g} atm.")
    kn = d[:, IX["knudsen"]]
    thin = (kn > 0.01) & (d[:, IX["q_pa"]] > 1)
    if thin.any():
        notes.append("Some of the flight is in slip or transitional flow with measurable drag. Continuum coefficients are still used there.")
    controls = ["Drag and mass" if tr.rotation else "Drag coefficient and mass", "Wind"]
    if tr.kind == "part":
        controls.insert(0, "Time and state at separation")
    return dict(label=label, why=why + unknown, controls=controls, peak=peak, notes=notes)


def _si(name, v):
    unit = {LIMIT_NAMES[0]: ("kPa", 1e-3), LIMIT_NAMES[1]: ("g", 1), LIMIT_NAMES[2]: ("g", 1), LIMIT_NAMES[3]: ("kPa·rad", 1e-3),
            LIMIT_NAMES[4]: ("K", 1), LIMIT_NAMES[5]: ("kN·m", 1e-3)}[name]
    return f"{v * unit[1]:,.4g} {unit[0]}"


# ---- inputs ---------------------------------------------------------------------------------------

def readiness(sc: Scenario, model: Model):
    """Every input that shapes the answer: given, estimated by the program, or unknown."""
    rows = []

    def add(part, path, label, value, required, effect, estimate=None):
        status = "given" if value not in (None, "", []) else ("estimated" if estimate else "unknown")
        rows.append(dict(part=part, path=path, label=label, status=status, required=required, effect=effect, estimate=estimate if status == "estimated" else None))
    for i, c in enumerate(sc.vehicle.components):
        p, n = f"vehicle.components.{i}", c.name
        geo = c.length_m and c.diameter_m
        add(n, f"{p}.dry_mass_kg", "Dry mass", c.dry_mass_kg, True, "Sets how fast the part falls and how far wind carries it.")
        add(n, f"{p}.length_m", "Length and diameter", c.length_m and c.diameter_m, c.aero.method == "geometry", "Needed for drag from shape, for inertia and for tumbling.")
        add(n, f"{p}.cg_m", "Centre of mass", c.cg_m, False, "Controls stability and tumbling.", "Uniform thin shell" if geo else None)
        add(n, f"{p}.inertia_kg_m2", "Moments of inertia", c.inertia_kg_m2, False, "Controls how quickly the part turns.", "Uniform thin shell" if geo else None)
        a = c.aero
        tested = a.method in ("constant", "mach_table", "polar")
        add(n, f"{p}.aero", "Measured drag coefficients", tested or None, False, "Usually the largest source of error in a fall.", "From the shape" if a.method == "geometry" and geo else None)
        if c.motor:
            m = c.motor
            add(n, f"{p}.motor.propellant.name", "Propellant", m.propellant.name, False, "Not used in the equations. It lets you check specific impulse and density.")
            add(n, f"{p}.motor.propellant_mass_kg", "Propellant mass", m.propellant_mass_kg, m.method != "observed", "Sets burn time and burnout mass.")
            add(n, f"{p}.motor.thrust_curve", "Thrust against time", m.thrust_curve, False, "A constant value hides the peak loads.", "Constant" if m.method != "thrust_curve" else None)
            add(n, f"{p}.motor.exit_area_m2", "Nozzle exit area", m.exit_area_m2, False, "Without it thrust does not change with height.")
        if c.separation.trigger.kind != "never":
            s = c.separation
            add(n, f"{p}.separation.speed_mps", "Separation speed or impulse", s.speed_mps or s.impulse_ns, False, "Without it the parts separate with no push.")
            add(n, f"{p}.separation.tip_off_dps", "Rotation at separation", s.tip_off_dps, False, "Decides whether the part starts to tumble at once.")
        if sc.physics.heating:
            th, mt = c.thermal, c.material
            add(n, f"{p}.thermal.nose_radius_m", "Nose radius", th.nose_radius_m, False, "Needed for heat flux.")
            add(n, f"{p}.material", "Wall thickness and material", th.wall_thickness_m and mt.density_kg_m3 and mt.specific_heat_j_kgk and mt.emissivity or None, False, "Needed for wall temperature.")
        if sc.physics.limits:
            li = c.limits
            any_ = any(getattr(li, k) is not None for k in ("dynamic_pressure_pa", "axial_g", "lateral_g", "q_alpha_pa_rad", "aero_moment_nm"))
            add(n, f"{p}.limits", "Load limits", any_ or None, False, "Without them nothing can be said about survival.")
    w = model.columns[0].info
    add("Flight", "weather.source", "Weather for this time and place", True if w["source"] in ("noaa_gfs", "open_meteo", "custom") and not w.get("fallback") else None, False,
        "Wind moves every landing point.", None)
    add("Flight", "observations", "Flight measurements", sc.observations, False, "They let you check or fit the simulation.")
    return rows


def fidelity(sc: Scenario, run: Run):
    """Which equations each object was flown with, and what they leave out."""
    out = []
    for tr in run.tracks:
        if tr.kind == "fragment" and not tr.id.endswith(".1"):
            continue
        if tr.rotation:
            out.append(dict(track=tr.id, model="Six degrees of freedom", note="Position and attitude are both integrated."))
            continue
        if tr.kind == "fragment":
            why = "Fragments have a mass, an area and a drag coefficient, but no shape."
        elif not sc.physics.rotation:
            why = "Rotation is switched off."
        else:
            ids = tr.spans[0][2] if tr.spans else []
            bad = [run.m.unit[i].label for i in ids if not run.m.unit[i].rot_ok]
            why = f"Dimensions, inertia or an aerodynamic model is missing for {', '.join(bad) or 'this object'}."
        out.append(dict(track=tr.id, model="Point mass, three degrees of freedom",
                        note=f"{why} Angle of attack, lift, tumbling, spin and attitude at landing cannot be calculated."))
    return out


# ---- weather --------------------------------------------------------------------------------------

def weather_json(model: Model):
    cols = []
    h = np.unique(np.concatenate([np.arange(0, 32_000, 500.0), np.arange(32_000, 120_001, 2000.0)]))
    Ts, ps, rs = standard(h)
    for c in model.columns:
        at = lambda a: np.interp(h, GRID, a)
        cols.append(dict(
            info=c.info, altitude_m=h.tolist(), temperature_k=_round(at(c.T), 5), pressure_pa=_round(np.exp(at(np.log(c.p))), 5),
            density=_round(np.exp(at(np.log(c.rho))), 5), wind_east=_round(at(c.u), 4), wind_north=_round(at(c.v), 4)))
    return dict(columns=cols, standard_density=_round(rs, 5), layers=LAYERS, **model.columns[0].info,
                vertical_datum="Forecast heights are above mean sea level and are used as heights above the ellipsoid. The two differ by up to about 100 m.",
                interpolation="Linear in temperature, wind and the logarithm of pressure and density. Between columns, weighted by inverse distance squared.")


# ---- whole response -------------------------------------------------------------------------------

def parts_json(model: Model):
    """Outlines for drawing. x is forward from the vehicle base."""
    out = []
    for u in model.units:
        c = u.c
        out.append(dict(
            id=u.id, part=c.id, label=u.label, type=c.type, x0=u.x0, y=u.y, z=u.z, length_m=c.length_m, diameter_m=c.diameter_m,
            outline=[[round(float(a), 3), round(float(b), 3)] for a, b in zip(u.body.x, u.body.r)] if u.body else None,
            fins=c.fins.model_dump() if c.fins else None, appearance=c.appearance, estimates=u.estimates, cg=[float(v) for v in u.cg],
            dry_kg=u.dry, inertia=[float(u.inertia[0, 0]), float(u.inertia[1, 1]), float(u.inertia[2, 2])] if u.rot_ok else None))
    return out


def burns_json(model: Model, run: Run):
    out = []
    for c in model.sc.vehicle.components:
        b = model.burns.get(c.id)
        if not b or not c.motor:
            continue
        dv = None
        t = run.lit.get(c.id)
        tr = next((x for x in run.tracks if any(c.id == u.split(".")[0] for s in x.spans for u in s[2] if t is not None and s[0] - 1e-6 <= t <= s[1])), None)
        if t is not None and tr:
            ts, m = np.concatenate(tr.t), np.vstack(tr.d)[:, IX["mass"]]
            m0, used = float(np.interp(t, ts, m)), float(b.burned[-1]) * c.count
            if m0 > used:
                dv = b.isp_vac * 9.80665 * math.log(m0 / (m0 - used))
        out.append(dict(part=c.id, name=c.name, count=c.count, notes=b.notes, isp_vac_s=b.isp_vac, duration_s=b.duration, propellant_kg=b.propellant, used_kg=float(b.burned[-1]),
                        exit_area_m2=b.exit_area, curve=[[float(a), float(f), float(m)] for a, f, m in zip(b.t, b.f_vac, b.mdot)], ideal_dv_mps=dv))
    return out


def wind_effect(run: Run, still: Run):
    """Landing shift caused by wind, and the path each object would take without it."""
    other = {t.id: t for t in still.tracks}
    out = []
    for tr in run.tracks:
        o = other.get(tr.id)
        if not o or tr.kind == "fragment":
            continue
        d = np.vstack(o.d)
        t = np.concatenate(o.t)
        i = np.unique(np.linspace(0, len(t) - 1, min(len(t), 160)).astype(int))
        shift = None
        if tr.impact and o.impact:
            a, b = o.impact, tr.impact
            from pyproj import Geod
            az, _, dist = Geod(ellps="WGS84").inv(a["longitude_deg"], a["latitude_deg"], b["longitude_deg"], b["latitude_deg"])
            shift = dict(distance_m=float(dist), bearing_deg=float(az % 360))
        out.append(dict(track=tr.id, shift=shift, path=[[round(float(d[k, 0]), 5), round(float(d[k, 1]), 5), round(float(d[k, 2]))] for k in i]))
    return out


def build(sc: Scenario, model: Model, run: Run, still: Run | None, observed, comparison):
    la = sc.launch
    tracks = [track_json(t, run) for t in run.tracks]
    for t in tracks:
        if t["impact"]:
            t["impact"]["range_m"] = great_circle_m(la.latitude_deg, la.longitude_deg, t["impact"]["latitude_deg"], t["impact"]["longitude_deg"])
    warnings = list(run.warnings)
    v = run.tracks[0]
    d, t = np.vstack(v.d), np.concatenate(v.t)
    if v.rotation:
        a, q = d[:, IX["aero_total_deg"]], d[:, IX["q_pa"]]
        lost = np.nonzero((a > 30) & (q > 1000) & (t > 5) & (-d[:, IX["vd"]] > 0))[0]
        if len(lost) and t[lost[0]] >= 0:
            warnings.append(f"The vehicle turns more than 30° away from the airflow at T+{t[lost[0]]:.0f} s while still climbing. It is unstable there or its steering is too weak. Fins, steering or a centre of mass further forward would help.")
    for tr in run.tracks:
        if tr.end in ("numerical failure", "step limit", "too many events"):
            warnings.append(f"{tr.label}: the calculation stopped early ({tr.end}).")
        if tr.end == "time limit":
            warnings.append(f"{tr.label} is still flying after {sc.max_flight_time_s:,.0f} s.")
    if model.columns[0].info.get("fallback"):
        warnings.insert(0, f"The chosen forecast could not be used, so this flight uses the U.S. Standard Atmosphere with no wind. Landing points ignore the weather. {model.columns[0].info['fallback_reason']}")
    est = [f"{u.label}: {' and '.join(u.estimates)}" for u in model.units if u.estimates and not u.id.endswith(tuple(f".{i}" for i in range(2, 13)))]
    qn = max(float(np.abs(np.linalg.norm(np.vstack(x.y)[:, 6:10], axis=1) - 1).max()) for x in run.tracks)
    return dict(
        name=sc.name, vehicle_name=sc.vehicle.name, mode=sc.mode, tracks=tracks, events=run.events, parts=parts_json(model), burns=burns_json(model, run), observed_burns=observed,
        weather=weather_json(model), wind_effect=wind_effect(run, still) if still else [], end_s=max(t["end_s"] for t in tracks),
        readiness=readiness(sc, model), fidelity=fidelity(sc, run), estimates=est, warnings=warnings, comparison=comparison,
        vehicle_length_m=max(u.x0 + (u.c.length_m or 0) for u in model.units),
        numerics=dict(accepted=run.steps, rejected=run.rejected, rtol=run.rtol, quaternion_error=qn,
                      finite=all(np.isfinite(np.vstack(x.y)).all() for x in run.tracks), lowest_mass_kg=min(float(np.vstack(x.d)[:, IX["mass"]].min()) for x in run.tracks)),
        channels={k: dict(label=a, unit=b, group=g, note=n) for k, (a, b, g, n) in CHANNELS.items()},
        assumptions=assumptions(sc, run))


def assumptions(sc: Scenario, run: Run):
    p = sc.physics
    out = ["Earth is the WGS 84 ellipsoid" + (", turning at 7.292115e-5 rad/s." if p.earth_rotation else ". Its rotation is switched off."),
           "Gravity is a central field" + (" with the J2 flattening term. Higher terms change these flights by far less than the uncertainty of the inputs." if p.j2 else ". The J2 term is switched off."),
           f"The surface is the ellipsoid {sc.landing_height_m:g} m up. Terrain, water depth and drift after landing are not modelled.",
           "Objects do not collide, shield each other or pull on each other's air."]
    if p.aerodynamics:
        out.append("Where no test data are entered, drag, lift and moments come from each part's outline: NASA TR R-474 for bodies, Barrowman for fins, and textbook fits for base drag and skin friction.")
        out.append("Strapped parts add their own forces to the stack. Interference between bodies, plumes and sloshing are left out.")
    else:
        out.append("Air forces are switched off.")
    if p.rotation:
        out.append("Bodies are rigid. The changing inertia and the gas leaving the nozzle are included in the rotation equation; their sign and size were compared with NASA check cases.")
    if sc.adjustments:
        out.append(f"Corrections fitted to measurements are applied to {len(sc.adjustments)} input{'s' if len(sc.adjustments) > 1 else ''}. They are listed under Data.")
    if sc.launch.mode == "pad":
        out.append("The vehicle leaves the pad when thrust exceeds weight. Drag on the rail is neglected.")
    if sc.steering.mode != "none" and sc.launch.mode == "pad":
        out.append("Steering is ideal: it knows the attitude exactly and is limited only by nozzle angle and thruster moment. It stops at the time entered, or when the last motor burns out. In a gravity turn the nose follows the velocity over ground after the pitch-over, so wind early in the climb bends the whole path.")
    if any(t.kind == "fragment" for t in run.tracks):
        out.append("Fragment counts, masses, areas and speeds are entered assumptions. Their release directions are random and repeat with the seed.")
    out.append("A simulation estimates where objects could land. It does not locate or identify any physical object.")
    return out
