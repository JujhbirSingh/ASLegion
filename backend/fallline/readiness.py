"""Checks on entered propulsion and mass before a flight, and suggested changes with their effect.

Thrust to weight is T / (m g) at the pad, with g from the WGS 84 normal gravity formula at the
launch latitude and height. Suggestions are only calculated. Nothing is changed by itself.
"""
from __future__ import annotations

import math

import numpy as np

from . import air, shapes
from . import kernel as K
from .engine import EPS, Model, Run
from .atmosphere import GRID as K_GRID
from .schema import Scenario, ScenarioProblem

ROBUST = 1.2             # below this the margin is reported as thin
IX = {n: i for i, n in enumerate(K.DIAG)}


def gravity(lat_deg, h):
    """WGS 84 normal gravity with the free-air correction, centrifugal part included."""
    s = math.sin(math.radians(lat_deg)) ** 2
    g = 9.7803253359 * (1 + 0.00193185265241 * s) / math.sqrt(1 - 0.00669437999013 * s)
    return g * (1 - 2 / 6378137.0 * (1 + 0.00335281066 + 0.00344978650684 - 2 * 0.00335281066 * s) * h + 3 * h * h / 6378137.0 ** 2)


def pad(model: Model):
    """Thrust, mass and their ratio at the pad, with no flight calculated."""
    sc, la = model.sc, model.sc.launch
    r = Run(model, {}, False, 1e-6, None, model.atm)
    r.log["liftoff"] = 0.0
    r.plan_burns(model.units, 0.0)
    first = {k: t for k, t in r.lit.items()}
    g = gravity(la.latitude_deg, la.altitude_m)
    p0 = float(K.air(math.radians(la.latitude_deg), math.radians(la.longitude_deg), la.altitude_m, model.atm, model.cols)[1])
    if not first:
        m = float(r.rows(model.units, [0.0])[0, K.MASS])
        return dict(thrust_n=0.0, mass_kg=m, gravity_mps2=g, weight_n=m * g, twr=0.0, leaves=False, air_pressure_pa=p0, at_s=0.0, motors=[])
    t0 = min(first.values())
    t = t0 + EPS + np.arange(0, 120, 0.02)
    rows = r.rows(model.units, t)
    T = rows[:, K.FX] - p0 * rows[:, K.AX]
    w = rows[:, K.MASS] * g
    need = w * math.sin(math.radians(la.elevation_deg))
    up = np.nonzero(T > need)[0]
    start = T[: 150]                                       # thrust has built up once it reaches 90 % of its peak in the first 3 s
    j = int(np.nonzero(start >= 0.9 * start.max())[0][0]) if start.max() > 0 else 0
    return dict(thrust_n=float(T[j]), mass_kg=float(rows[j, K.MASS]), gravity_mps2=g, weight_n=float(w[j]), twr=float(T[j] / w[j]), leaves=bool(len(up)), leaves_at_s=float(t[up[0]] - t0) if len(up) else None, air_pressure_pa=p0,
                at_s=float(t[j]), motors=[k for k, v in first.items() if v <= t[j]], launch_mass_kg=float(r.rows(model.units, [t0])[0, K.MASS]))


def static_margin(model: Model):
    """Distance from the centre of pressure to the centre of mass at launch, in body diameters. Positive is stable."""
    units = model.units
    if not all(u.rot_ok for u in units):
        return None
    a = model.aero([u.id for u in units])
    if a["method"] == "none":
        return None
    m = int(np.searchsorted(a["machs"], 0.3))
    k = int(np.searchsorted(shapes.ALPHA, math.radians(2)))
    c = a["grid"][0, min(m, len(a["machs"]) - 1), k]
    if abs(c[1]) < 1e-6:
        return None
    cp = a["xref"] + c[2] / c[1] * a["L"]
    r = Run(model, {}, False, 1e-6, None, model.atm)
    cg = float(r.rows(units, [0.0])[0, K.CGX])
    return dict(calibres=float((cg - cp) / a["D"]), cp_m=float(cp), cg_m=cg)


