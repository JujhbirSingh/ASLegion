"""Flies the powered part of a scenario a second time with RocketPy, as an independent comparison.

Only RocketPy's documented classes are used: Environment, Rocket, GenericMotor and Flight in its
6-DOF mode. RocketPy has no steering and flies one body with one motor, so the comparison covers the
flight from the pad to the first separation, second ignition, parachute or the top of the arc. A
scenario outside that range is refused with the reason.

Both programs get the same masses, thrust and air, and RocketPy gets the drag curve found here. Lift and stability come from each
program's own equations.
"""
from __future__ import annotations

import contextlib
import io
import math
import warnings as pywarnings

import numpy as np

from . import kernel as K
from .atmosphere import GRID
from .engine import Model, Run
from .geo import great_circle_m
from .readiness import pad
from .schema import Scenario, ScenarioProblem

IX = {n: i for i, n in enumerate(K.DIAG)}


def blockers(sc: Scenario, model: Model) -> list[str]:
    """Why RocketPy cannot represent this flight. Empty when it can."""
    out = []
    if sc.launch.mode != "pad":
        out.append("The flight starts in the air. This comparison starts on a launch rail.")
    if sc.steering.mode != "none":
        out.append("The rocket is steered. RocketPy's rigid-body flight has no thrust steering in this comparison.")
    if any(c.attach != "inline" for c in sc.vehicle.components):
        out.append("The rocket has parts beside or around its main body. RocketPy needs one body of revolution here.")
    r = Run(model, {}, False, 1e-6, None, model.atm)
    r.log["liftoff"] = 0.0
    r.plan_burns(model.units, 0.0)
    if len([t for t in r.lit.values() if t <= 1e-6]) != 1:
        out.append("The comparison needs exactly one motor that ignites on the pad.")
    if sc.launch.elevation_deg <= 0:
        out.append("The launch direction must point upwards.")
    if any(c.length_m is None or c.diameter_m is None for c in sc.vehicle.components):
        out.append("Every part needs a length and a diameter.")
    if any(c.cg_offset_y_m or c.cg_offset_z_m or (c.motor and (c.motor.misalignment_deg or c.motor.thrust_offset_m)) for c in sc.vehicle.components):
        out.append("The thrust or mass is off the centre line. Both must be on it for this comparison.")
    return out


def _drag(d, on, radius):
    """Drag coefficient against Mach number as it came out of this program's flight, on RocketPy's reference area."""
    M, q = d[:, IX["mach"]], d[:, IX["q_pa"]]
    ok = on & (q > 50) & np.isfinite(M)
    if ok.sum() < 4:
        return None
    cd = d[ok, IX["drag_n"]] / (q[ok] * math.pi * radius ** 2)
    M = M[ok]
    edges = np.arange(0, M.max() + 0.08, 0.04)
    k = np.digitize(M, edges)
    pts = [(float(M[k == i].mean()), float(np.median(cd[k == i]))) for i in np.unique(k)]
    return [(0.0, pts[0][1])] + [x for x in pts if x[0] > 1e-3] + [(pts[-1][0] + 5, pts[-1][1])]


def _rocket(sc, model, u, p0, d, t):
    from rocketpy import GenericMotor, Rocket
    b, units = u.burn, model.units
    area = b.exit_area
    parts = []                                              # everything except the burning motor's propellant
    for x in units:
        parts.append((x.dry, x.cg[0], x.inertia[0, 0], x.inertia[1, 1]))
        if x.burn and x.id != u.id and x.burn.propellant > 0:
            R = 0.45 * (x.c.diameter_m or 0)
            m = x.burn.propellant
            parts.append((m, x.prop_x, 0.5 * m * R * R, m * (3 * R * R + x.prop_len ** 2) / 12))
    m = sum(p[0] for p in parts)
    cg = sum(p[0] * p[1] for p in parts) / m
    ixx = sum(p[2] for p in parts)
    iyy = sum(p[3] + p[0] * (p[1] - cg) ** 2 for p in parts)
    radius = max(x.c.diameter_m for x in units) / 2
    burning = t <= b.duration
    on, off = _drag(d, burning, radius), _drag(d, ~burning, radius)
    on, off = on or off, off or on
    if on is None:
        raise ValueError("no drag data")
    rocket = Rocket(radius=radius, mass=m, inertia=(iyy, iyy, ixx), power_off_drag=off, power_on_drag=on, center_of_mass_without_motor=cg, coordinate_system_orientation="tail_to_nose")
    thrust = np.column_stack([b.t, np.maximum(b.f_vac - p0 * area, 0)])
    nozzle = math.sqrt(area / math.pi) if area else 0.3 * u.c.diameter_m
    motor = GenericMotor(
        thrust_source=thrust.tolist(), burn_time=b.duration, chamber_radius=0.45 * u.c.diameter_m, chamber_height=u.prop_len, chamber_position=u.prop_x - u.x0,
        propellant_initial_mass=b.propellant, nozzle_radius=nozzle, dry_mass=0, dry_inertia=(0, 0, 0), center_of_dry_mass_position=0, nozzle_position=0,
        coordinate_system_orientation="nozzle_to_combustion_chamber", reference_pressure=p0 if area else None)
    rocket.add_motor(motor, position=u.x0)
    prev = None
    for x in units:
        c, r, top = x.c, x.c.diameter_m / 2, x.x0 + x.c.length_m
        if prev is not None and abs(prev - r) > 1e-6 and c.shape == "cylinder" and c.nose == "flat":
            rocket.add_tail(top_radius=r, bottom_radius=prev, length=max(0.1 * r, 1e-3), position=x.x0, radius=radius)
        pointed = c.length_m if c.shape in ("cone", "ogive") else (c.nose_length_m or 2 * r) if c.nose in ("cone", "ogive") else r if c.nose == "hemisphere" else None
        if pointed and x is units[-1]:
            kind = "conical" if "cone" in (c.shape, c.nose) else "ogive" if "ogive" in (c.shape, c.nose) else "elliptical"
            rocket.add_nose(length=min(pointed, c.length_m), kind=kind, position=top, base_radius=r)
        if c.fins:
            f = c.fins
            rocket.add_trapezoidal_fins(n=f.count, root_chord=f.root_chord_m, tip_chord=max(f.tip_chord_m, 1e-4), span=f.span_m, sweep_length=f.sweep_m,
                                        position=x.x0 + f.position_m + f.root_chord_m, radius=r)
        prev = (c.top_diameter_m if c.shape == "frustum" and c.top_diameter_m is not None else 0 if c.shape in ("cone", "ogive") else c.diameter_m) / 2
    return rocket