def summary(model: Model):
    """Figures used to compare a design before and after a change."""
    p, s = pad(model), static_margin(model)
    out = dict(twr=p["twr"], launch_mass_kg=p.get("launch_mass_kg", p["mass_kg"]), margin_cal=s["calibres"] if s else None, apogee_m=None, top_speed_mps=None, lost=None)
    try:
        run = model.run(rtol=1e-6)
    except ScenarioProblem:
        return out, None, p, s
    top, fast = 0.0, 0.0
    for tr in run.tracks:
        d = np.vstack(tr.d)
        top, fast = max(top, float(d[:, IX["alt_m"]].max())), max(fast, float(d[:, IX["speed"]].max()))
    d, t = np.vstack(run.tracks[0].d), np.concatenate(run.tracks[0].t)
    lost = None
    if run.tracks[0].rotation:
        bad = np.nonzero((d[:, IX["aero_total_deg"]] > 30) & (d[:, IX["q_pa"]] > 1000) & (d[:, IX["vd"]] < 0) & (t > 0.5))[0]
        lost = float(t[bad[0]]) if len(bad) else None
    out.update(apogee_m=top, top_speed_mps=fast, lost=lost)
    return out, run, p, s


def _prepare(sc: Scenario):
    from . import service
    col = air.launch_column(sc)
    burns, _ = service._solve_burns(sc, [col])
    return Model(sc, [col], burns), col


def report(sc: Scenario) -> dict:
    """Plain statements with the numbers behind them. Raises ScenarioProblem while inputs are missing."""
    model, col = _prepare(sc)
    figures, run, p, margin = summary(model)
    checks = []

    def add(key, label, state, text, numbers=(), formula=None):
        checks.append(dict(key=key, label=label, state=state, text=text, numbers=[dict(label=a, value=b, unit=c) for a, b, c in numbers], formula=formula))

    if sc.launch.mode == "pad":
        nums = [("Thrust at the pad", p["thrust_n"], "N"), ("Mass", p["mass_kg"], "kg"), ("Local gravity", p["gravity_mps2"], "m/s²"), ("Weight", p["weight_n"], "N"), ("Thrust to weight", p["twr"], ""),
                ("Time after T+0", p["at_s"], "s"), ("Air pressure", p["air_pressure_pa"], "Pa")]
        f = "TWR = T / (m g)"
        if not p["motors"] and not p["leaves"]:
            add("twr", "Thrust to weight", "no_go", "No motor ignites on the pad, so the rocket stays where it is.", nums, f)
        elif not p["leaves"]:
            add("twr", "Thrust to weight", "no_go", f"No-go under entered assumptions. Thrust never exceeds weight during the burn. At the pad it is {p['twr']:.2f} times the weight.", nums, f)
        elif p["twr"] < 1:
            add("twr", "Thrust to weight", "no_go", f"No-go under entered assumptions. Thrust at the pad is only {p['twr']:.2f} times the weight. The rocket sits there burning propellant and lifts off {p['leaves_at_s']:.1f} s later, once it is light enough.", nums, f)
        elif p["twr"] < ROBUST:
            add("twr", "Thrust to weight", "caution", f"It lifts off with little to spare. Thrust is only {100 * (p['twr'] - 1):.0f} % above weight, so small errors in mass or thrust decide whether it leaves.", nums, f)
        else:
            add("twr", "Thrust to weight", "ok", f"Thrust is {p['twr']:.2f} times the weight at the pad.", nums, f)
    for u in {u.c.id: u for u in model.units if u.burn}.values():
        b, c = u.burn, u.c
        total = float(b.burned[-1])
        left = b.propellant - total
        nums = [("Propellant on board", b.propellant, "kg"), ("Used by the burn", total, "kg"), ("Burn time", b.duration, "s"), ("Mean vacuum thrust", float(np.trapezoid(b.f_vac, b.t) / b.duration), "N"),
                ("Vacuum specific impulse", b.isp_vac, "s")]
        ignites = run is not None and c.id in run.lit and run.lit[c.id] <= max(t.t_end for t in run.tracks)
        n = f"{c.name}, each" if c.attach == "strapped" and c.count > 1 else c.name
        if b.isp_vac > 480:
            add(f"burn:{c.id}", f"{n}: burn", "caution", "The entered thrust and propellant imply a specific impulse above common chemical propellants. One of them is probably wrong.", nums, "Isp = ∫T dt / (g₀ m)")
        elif run is not None and not ignites:
            add(f"burn:{c.id}", f"{n}: burn", "caution", "This motor never ignites in this flight. Check its ignition event.", nums)
        elif left > 0.005 * b.propellant:
            add(f"burn:{c.id}", f"{n}: burn", "caution", f"{left:,.1f} kg of propellant is left when the burn ends and is carried along.", nums, "m = m₀ − ∫ṁ dt")
        else:
            add(f"burn:{c.id}", f"{n}: burn", "ok", f"The burn lasts {b.duration:.1f} s and uses all its propellant." if not b.notes else b.notes[0], nums, "m = m₀ − ∫ṁ dt")
    if run is not None:
        for c in sc.vehicle.components:
            ts = run.log.get(f"separation:{c.id}")
            tb = run.log.get(f"burnout:{c.id}")
            if ts is not None and tb is not None and tb > ts + 0.05:
                add(f"sep:{c.id}", f"{c.name}: separation", "caution", f"It separates at T+{ts:.1f} s while its motor still burns, until T+{tb:.1f} s.")
    for c in sc.vehicle.components:
        if c.parachute and c.parachute.trigger.kind == "altitude" and (c.parachute.trigger.altitude_m or 0) <= sc.landing_height_m:
            add(f"chute:{c.id}", f"{c.name}: parachute", "caution", f"It is set to open at {c.parachute.trigger.altitude_m or 0:,.0f} m, which is not above the landing height of {sc.landing_height_m:,.0f} m. It never opens.")
    if margin:
        steered = sc.steering.mode != "none"
        nums = [("Centre of mass from the base", margin["cg_m"], "m"), ("Centre of pressure from the base", margin["cp_m"], "m"), ("Static margin", margin["calibres"], "diameters")]
        f = "margin = (x_cg − x_cp) / d"
        if margin["calibres"] >= 1 or steered and margin["calibres"] > 0:
            add("stability", "Stability at launch", "ok", f"The centre of mass is {margin['calibres']:.1f} diameters ahead of the centre of pressure, so the air steadies the rocket.", nums, f)
        elif steered:
            add("stability", "Stability at launch", "caution" if figures["lost"] else "ok", "The air alone would turn the rocket, and steering has to hold it." + (f" It fails to at T+{figures['lost']:.0f} s." if figures["lost"] else " It does in this simulation."), nums, f)
        else:
            add("stability", "Stability at launch", "no_go" if margin["calibres"] < 0 else "caution",
                "The centre of pressure is ahead of the centre of mass, so the rocket turns over without steering." if margin["calibres"] < 0 else f"The margin is only {margin['calibres']:.1f} diameters. One to two is common for unsteered rockets.", nums, f)
    else:
        add("stability", "Stability at launch", "unknown", "Stability needs dimensions and lift data for every part.")
    for key, label, want, got, unit in (("altitude", "Target altitude", sc.targets.altitude_m, figures["apogee_m"], "m"), ("speed", "Target speed", sc.targets.speed_mps, figures["top_speed_mps"], "m/s")):
        if want is None:
            continue
        nums = [("Target", want, unit), ("Simulated", got, unit)]
        if got is None:
            add(key, label, "no_go", "It is not reached, because the rocket does not fly with these inputs.", nums)
        else:
            add(key, label, "ok" if got >= want else "no_go", "Reached in the simulation." if got >= want else f"Not reached. The flight gets to {100 * got / want:.0f} % of it.", nums)
    states = [c["state"] for c in checks]
    return dict(checks=checks, verdict="no_go" if "no_go" in states else "caution" if "caution" in states else "ready", figures=figures, weather=col.info,
                statement="These results follow from the entered values. They are not a safety approval.")