def compare(sc: Scenario, model: Model) -> dict:
    why = blockers(sc, model)
    if why:
        return dict(available=False, reasons=why)
    p = pad(model)
    if not p["leaves"]:
        return dict(available=False, reasons=["Thrust does not exceed weight, so neither program leaves the pad."])
    run = model.run(rtol=1e-8)
    tr = run.tracks[0]
    d, t = np.vstack(tr.d), np.concatenate(tr.t)
    lit = [k for k, v in run.lit.items() if v <= 1e-6]
    u = next(x for x in model.units if x.c.id == lit[0])
    ends = [(tr.t_end, "end of the joined flight"), (float(t[int(np.argmax(d[:, IX["alt_m"]]))]), "top of the arc")]
    ends += [(v, "next ignition") for k, v in run.lit.items() if k != lit[0]]
    if tr.chute_t is not None:
        ends.append((tr.chute_t, "parachute"))
    if tr.spans:
        ends.append((tr.spans[0][1], "first separation"))
    until, reason = min(ends)
    la, col = sc.launch, model.columns[0]
    try:
        with pywarnings.catch_warnings(), contextlib.redirect_stdout(io.StringIO()):
            pywarnings.simplefilter("ignore")
            from rocketpy import Environment, Flight
            env = Environment(latitude=la.latitude_deg, longitude=la.longitude_deg, elevation=la.altitude_m, datum="WGS84", max_expected_height=max(80_000.0, float(d[:, IX["alt_m"]].max()) * 1.2))
            keep = (GRID >= la.altitude_m - 500) & (GRID <= 150_000)
            h, wind = GRID[keep], sc.physics.wind
            rows = lambda v: np.column_stack([h, v[keep]]).tolist()
            env.set_atmospheric_model(type="custom_atmosphere", pressure=rows(col.p), temperature=rows(col.T), wind_u=rows(col.u) if wind else 0, wind_v=rows(col.v) if wind else 0)
            stop = t <= until + 1e-9
            rocket = _rocket(sc, model, u, p["air_pressure_pa"], d[stop], t[stop])
            fl = Flight(rocket=rocket, environment=env, rail_length=max(la.rail_length_m or 0, 0.5), inclination=la.elevation_deg, heading=la.azimuth_deg,
                        terminate_on_apogee=True, max_time=until, rtol=1e-7, simulation_mode="6 DOF")
            end = min(until, float(fl.t_final))
            ts = np.linspace(0, end, 80)
            z, v = np.array([fl.z(x) for x in ts], float), np.array([fl.speed(x) for x in ts], float)
            lat, lon = float(fl.latitude(end)), float(fl.longitude(end))
            margin = float(rocket.static_margin(0))
    except Exception as e:
        raise ScenarioProblem([("vehicle", f"RocketPy could not fly this rocket ({type(e).__name__}).")]) from e
    # Each program starts its clock at ignition, so equal times can be compared directly.
    ours_z, ours_v = np.interp(ts, t, d[:, IX["alt_m"]]), np.interp(ts, t, d[:, IX["speed"]])
    la2, lo2 = np.interp(end, t, d[:, 0]), np.interp(end, t, d[:, 1])
    row = lambda label, unit, a, b: dict(label=label, unit=unit, ours=float(a), rocketpy=float(b), difference=float(b - a))
    cg0 = float(ours_z[0] - z[0])                           # reference points differ by where each program puts the rocket on the pad

    from importlib.metadata import version
    return dict(available=True, version=version("rocketpy"), until_s=end, until=reason if end >= until - 1e-3 else "top of the arc in RocketPy", static_margin_rocketpy=margin,
                rows=[row("Altitude at the end", "m", ours_z[-1], z[-1] + cg0), row("Speed at the end", "m/s", ours_v[-1], v[-1]), row("Highest speed", "m/s", ours_v.max(), v.max()),
                      row("Distance from the pad at the end", "m", great_circle_m(la.latitude_deg, la.longitude_deg, la2, lo2), great_circle_m(la.latitude_deg, la.longitude_deg, lat, lon))],
                apart_m=float(great_circle_m(la2, lo2, lat, lon)), t=ts.tolist(), altitude_ours=ours_z.tolist(), altitude_rocketpy=(z + cg0).tolist(), speed_ours=ours_v.tolist(), speed_rocketpy=v.tolist(),
                notes=["Same masses, thrust and air in both. RocketPy gets the drag against Mach number that this app calculated. Lift and stability come from each program's own equations.",
                       "RocketPy uses the weather above the pad along the whole path."])