def sensitivity(sc: Scenario) -> dict:
    """How far each uncertain input, moved alone by its spread, shifts the landing points. Missing values use estimates with wider spreads."""
    from .uncertainty import ADD_KEYS, available_inputs, perturbed_air
    from .geo import great_circle_m
    model, _ = _prepare(sc)
    hits = lambda r: {t.id: t.impact for t in r.tracks if t.impact and t.kind != "fragment"}
    base = hits(model.run(record=False, rtol=1e-6))
    rows = []
    for x in available_inputs(sc, model.columns):
        name = x["key"].split(":")[0]
        if not x["enabled"] or x["spread"] <= 0:
            continue
        worst, where = 0.0, None
        for s in (-1.0, 1.0):
            if name == "wind":
                draw = {"wind": np.array([np.full(len(K_GRID), s * x["spread"]), np.zeros(len(K_GRID))])}
            elif name in ADD_KEYS:
                draw = {x["key"]: np.array([0.0, s, 0.0][: ADD_KEYS[name]]) * x["spread"]}
            else:
                draw = {x["key"]: 1 + s * x["spread"] / 100 if x["multiplier"] else s * x["spread"]}
            try:
                h = hits(model.run(draw, record=False, rtol=1e-6, atm=perturbed_air(model, draw)))
            except ScenarioProblem:
                worst, where = None, "The rocket does not leave the pad with this change."
                break
            for k, b in base.items():
                if k in h:
                    m = float(great_circle_m(b["latitude_deg"], b["longitude_deg"], h[k]["latitude_deg"], h[k]["longitude_deg"]))
                    if m > worst:
                        worst, where = m, k
        names = {u.id: u.label for u in model.units} | {"vehicle": sc.vehicle.name}
        rows.append(dict(key=x["key"], label=x["label"], spread=x["spread"], unit=x["unit"], basis=x["basis"], measure=x["measure"], shift_m=worst, object=names.get(where, where)))
    rows.sort(key=lambda r: -(math.inf if r["shift_m"] is None else r["shift_m"]))
    return dict(rows=rows)


# ---- suggested changes ----------------------------------------------------------------------------

def _scale_thrust(sc, ids, k):
    """More thrust from the same propellant: the burn gets shorter by the same factor."""
    s = sc.model_copy(deep=True)
    changes = []
    for i, c in enumerate(s.vehicle.components):
        if c.id not in ids or not c.motor:
            continue
        m, p = c.motor, f"vehicle.components.{i}.motor"
        if m.method == "thrust_curve":
            m.thrust_curve = [(round(t / k, 4), round(f * k, 3)) for t, f in m.thrust_curve]
            if m.mass_flow_curve:
                m.mass_flow_curve = [(round(t / k, 4), round(f * k, 5)) for t, f in m.mass_flow_curve]
            changes.append((f"{p}.thrust_curve", f"{c.name}: thrust", f"× {k:.2f}, burn time ÷ {k:.2f}"))
        elif m.method in ("isp", "engine"):
            old = m.burn_duration_s
            if m.mass_flow_kg_s:
                m.mass_flow_kg_s = float(f"{m.mass_flow_kg_s * k:.6g}")
            if m.mass_flow_curve:
                m.mass_flow_curve = [(round(t / k, 4), round(f * k, 5)) for t, f in m.mass_flow_curve]
            if old:
                m.burn_duration_s = float(f"{old / k:.6g}")
            changes.append((p, f"{c.name}: mass flow and thrust", f"× {k:.2f}" + (f", burn {old:g} s to {m.burn_duration_s:g} s" if old else "")))
    return s, changes


def fixes(sc: Scenario) -> dict:
    """Concrete changes that answer a failed check, each simulated before it is offered."""
    model, _ = _prepare(sc)
    before, run, p, margin = summary(model)
    ideas = []
    el = math.sin(math.radians(sc.launch.elevation_deg))
    if sc.launch.mode == "pad" and p["twr"] < ROBUST and p["twr"] > 0:
        k = 1.5 / p["twr"]
        s, ch = _scale_thrust(sc, {u.c.id for u in model.units if u.c.id in p["motors"]}, k)
        if ch:
            ideas.append(("More thrust, shorter burn", f"Thrust would have to be {k:.2f} times higher for a ratio of 1.5. This means a different motor, not a setting.", s, ch))
        spare = p["mass_kg"] - p["thrust_n"] / (1.5 * p["gravity_mps2"])
        dry = [(i, c) for i, c in enumerate(sc.vehicle.components) if c.dry_mass_kg]
        total = sum(c.dry_mass_kg * (c.count if c.attach == "strapped" else 1) for _, c in dry)
        if 0 < spare < 0.6 * total:
            s = sc.model_copy(deep=True)
            f, ch = 1 - spare / total, []
            for i, c in dry:
                s.vehicle.components[i].dry_mass_kg = float(f"{c.dry_mass_kg * f:.5g}")
                ch.append((f"vehicle.components.{i}.dry_mass_kg", f"{c.name}: dry mass", f"{c.dry_mass_kg:g} to {s.vehicle.components[i].dry_mass_kg:g} kg"))
            ideas.append(("Less dry mass", f"Taking {spare:,.4g} kg off the structure in total gives a ratio of 1.5 with the same motor.", s, ch))
    if margin and margin["calibres"] < 1 and sc.steering.mode == "none":
        i, c = next(((i, c) for i, c in enumerate(sc.vehicle.components) if c.attach == "inline" and c.diameter_m and c.length_m and c.shape == "cylinder" and c.aero.method == "geometry"), (None, None))
        if c is not None:
            from .schema import Fins
            d = c.diameter_m
            for span in (0.6, 0.8, 1.0, 1.25, 1.5, 2.0, 2.5):
                s = sc.model_copy(deep=True)
                root = float(f"{min(1.4 * span * d, c.length_m):.3g}")
                s.vehicle.components[i].fins = Fins(count=c.fins.count if c.fins else 4, root_chord_m=root, tip_chord_m=float(f"{root / 2:.3g}"), span_m=float(f"{span * d:.3g}"), sweep_m=float(f"{root / 2:.3g}"), position_m=0)
                m2 = static_margin(_prepare(s)[0])
                if m2 and m2["calibres"] >= 1.5:
                    n = s.vehicle.components[i].fins
                    ideas.append(("Larger fins" if c.fins else "Add fins", "Fins at the base move the centre of pressure back behind the centre of mass. Their mass is not added.", s,
                                  [(f"vehicle.components.{i}.fins", f"{c.name}: fins", f"{n.count} fins, span {n.span_m:g} m, root {n.root_chord_m:g} m, tip {n.tip_chord_m:g} m")]))
                    break
    want = sc.targets.altitude_m
    if want and run is not None and before["apogee_m"] and before["apogee_m"] < want:
        movers = [(i, c) for i, c in enumerate(sc.vehicle.components) if c.motor and c.motor.method == "isp" and c.motor.propellant_mass_kg and c.motor.burn_duration_s and not c.motor.mass_flow_curve]

        def grown(k):
            s = sc.model_copy(deep=True)
            for i, _ in movers:
                m = s.vehicle.components[i].motor
                m.propellant_mass_kg = float(f"{m.propellant_mass_kg * k:.5g}")
                m.burn_duration_s = float(f"{m.burn_duration_s * k:.5g}")
            return s
        if movers:
            lo, hi, best = 1.0, None, None
            for k in (1.1, 1.25, 1.5, 2.0, 3.0):
                f, *_ = summary(_prepare(grown(k))[0])
                if f["apogee_m"] and f["apogee_m"] >= want:
                    hi = k
                    break
                lo = k
            if hi:
                for _ in range(6):
                    mid = 0.5 * (lo + hi)
                    f, *_ = summary(_prepare(grown(mid))[0])
                    lo, hi = (lo, mid) if f["apogee_m"] and f["apogee_m"] >= want else (mid, hi)
                best = grown(hi)
                ideas.append(("More propellant at the same thrust", f"{100 * (hi - 1):.0f} % more propellant and burn time reaches the target. Tank mass is not added, so the real need is larger.", best,
                              [(f"vehicle.components.{i}.motor", f"{c.name}: propellant", f"{c.motor.propellant_mass_kg:g} to {best.vehicle.components[i].motor.propellant_mass_kg:g} kg") for i, c in movers]))
    out = []
    for title, why, s, ch in ideas:
        try:
            after, *_ = summary(_prepare(s)[0])
        except ScenarioProblem:
            continue
        out.append(dict(title=title, why=why, changes=[dict(path=a, label=b, text=c) for a, b, c in ch], before=before, after=after, scenario=s.model_dump(mode="json")))
    return dict(fixes=out, before=before)
