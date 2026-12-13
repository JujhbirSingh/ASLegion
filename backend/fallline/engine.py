"""Flies a scenario: joined vehicle, staging, breakup, detached parts and fragments.

Each object is integrated on its own by kernel.fly. Motion between events is continuous; at a
separation the total momentum is unchanged and each piece takes the velocity of its own centre of
mass, including the part due to rotation.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from . import kernel as K
from . import propulsion, shapes
from .constants import GM_EARTH, J2, OMEGA_EARTH, SUTTON_GRAVES_K_AIR, WGS84_A, WGS84_E2
from .geo import direction_ecef, initial_state, matrix_from_quat
from .schema import Component, Scenario, ScenarioProblem, Trigger

MAX_FRAGMENT_TRACKS = 12
LIMIT_NAMES = ("dynamic pressure", "axial load", "lateral load", "dynamic pressure times angle of attack",
               "wall temperature", "aerodynamic moment")
EPS = 1e-9


@dataclass
class Unit:
    """One physical copy of a component, with unknowns replaced by estimates where possible."""
    id: str
    c: Component
    label: str
    x0: float                      # base, m forward of the vehicle base
    y: float
    z: float
    dry: float
    cg: np.ndarray                 # vehicle axes
    inertia: np.ndarray            # 3x3 about its own centre of mass
    burn: propulsion.Burn | None
    prop_x: float
    prop_len: float
    rot_ok: bool                   # enough shape and mass data for rotation
    body: shapes.Body | None
    estimates: list[str]


@dataclass
class Track:
    id: str
    label: str
    kind: str                      # vehicle, part or fragment
    parent: str | None
    t0: float
    rotation: bool
    group: str
    t: list = field(default_factory=list)
    y: list = field(default_factory=list)
    d: list = field(default_factory=list)
    cg: list = field(default_factory=list)
    spans: list = field(default_factory=list)      # (t0, t1, unit ids)
    end: str = "time limit"
    t_end: float = 0.0
    impact: dict | None = None
    exceeded: list = field(default_factory=list)
    chute_t: float | None = None
    info: dict = field(default_factory=dict)


class Model:
    """A scenario prepared for repeated runs. Runs differ only through `draw` multipliers and offsets."""

    def __init__(self, sc: Scenario, columns, burns: dict | None = None):
        self.sc = sc
        self.columns = columns
        self.atm = pack(columns)
        if "density" in sc.adjustments:
            self.atm[:, :, 2] += math.log(max(1 + sc.adjustments["density"] / 100, 0.02))
        self.cols = np.radians([[c.lat, c.lon] for c in columns])
        if not sc.physics.wind:
            self.atm[:, :, 3:] = 0
        self.grids: dict = {}
        self.burns = dict(burns or {})
        self.units = self._resolve()
        self.unit = {u.id: u for u in self.units}

    def _resolve(self):
        sc, parts = self.sc, self.sc.vehicle.components
        problems, units = [], []
        ids = [c.id for c in parts]
        if len(set(ids)) != len(ids):
            problems.append(("vehicle.components", "Two parts share the same identifier."))
        base, inline = {}, []
        x = 0.0
        for c in parts:
            if c.attach == "inline":
                base[c.id] = x
                inline.append(c)
                x += c.length_m or 0.0
        if not inline:
            raise ScenarioProblem([("vehicle.components", "At least one part must be in line with the vehicle axis.")])
        for i, c in enumerate(parts):
            path = f"vehicle.components.{i}"
            geometry = c.length_m is not None and c.diameter_m is not None
            before = len(problems)
            if c.dry_mass_kg is None:
                problems.append((f"{path}.dry_mass_kg", f"{c.name} needs a dry mass. If it is uncertain, enter your best value and widen its range under Results."))
            problems += _aero_problems(c, path, geometry) + _trigger_problems(c, path, ids)
            burn = self.burns.get(c.id)
            if c.motor and burn is None:
                try:
                    burn = self.burns[c.id] = propulsion.build(c.motor)
                except ValueError as e:
                    problems.append((f"{path}.motor", f"{c.name}: {e}"))
            if any(p.startswith(f"{path}.dry_mass") or p.startswith(f"{path}.length") for p, _ in problems[before:]):
                continue
            x0, ring = base.get(c.id, 0.0), 0.0
            if c.attach != "inline":
                host = next((h for h in reversed(inline) if ids.index(h.id) < i), inline[0])
                x0 = base[host.id] + c.base_offset_m
                if c.attach == "strapped":
                    ring = c.radial_offset_m if c.radial_offset_m is not None else ((host.diameter_m or 0) + (c.diameter_m or 0)) / 2
            n = c.count if c.attach == "strapped" else 1
            est, I, cgx, shape = [], None, c.cg_m, None
            if geometry:
                shape = shapes.profile(c, x0)
                ref, ixx, iyy = shapes.shell_mass_properties(*shape, c.dry_mass_kg)
                if cgx is None:
                    cgx = ref - x0
                    est.append("centre of mass")
                if c.inertia_kg_m2 is None:
                    I = np.diag([ixx, iyy, iyy])
                    est.append("moments of inertia")
            if c.inertia_kg_m2 is not None:
                a, b, d, e, f, g = c.inertia_kg_m2
                I = np.array([[a, -e, -f], [-e, b, -g], [-f, -g, d]], float)
                w = np.linalg.eigvalsh(I)
                if w[0] <= 0 or w[0] + w[1] < w[2] * 0.999:
                    problems.append((f"{path}.inertia_kg_m2", f"{c.name}: no real body has these moments of inertia. Each principal moment must be positive and no larger than the sum of the other two."))
            rot_ok = I is not None and cgx is not None and (
                (c.aero.method == "geometry" and geometry) or c.aero.method in ("polar", "none"))
            plen = (c.motor.propellant_length_m if c.motor else None) or 0.8 * (c.length_m or 0)
            pcg = c.motor.propellant_cg_m if c.motor and c.motor.propellant_cg_m is not None else 0.5 * (c.length_m or 0)
            for k in range(n):
                ang = 2 * math.pi * k / n
                y, z = ring * math.cos(ang), ring * math.sin(ang)
                units.append(Unit(
                    c.id if n == 1 else f"{c.id}.{k + 1}", c, c.name if n == 1 else f"{c.name} {k + 1}", x0, y, z,
                    c.dry_mass_kg, np.array([x0 + (cgx or 0.0), y + c.cg_offset_y_m, z + c.cg_offset_z_m]),
                    I if I is not None else np.eye(3), burn, x0 + pcg, plen, rot_ok,
                    shapes.make_body(*shape) if shape else None, est))
        if sc.launch.mode == "state":
            for f, name in (("speed_mps", "speed"), ("flight_path_deg", "flight-path angle"), ("course_deg", "course")):
                if getattr(sc.launch, f) is None:
                    problems.append((f"launch.{f}", f"Starting in flight needs a {name}."))
        if sc.steering.mode == "program":
            g = np.asarray(sc.steering.program or [], float)
            if len(g) < 2 or np.any(np.diff(g[:, 0]) <= 0):
                problems.append(("steering.program", "The attitude program needs at least two rows with increasing times."))
        if sc.vehicle_breakup.kind == "time" and sc.vehicle_breakup.time_s is None:
            problems.append(("vehicle_breakup.time_s", "Enter the breakup time."))
        if problems:
            raise ScenarioProblem(problems)
        return units

    def aero(self, ids):
        """Coefficient grid and reference values for a set of joined units."""
        key = tuple(ids)
        if key in self.grids:
            return self.grids[key]
        units = [self.unit[i] for i in ids]
        a = units[0].c.aero if len(ids) == 1 else self.sc.vehicle.ascent_aero
        method = a.method if a else "geometry"
        solid = [u for u in units if u.body]
        line = [u for u in solid if u.y == 0 and u.z == 0] or solid
        body = None
        if line:
            xs = np.unique(np.concatenate([u.body.x for u in line]))
            r = np.zeros_like(xs)
            for u in line:
                inside = (xs >= u.body.x[0] - EPS) & (xs <= u.body.x[-1] + EPS)
                r[inside] = np.maximum(r[inside], np.interp(xs[inside], u.body.x, u.body.r))
            body = shapes.make_body(xs, np.maximum(r, 0.01 * r.max()))
            length, D, xref = body.length, body.diameter, 0.5 * (xs[0] + xs[-1])
            swet = shapes.trapz(2 * np.pi * body.r, xs)
        else:
            D = math.sqrt(4 / math.pi * ((a.reference_area_m2 if a else None) or 1.0))
            length, xref, swet = D, units[0].cg[0], 0.0
        S = (a.reference_area_m2 if a else None) or math.pi * D * D / 4
        L = (a.reference_length_m if a else None) or D
        clp, machs = 0.0, shapes.MACHS
        if method == "none":
            grid = np.zeros((2, len(machs), len(shapes.ALPHA), 4))
            swet = 0.0
        elif method == "geometry":
            if body is None:
                raise ScenarioProblem([("vehicle", "The joined vehicle has no parts with dimensions. Enter drag data for the joined vehicle.")])
            grid = shapes.body_grid(body, S, L, xref)
            for u in solid:
                if u not in line:
                    grid = grid + shapes.body_grid(u.body, S, L, xref)
                    swet += shapes.trapz(2 * np.pi * u.body.r, u.body.x)
                if u.c.fins:
                    g, c, info = shapes.fin_grid(u.c.fins, u.x0 + u.c.fins.position_m, u.c.diameter_m / 2, S, L, xref)
                    grid = grid + g
                    clp += c
                    swet += 2 * info["area"] * u.c.fins.count
            clp -= 2 * 0.003 * swet * (0.5 * D) ** 2 / (S * L * L)      # skin friction at cf = 0.003
            if a and a.pitch_damping is not None:
                grid[..., 3] = a.pitch_damping
            if a and a.roll_damping is not None:
                clp = a.roll_damping
        else:
            machs, grid = _user_grid(a)
            swet = 0.0
            if a.moment_reference_m is not None:
                xref = (units[0].x0 if len(ids) == 1 else 0.0) + a.moment_reference_m
            clp = a.roll_damping or 0.0
        res = dict(machs=machs, grid=np.ascontiguousarray(grid), S=S, L=L, xref=xref, clp=clp, swet=swet,
                   length=length, D=D, method=method)
        self.grids[key] = res
        return res

    def run(self, draw=None, record=True, rtol=1e-7, until=None, atm=None):
        draw = dict(draw or {})
        for key, a in self.sc.adjustments.items():
            if key == "density":                      # already in self.atm
                continue
            if key.split(":")[0] in ADDITIVE:
                draw[key] = draw.get(key, 0.0) + a
            else:
                draw[key] = draw.get(key, 1.0) * (1 + a / 100)
        return Run(self, draw, record, rtol, until, self.atm if atm is None else atm).go()


# Inputs that shift a value. All others scale one.
ADDITIVE = {"azimuth", "elevation", "speed", "flight_path", "course", "altitude", "cg", "sep_time", "breakup_time"}


def pack(columns):
    return np.stack([np.column_stack([c.T, np.log(np.maximum(c.p, 1e-300)), np.log(np.maximum(c.rho, 1e-300)), c.u, c.v])
                     for c in columns])


def _user_grid(a):
    al = shapes.ALPHA
    deg = np.degrees(al)
    if a.method == "constant":
        machs = np.array([0.0, 100.0])
        cd = np.full((2, len(al)), a.drag_coefficient)
        cl = cm = np.zeros_like(cd)
    elif a.method == "mach_table":
        t = np.array(sorted(a.mach_table), float)
        if len(t) == 1:
            t = np.array([[0.0, t[0, 1]], [100.0, t[0, 1]]])
        machs = t[:, 0]
        cd = np.repeat(t[:, 1:2], len(al), 1)
        cl = cm = np.zeros_like(cd)
    else:
        t = np.array(sorted(a.polar), float)
        machs = np.unique(t[:, 0])
        rows = [t[t[:, 0] == m] for m in machs]
        if len(machs) == 1:
            machs, rows = np.array([0.0, 100.0]), rows * 2
        cd, cl, cm = (np.array([np.interp(deg, r[:, 1], r[:, k]) for r in rows]) for k in (2, 3, 4))
    g = np.zeros((2, len(machs), len(al), 4))
    g[..., 0] = cd * np.cos(al) - cl * np.sin(al)
    g[..., 1] = cl * np.cos(al) + cd * np.sin(al)
    g[..., 2] = cm
    return machs.astype(float), g


def _aero_problems(c, path, geometry):
    a, out = c.aero, []
    if a.method == "geometry" and not geometry:
        out.append((f"{path}.length_m", f"{c.name} needs a length and diameter, or its own drag coefficient and reference area."))
    if a.method in ("constant", "mach_table", "polar") and not a.reference_area_m2 and not c.diameter_m:
        out.append((f"{path}.aero.reference_area_m2", f"{c.name} needs a reference area for its drag coefficient."))
    if a.method == "constant" and a.drag_coefficient is None:
        out.append((f"{path}.aero.drag_coefficient", f"{c.name} needs a drag coefficient."))
    if a.method == "mach_table" and not a.mach_table:
        out.append((f"{path}.aero.mach_table", f"{c.name} needs drag coefficients against Mach number."))
    if a.method == "polar" and not a.polar:
        out.append((f"{path}.aero.polar", f"{c.name} needs its coefficient table."))
    return out


def _trigger_problems(c, path, ids):
    out = []
    items = [("separation.trigger", c.separation.trigger, "separation"), ("breakup.trigger", c.breakup.trigger, "breakup")]
    if c.motor:
        items.append(("motor.ignition", c.motor.ignition, "ignition"))
        if c.motor.ignition.kind == "never":
            out.append((f"{path}.motor.ignition", f"{c.name}: set when its motor ignites, or remove the motor."))
    if c.parachute:
        items.append(("parachute.trigger", c.parachute.trigger, "parachute opening"))
        if c.parachute.drag_area_m2 is None:
            out.append((f"{path}.parachute.drag_area_m2", f"{c.name}: the parachute needs a drag area."))
    for p, t, what in items:
        if t.kind == "time" and t.time_s is None:
            out.append((f"{path}.{p}", f"{c.name}: enter the time of {what}."))
        if t.kind == "altitude" and t.altitude_m is None:
            out.append((f"{path}.{p}", f"{c.name}: enter the altitude of {what}."))
        if t.kind == "after" and t.event not in ("liftoff", "breakup") and t.component not in ids:
            out.append((f"{path}.{p}", f"{c.name}: choose which part's {t.event} sets the {what}."))
    for i, f in enumerate(c.breakup.fragments):
        for k, n in (("mass_kg", "mass"), ("area_m2", "area"), ("drag_coefficient", "drag coefficient")):
            if getattr(f, k) is None:
                out.append((f"{path}.breakup.fragments.{i}.{k}", f"{c.name}, {f.name}: enter a {n} for each fragment."))
    return out


class Run:
    def __init__(self, model, draw, record, rtol, until, atm):
        self.m, self.sc, self.draw = model, model.sc, draw
        self.record, self.rtol, self.atm = record, rtol, atm
        self.tmax = until if until is not None else self.sc.max_flight_time_s
        self.tracks: list[Track] = []
        self.log: dict[str, float] = {}             # event name -> time, including planned burnouts
        self.lit: dict[str, float] = {}             # component -> ignition time
        self.cut: dict[str, float] = {}             # component -> time its motor was stopped by breakup
        self.events: list[dict] = []
        self.warnings: list[str] = []
        self.rng = np.random.default_rng(draw.get("seed", self.sc.uncertainty.seed))
        self.steps = self.rejected = 0

    def k(self, key, default=1.0):
        return self.draw.get(key, default)

    def mult(self, name, u):
        return self.k(f"{name}:{u.c.id}") * self.k(name)

    def add(self, key):
        return self.draw.get(key, 0.0)

    def vec(self, key):
        return np.asarray(self.draw.get(key, (0.0, 0.0, 0.0)), float)

    # ---- timing ------------------------------------------------------------------------------

    def when(self, trig: Trigger, key=""):
        """Time of a trigger, or None while it is unknown or set by altitude."""
        if trig.kind == "time":
            return max(trig.time_s + self.add(key), 0.0)
        if trig.kind == "after":
            name = trig.event if trig.event in ("liftoff", "breakup") else f"{trig.event}:{trig.component}"
            t = self.log.get(name)
            return None if t is None else max(t + trig.delay_s + self.add(key), t)
        return None

    def event(self, name, t, label, kind, track):
        if name not in self.log:
            self.log[name] = t
            self.events.append(dict(name=name, t_s=float(t), label=label, kind=kind, track=track))

    def ignite(self, u, t, track="vehicle"):
        self.lit[u.c.id] = t
        self.event(f"ignition:{u.c.id}", t, f"{u.c.name} ignites", "ignition", track)
        self.event(f"burnout:{u.c.id}", t + self.burn_time(u), f"{u.c.name} burns out", "burnout", track)

    def plan_burns(self, units, now, track="vehicle"):
        """Fix every ignition time that is known by now. Burnout times follow from them."""
        for _ in range(len(units)):
            found = False
            for u in units:
                if u.burn and u.c.id not in self.lit and u.c.id not in self.cut:
                    t = self.when(u.c.motor.ignition, f"ignite_time:{u.c.id}")
                    if t is not None:
                        self.ignite(u, max(t, now), track)
                        found = True
            if not found:
                return

    def burn_time(self, u):
        # More thrust from the same propellant and specific impulse shortens the burn
        return u.burn.duration * self.mult("propellant_mass", u) / self.mult("thrust", u)

    # ---- time tables -------------------------------------------------------------------------

    def table(self, units, t0, t1):
        """Mass properties and thrust on a time grid. Rows are doubled where thrust jumps."""
        marks, fine = [t0, t1], []
        for u in units:
            ti = self.lit.get(u.c.id) if u.burn else None
            if ti is None:
                continue
            tb = self.burn_time(u)
            te = min(ti + tb, self.cut.get(u.c.id, np.inf))
            marks += [x for x in (ti, te) if t0 < x < t1]
            fine += list(ti + u.burn.t * tb / u.burn.duration)
            a, b = max(ti, t0), min(te, t1)
            if b > a:
                fine += list(np.linspace(a, b, max(int(b - a), 8) + 1))
        st = self.sc.steering
        if st.mode == "program":
            fine += [self.log.get("liftoff", 0) + a for a, _ in st.program]
        marks = np.unique(np.round(marks, 9))
        marks = marks[np.concatenate([[True], np.diff(marks) > 1e-6])]
        marks[0] = t0
        if marks[-1] < t1:
            marks[-1 if len(marks) > 1 else 0:] = t1
            if len(marks) == 1:
                marks = np.array([t0, t1])
        fine = np.unique(np.asarray(fine, float))
        out = []
        for a, b in zip(marks[:-1], marks[1:]):
            g = np.concatenate([[a], fine[(fine > a + 1e-5) & (fine < b - 1e-5)], [b]])
            e = g.copy()
            e[0] += EPS
            e[-1] -= EPS
            rows = self.rows(units, e)
            rows[:, 0] = g
            out.append(rows)
        return np.vstack(out)

    def rows(self, units, t):
        t = np.atleast_1d(np.asarray(t, float))
        n = len(t)
        out = np.zeros((n, K.NT))
        out[:, 0] = t
        parts = []
        for u in units:
            km = self.mult("dry_mass", u)
            cg = u.cg + np.array([self.add(f"cg:{u.c.id}"), 0, 0])
            parts.append((np.full(n, u.dry * km), np.repeat(cg[None], n, 0), np.repeat((u.inertia * km)[None], n, 0)))
            if not u.burn or u.burn.propellant <= 0:
                continue
            kp, kt = self.mult("propellant_mass", u), self.mult("thrust", u)
            used = np.zeros(n)
            ti = self.lit.get(u.c.id)
            if ti is not None:
                cut = self.cut.get(u.c.id, np.inf)
                rel = (np.minimum(t, cut) - ti) * kt / kp
                used = u.burn.used(rel) * kp
                on = (rel > 0) & (rel < u.burn.duration) & (t < cut)
                if on.any():
                    self._thrust(out, on, u, rel[on], kt)
            left = np.maximum(u.burn.propellant * kp - used, 0)
            frac = left / (u.burn.propellant * kp)
            R = 0.45 * (u.c.diameter_m or 0.0)
            if u.c.motor.propellant.state == "liquid":   # settled column draining from the bottom
                ln = u.prop_len * frac
                x = u.prop_x - 0.5 * u.prop_len + 0.5 * ln
                ri2 = np.zeros(n)
            else:                                        # grain burning outwards at constant length
                ln = np.full(n, u.prop_len)
                x = np.full(n, u.prop_x)
                ri2 = R * R * (1 - frac)
            I = np.zeros((n, 3, 3))
            I[:, 0, 0] = 0.5 * left * (R * R + ri2)
            I[:, 1, 1] = I[:, 2, 2] = left * (3 * (R * R + ri2) + ln ** 2) / 12
            parts.append((left, np.column_stack([x, np.full(n, u.y), np.full(n, u.z)]), I))
        m = sum(p[0] for p in parts)
        cg = sum(p[0][:, None] * p[1] for p in parts) / m[:, None]
        I = np.zeros((n, 3, 3))
        for a, b, c in parts:
            d = b - cg
            I += c + a[:, None, None] * (np.einsum("ni,ni->n", d, d)[:, None, None] * np.eye(3) - np.einsum("ni,nj->nij", d, d))
        out[:, K.MASS] = m
        out[:, K.CGX:K.CGZ + 1] = cg
        out[:, K.IXX], out[:, K.IYY], out[:, K.IZZ] = I[:, 0, 0], I[:, 1, 1], I[:, 2, 2]
        out[:, K.IXY], out[:, K.IXZ], out[:, K.IYZ] = -I[:, 0, 1], -I[:, 0, 2], -I[:, 1, 2]
        st = self.sc.steering
        if st.mode == "program":
            g = np.asarray(st.program, float)
            out[:, K.TURN] = np.radians(self.sc.launch.elevation_deg - np.interp(t - self.log.get("liftoff", 0), g[:, 0], g[:, 1]))
        md = out[:, K.MDOT]
        out[md > 0, K.XE] /= md[md > 0]
        return out

    def _thrust(self, out, on, u, rel, kt):
        F = np.interp(rel, u.burn.t, u.burn.f_vac) * kt
        md = np.interp(rel, u.burn.t, u.burn.mdot) * kt
        mot = u.c.motor
        mis = math.radians(mot.misalignment_deg)
        ma = math.radians(mot.misalignment_direction_deg)
        d = np.array([math.cos(mis), math.sin(mis) * math.sin(ma), math.sin(mis) * math.cos(ma)])
        d = d + np.array([0, *np.radians(self.vec(f"misalign:{u.c.id}")[:2])])
        d /= np.linalg.norm(d)
        oa, off = math.radians(mot.thrust_offset_direction_deg), mot.thrust_offset_m or 0.0
        p = np.array([u.x0, u.y + off * math.sin(oa), u.z + off * math.cos(oa)])
        c = np.cross(p, d)
        out[on, K.FX:K.FZ + 1] += F[:, None] * d
        out[on, K.AX:K.AZ + 1] += u.burn.exit_area * d
        out[on, K.MX:K.MZ + 1] += F[:, None] * c
        out[on, K.NX:K.NZ + 1] += u.burn.exit_area * c
        out[on, K.XE] += md * u.x0
        out[on, K.MDOT] += md

    # ---- parameters --------------------------------------------------------------------------

    def setup(self, units, steered, rotation):
        sc, ph = self.sc, self.sc.physics
        a = self.m.aero([u.id for u in units])
        P = np.zeros(K.NP)
        P[[K.P_GM, K.P_J2, K.P_OMEGA, K.P_A, K.P_E2]] = (
            GM_EARTH, J2 if ph.j2 else 0.0, OMEGA_EARTH if ph.earth_rotation else 0.0, WGS84_A, WGS84_E2)
        P[K.P_GROUND] = sc.landing_height_m
        P[[K.P_S, K.P_L, K.P_XREF, K.P_CLP, K.P_SWET, K.P_LEN, K.P_DIAM]] = (
            a["S"], a["L"], a["xref"], a["clp"], a["swet"], a["length"], a["D"])
        P[K.P_KD] = self.k("drag") * np.mean([self.k(f"drag:{u.c.id}") for u in units])
        P[K.P_KN] = self.k("normal") * np.mean([self.k(f"normal:{u.c.id}") for u in units])
        P[[K.P_YAWDAMP, K.P_KIDOT, K.P_KJET]] = 1
        I = np.zeros(K.NI, np.int64)
        I[K.I_ROT], I[K.I_AERO], I[K.I_VARMASS] = int(rotation), int(ph.aerodynamics), int(ph.variable_mass)
        lead = max(units, key=lambda u: u.x0 + (u.c.length_m or 0))
        th, mat = lead.c.thermal, lead.c.material
        P[[K.P_RN, K.P_EMIS, K.P_RCT, K.P_TENV]] = 1, 0, 1, 250
        if ph.heating and th.nose_radius_m is not None:
            I[K.I_HEAT] = 1
            P[K.P_RN], P[K.P_KSG] = th.nose_radius_m, SUTTON_GRAVES_K_AIR * self.k("heating")
            if th.wall_thickness_m and mat.density_kg_m3 and mat.specific_heat_j_kgk and mat.emissivity:
                I[K.I_COOL] = 1
                P[K.P_EMIS] = mat.emissivity
                P[K.P_RCT] = mat.density_kg_m3 * mat.specific_heat_j_kgk * th.wall_thickness_m
        st, la = sc.steering, sc.launch
        if steered and st.mode != "none":
            el, az = la.elevation_deg + self.add("elevation"), la.azimuth_deg + self.add("azimuth")
            I[K.I_CTRL] = {"gravity_turn": 2, "program": 3}.get(st.mode, 1)
            P[K.P_DX:K.P_DZ + 1] = direction_ecef(la.latitude_deg, la.longitude_deg, az, el)
            P[K.P_EX:K.P_EZ + 1] = direction_ecef(la.latitude_deg, la.longitude_deg, az, el - 90)
            P[K.P_TKICK], P[K.P_DTKICK] = (st.kick_start_s or 0) + self.log.get("liftoff", 0), st.kick_duration_s or 1
            P[K.P_KICK] = math.radians(st.kick_deg * self.k("kick")) if st.mode == "gravity_turn" else 0
            P[K.P_WN], P[K.P_ZETA], P[K.P_RCS] = st.bandwidth_rad_s, st.damping, st.thruster_moment_nm or 0
            gimballed = [u for u in units if u.burn and u.c.motor.gimbal_deg > 0]
            if gimballed:                                # the lowest steerable motor does the steering
                low = min(gimballed, key=lambda u: u.x0)
                P[K.P_GIMBAL], P[K.P_XGIMBAL] = math.radians(low.c.motor.gimbal_deg), low.x0
        limits, which = np.full(K.NL, np.inf), [None] * K.NL
        if ph.limits:
            for u in units:
                q = u.c.limits
                for i, v in enumerate((q.dynamic_pressure_pa, q.axial_g, q.lateral_g, q.q_alpha_pa_rad, q.wall_temperature_k, q.aero_moment_nm)):
                    if v is not None and v * self.k(f"strength:{u.c.id}") < limits[i]:
                        limits[i], which[i] = v * self.k(f"strength:{u.c.id}"), u
        return P, I, a, limits, which

    # ---- flight ------------------------------------------------------------------------------

    def go(self):
        sc, units = self.sc, list(self.m.units)
        rotation = sc.physics.rotation and all(u.rot_ok for u in units)
        y, t = self.start(units)
        tr = Track("vehicle", sc.vehicle.name, "vehicle", None, t, rotation, "vehicle")
        self.tracks.append(tr)
        self.queue = [(tr, units, y, t)]
        while self.queue:
            self.fly_object(*self.queue.pop(0))
        last = max(tr.t_end for tr in self.tracks)
        stopped = lambda e: e["kind"] in ("ignition", "burnout") and e["t_s"] > self.cut.get(e["name"].split(":")[1], np.inf)
        self.events = sorted((e for e in self.events if e["t_s"] <= last + 1e-6 and not stopped(e)), key=lambda e: e["t_s"])
        return self

    def start(self, units):
        """Initial state, at the moment the vehicle leaves the pad or the rail, or in flight."""
        sc, la = self.sc, self.sc.launch
        el, az = la.elevation_deg + self.add("elevation"), la.azimuth_deg + self.add("azimuth")
        wall = next((u.c.thermal.initial_temperature_k for u in units if u.c.thermal.initial_temperature_k), 288.15)
        om = OMEGA_EARTH if sc.physics.earth_rotation else 0.0
        if la.mode == "state":
            self.event("liftoff", 0.0, "Start in flight", "launch", "vehicle")
            sp = la.speed_mps + self.add("speed")
            fp, co = np.radians([la.flight_path_deg + self.add("flight_path"), la.course_deg + self.add("course")])
            v = [sp * np.cos(fp) * np.cos(co), sp * np.cos(fp) * np.sin(co), -sp * np.sin(fp)]
            return initial_state(la.latitude_deg, la.longitude_deg, la.altitude_m + self.add("altitude"), v,
                                 (az, el, la.roll_deg), la.rates_dps, 0.0, wall, om), 0.0
        self.log["liftoff"] = 0.0
        self.plan_burns(units, 0.0)
        del self.log["liftoff"]
        if not self.lit:
            raise ScenarioProblem([("vehicle", "No motor ignites on the pad. Set an ignition time, or start the flight in the air.")])
        dt = 0.02
        t = np.arange(0, 120.0, dt) + min(self.lit.values()) + EPS
        rows = self.rows(units, t)
        p0 = K.air(np.radians(la.latitude_deg), np.radians(la.longitude_deg), la.altitude_m, self.atm, self.m.cols)[1]
        push = (rows[:, K.FX] - p0 * rows[:, K.AX]) / rows[:, K.MASS]
        s_el = math.sin(math.radians(el))
        acc = push - 9.80665 * s_el
        go = np.nonzero(acc > 0)[0]
        if not len(go):
            raise ScenarioProblem([("vehicle", f"The vehicle never leaves the pad: its highest thrust-to-weight ratio is {push.max() / 9.80665:.2f}. Increase thrust or reduce mass.")])
        i = int(go[0])
        self.event("liftoff", float(t[i]), "Liftoff", "launch", "vehicle")
        s = v = 0.0
        while la.rail_length_m and s < la.rail_length_m and i < len(t) - 1:
            v = max(v + acc[i] * dt, 0.0)                # drag on the rail is neglected
            s += v * dt
            i += 1
        e, a = math.radians(el), math.radians(az)
        vned = np.array([math.cos(e) * math.cos(a), math.cos(e) * math.sin(a), -s_el]) * v
        h = la.altitude_m + (rows[i, K.CGX] + s) * max(s_el, 0.05)
        return initial_state(la.latitude_deg, la.longitude_deg, h, vned, (az, el, la.roll_deg), (0, 0, 0), float(t[i]), wall, om), float(t[i])

    def actions(self, units, tr):
        """Pending triggers of this object: (trigger, event name, unit, timing key)."""
        out = []
        for u in units:
            if len(units) > 1:
                out.append((u.c.separation.trigger, f"separation:{u.c.id}", u, f"sep_time:{u.c.id}"))
            out.append((u.c.breakup.trigger, f"breakup:{u.id}", u, f"breakup_time:{u.c.id}"))
            if u.c.parachute and tr.chute_t is None:
                out.append((u.c.parachute.trigger, f"parachute:{u.id}", u, f"chute_time:{u.c.id}"))
            if u.burn and u.c.id not in self.lit and u.c.id not in self.cut and u.c.motor.ignition.kind == "altitude":
                out.append((u.c.motor.ignition, f"ignition:{u.c.id}", u, ""))
        if tr.id == "vehicle":
            out.append((self.sc.vehicle_breakup, "breakup", None, "breakup_time"))
        return [a for a in out if a[1] not in self.log]

    def steering_end(self, units):
        """Steering stops at the entered time, or once no motor on board has anything left to burn."""
        if self.sc.steering.end_s is not None:
            return self.sc.steering.end_s + self.log.get("liftoff", 0)
        ends = [0.0]
        for u in units:
            if u.burn and u.c.id not in self.cut:
                ti = self.lit.get(u.c.id)
                ends.append(np.inf if ti is None else ti + self.burn_time(u))
        return max(ends)

    def fly_object(self, tr, units, y, t):
        chute, reported = None, set()
        for _ in range(400):
            self.plan_burns(units, t, tr.id)
            acts = self.actions(units, tr)
            timed = [(max(x, t), name, u) for trig, name, u, key in acts if (x := self.when(trig, key)) is not None]
            nxt = min(timed, key=lambda a: a[0]) if timed else None
            alts = [(trig.altitude_m, 1.0 if trig.direction == "up" else -1.0, name, u) for trig, name, u, _ in acts if trig.kind == "altitude"]
            t1 = min(nxt[0] if nxt else self.tmax, self.tmax)
            off = self.steering_end(units) if tr.id == "vehicle" else 0.0
            if t + 1e-6 < off < t1:
                t1, nxt = off, (off, "steering", None)
            if t1 > t + 1e-6:
                tt = self.table(units, t, t1)
                P, I, a, limits, which = self.setup(units, tr.id == "vehicle" and t < off - 1e-6, tr.rotation)
                for i in reported:
                    limits[i] = np.inf
                if chute:
                    P[[K.P_CDA, K.P_TOPEN, K.P_TFILL, K.P_XCHUTE]] = chute
                code, idx, ts, ys, n, rej = K.fly(
                    t, t1, y, np.unique(tt[:, 0]), tt, self.atm, self.m.cols, a["machs"], a["grid"], P, I, limits,
                    np.array([[x[0], x[1]] for x in alts], float).reshape(-1, 2), self.rtol, self.record, 1.0 if self.record else 20.0)
                self.steps += n
                self.rejected += rej
                if self.record:
                    tr.t.append(ts)
                    tr.y.append(ys)
                    tr.d.append(K.diagnose(ts, ys, tt, self.atm, self.m.cols, a["machs"], a["grid"], P, I))
                    tr.cg.append(np.column_stack([np.interp(ts, tt[:, 0], tt[:, K.CGX + j]) for j in range(3)]))
                y = ys[-1].copy()
                tr.spans.append((t, float(ts[-1]), [u.id for u in units]))
                t = tr.t_end = float(ts[-1])
                if code in (K.END_BAD, K.END_STEPS):
                    tr.end = "numerical failure" if code == K.END_BAD else "step limit"
                    return
                if code == K.END_GROUND:
                    self.land(tr, y, t, tt, a, P, I)
                    return
                if code == K.END_LIMIT:
                    if self.exceed(tr, units, y, t, idx, limits, which):
                        return
                    reported.add(idx)
                    continue
                if code == K.END_ALTITUDE:
                    nxt = (t, *alts[idx][2:])
                elif t >= self.tmax - 1e-6:
                    return
            if nxt is None:
                return
            _, name, u = nxt
            kind = name.split(":")[0]
            if kind == "steering":
                continue
            if kind == "separation":
                units, y = self.separate(tr, units, u, y, t)
            elif kind == "ignition":
                self.ignite(u, t, tr.id)
            elif kind == "parachute":
                p = u.c.parachute
                chute = (p.drag_area_m2 * self.k(f"chute:{u.c.id}"), t, p.fill_time_s or 1.0,
                         u.x0 + (p.attach_m if p.attach_m is not None else (u.c.length_m or 0)))
                tr.chute_t = t
                self.event(name, t, f"{u.label} parachute opens", "parachute", tr.id)
            elif name == "breakup":
                self.break_vehicle(tr, units, y, t, "Vehicle breaks up")
                return
            else:
                self.event(name, t, f"{u.label} breaks up", "breakup", tr.id)
                self.cut.setdefault(u.c.id, t)
                if len(units) == 1:
                    tr.end = "breakup"
                    self.fragment(u, y, t, tr.id)
                    return
                ya, y = self.split(units, [u], y, t, np.zeros(3), None, tr.rotation)
                units = [x for x in units if x.id != u.id]
                self.fragment(u, ya, t, tr.id)
        tr.end = "too many events"

    # ---- events ------------------------------------------------------------------------------

    @staticmethod
    def axes(y, rotation):
        """Body axes in ECI. Without computed attitude, x is taken along the velocity."""
        if rotation:
            return matrix_from_quat(y[6:10])
        v = y[3:6] / max(np.linalg.norm(y[3:6]), EPS)
        a = np.cross(v, y[:3])
        a /= max(np.linalg.norm(a), EPS)
        return np.column_stack([v, a, np.cross(v, a)])

    def split(self, units, leaving, y, t, dv_body, spin, rotation):
        """States of the leaving and the remaining group. Linear momentum is conserved."""
        keep = [u for u in units if u not in leaving]
        ra, rb, rs = (self.rows(g, t + EPS)[0] for g in (leaving, keep, units))
        R = self.axes(y, rotation)
        ma, mb = ra[K.MASS], rb[K.MASS]
        out = []
        for row, share in ((ra, mb / (ma + mb)), (rb, -ma / (ma + mb))):
            d = row[K.CGX:K.CGZ + 1] - rs[K.CGX:K.CGZ + 1]
            z = y.copy()
            z[:3] += R @ d
            z[3:6] += R @ (np.cross(y[10:13], d) + dv_body * share)
            out.append(z)
        if spin is not None and rotation:
            out[0][10:13] += spin
            out[1][10:13] -= np.linalg.solve(_tensor(rb), _tensor(ra) @ spin)
        return out

    def separate(self, tr, units, u, y, t):
        """Detach every copy of a component, with whatever is still joined below it."""
        c = u.c
        group = [x for x in units if x.c.id == c.id]
        pieces = [[g] for g in group]
        if c.attach == "inline":
            low = [x for x in units if x.c.attach == "inline" and x.x0 < u.x0 - 1e-6]
            bases = [x.x0 for x in low + [u]]
            riders = [x for x in units if x.c.attach != "inline" and any(abs(x.x0 - x.c.base_offset_m - b) < 1e-6 for b in bases)]
            pieces = [[u] + low + riders]
        self.event(f"separation:{c.id}", t, f"{c.name} separates", "separation", tr.id)
        s = c.separation
        for piece in pieces:
            rest = [x for x in units if x not in piece]
            if not rest:
                self.warnings.append(f"{c.name} cannot separate because nothing would remain. It stays with the vehicle.")
                return units, y
            lead = piece[0]
            clock = math.radians(s.clock_deg)
            side = np.array([0, math.sin(clock), math.cos(clock)])
            if lead.y or lead.z:                         # for strapped parts the clock starts on their own side
                out = np.array([0, lead.y, lead.z]) / math.hypot(lead.y, lead.z)
                side = math.cos(clock) * out + math.sin(clock) * np.cross([1.0, 0, 0], out)
            ang = math.radians(s.direction_deg)
            dirn = np.array([math.cos(ang), 0, 0]) + math.sin(ang) * side
            ks = self.k(f"sep_speed:{c.id}")
            dv = (s.speed_mps or 0.0) * ks
            if s.speed_mps is None and s.impulse_ns:
                ma, mb = (self.rows(g, t + EPS)[0][K.MASS] for g in (piece, rest))
                dv = s.impulse_ns * ks * (1 / ma + 1 / mb)
            spin = np.radians(np.array(s.tip_off_dps or (0, 0, 0), float) + self.vec(f"tipoff:{c.id}"))
            ya, y = self.split(units, piece, y, t, dirn * dv, spin, tr.rotation)
            units = rest
            self.spawn(piece, ya, t, tr.id)
        return units, y

    def spawn(self, piece, y, t, parent):
        lead = piece[0]
        label = lead.label if len(piece) == 1 else f"{lead.label} with {', '.join(p.label for p in piece[1:])}"
        rot = self.sc.physics.rotation and all(p.rot_ok for p in piece)
        tr = Track(lead.id, label, "part", parent, t, rot, lead.c.id)
        self.tracks.append(tr)
        self.queue.append((tr, piece, y, t))

    def break_vehicle(self, tr, units, y, t, label):
        """Every joined part becomes its own object and motors stop. Breakup velocities keep total momentum."""
        self.event("breakup", t, label, "breakup", tr.id)
        for u in units:
            self.cut.setdefault(u.c.id, t)
        tr.end, tr.t_end = "breakup", t
        rows = [self.rows([u], t + EPS)[0] for u in units]
        cg = self.rows(units, t + EPS)[0][K.CGX:K.CGZ + 1]
        m = np.array([r[K.MASS] for r in rows])
        dv = np.array([np.array(u.c.breakup.velocity_body_mps) * self.k(f"breakup_speed:{u.c.id}") for u in units], float)
        for i, u in enumerate(units):
            if u.y or u.z:                               # copies move out on their own side
                dv[i, 1:] = np.array([u.y, u.z]) / math.hypot(u.y, u.z) * np.hypot(*dv[i, 1:])
        dv -= (m[:, None] * dv).sum(0) / m.sum()
        R = self.axes(y, tr.rotation)
        for i, u in enumerate(units):
            d = rows[i][K.CGX:K.CGZ + 1] - cg
            z = y.copy()
            z[:3] += R @ d
            z[3:6] += R @ (np.cross(y[10:13], d) + dv[i])
            z[10:13] += np.radians(self.vec(f"tipoff:{u.c.id}"))
            self.fragment(u, z, t, tr.id)

    def fragment(self, u, y, t, parent):
        """Replace a unit by its fragment groups, or let it fly on whole when none are described."""
        groups = u.c.breakup.fragments
        if not groups:
            self.spawn([u], y, t, parent)
            return
        total = self.rows([u], t + EPS)[0][K.MASS]
        used = sum(g.count * g.mass_kg for g in groups)
        if used > total * 1.001 and not self.draw:
            raise ScenarioProblem([("breakup", f"{u.c.name}: the fragments weigh {used:,.0f} kg together, more than the {total:,.0f} kg of the part when it breaks up.")])
        if total - used > 0.01 * total:
            self.warnings.append(f"{u.label}: {total - used:,.0f} kg of {total:,.0f} kg is not assigned to any fragment and is not tracked.")
        cap = MAX_FRAGMENT_TRACKS if self.record else 4
        for gi, g in enumerate(groups):
            n = min(g.count, cap)
            vel = self.rng.normal(0, 1, (n, 3)) * (g.speed_spread_mps or 0) * self.k("fragment_speed")
            lnm = self.rng.normal(0, 1, n) * g.mass_spread
            for i in range(n):
                tr = Track(f"{u.id}.f{gi + 1}.{i + 1}", f"{u.label}, {g.name.lower()} {i + 1}" if g.count > 1 else f"{u.label}, {g.name.lower()}",
                           "fragment", u.id if parent == "vehicle" else parent, t, False, f"{u.c.id}.f{gi + 1}")
                z = y.copy()
                z[3:6] += vel[i]
                z[10:13] = 0
                mass = g.mass_kg * math.exp(lnm[i]) * self.k("fragment_mass")
                area = g.area_m2 * math.exp(lnm[i] * 2 / 3)          # similar shapes
                tr.info = dict(mass_kg=mass, area_m2=area, drag_coefficient=g.drag_coefficient, represents=g.count / n, part=u.c.id)
                self.tracks.append(tr)
                self.fly_fragment(tr, u, z, t, mass, area, g.drag_coefficient)

    def fly_fragment(self, tr, u, y, t, mass, area, cd):
        P, I, *_ = self.setup([u], False, False)
        I[K.I_HEAT] = I[K.I_COOL] = 0
        D = math.sqrt(4 * area / math.pi)
        P[[K.P_S, K.P_L, K.P_LEN, K.P_DIAM, K.P_SWET]] = area, D, D, D, 0
        P[K.P_KD] = self.k("drag") * self.k("fragment_drag")
        tt = np.zeros((2, K.NT))
        tt[:, 0] = t, self.tmax
        tt[:, K.MASS] = mass
        tt[:, K.IXX:K.IZZ + 1] = 1
        machs, grid = np.array([0.0, 100.0]), np.zeros((2, 2, 2, 4))
        grid[..., 0] = cd
        a = dict(machs=machs, grid=grid)
        code, _, ts, ys, n, rej = K.fly(t, self.tmax, y, np.zeros(0), tt, self.atm, self.m.cols, machs, grid, P, I,
                                        np.full(K.NL, np.inf), np.zeros((0, 2)), self.rtol, self.record, 1.0 if self.record else 20.0)
        self.steps += n
        self.rejected += rej
        if self.record:
            tr.t.append(ts)
            tr.y.append(ys)
            tr.d.append(K.diagnose(ts, ys, tt, self.atm, self.m.cols, machs, grid, P, I))
            tr.cg.append(np.zeros((len(ts), 3)))
        tr.spans.append((t, float(ts[-1]), []))
        tr.t_end = float(ts[-1])
        if code == K.END_GROUND:
            self.land(tr, ys[-1], tr.t_end, tt, a, P, I)

    def exceed(self, tr, units, y, t, idx, limits, which):
        """A user-entered limit was passed. Returns True when the object ends here."""
        u = which[idx]
        tr.exceeded.append(dict(t_s=t, limit=LIMIT_NAMES[idx], value=float(limits[idx]), part=u.label))
        self.event(f"limit{idx}:{u.id}:{tr.id}", t, f"{u.label} passes its {LIMIT_NAMES[idx]} limit", "limit", tr.id)
        if not u.c.breakup.on_limit:
            return False
        if len(units) > 1:
            self.break_vehicle(tr, units, y, t, "Vehicle breaks up at a load limit")
            return True
        if not u.c.breakup.fragments:
            return False
        self.event(f"breakup:{u.id}", t, f"{u.label} breaks up at a load limit", "breakup", tr.id)
        tr.end, tr.t_end = "breakup", t
        self.fragment(u, y, t, tr.id)
        return True

    def land(self, tr, y, t, tt, a, P, I):
        d = K.diagnose(np.array([t]), y[None], tt, self.atm, self.m.cols, a["machs"], a["grid"], P, I)[0]
        g = dict(zip(K.DIAG, map(float, d)))
        rot = tr.rotation
        tr.end, tr.t_end = "impact", t
        tr.impact = dict(
            t_s=t, latitude_deg=g["lat_deg"], longitude_deg=g["lon_deg"], speed_mps=g["speed"], vertical_mps=-g["vd"],
            horizontal_mps=float(np.hypot(g["vn"], g["ve"])), course_deg=float(np.degrees(np.arctan2(g["ve"], g["vn"])) % 360),
            path_angle_deg=float(np.degrees(np.arcsin(np.clip(-g["vd"] / max(g["speed"], EPS), -1, 1)))),
            mass_kg=g["mass"], mach=g["mach"], energy_j=0.5 * g["mass"] * g["speed"] ** 2,
            pitch_deg=g["pitch_deg"] if rot else None, yaw_deg=g["yaw_deg"] if rot else None, roll_deg=g["roll_deg"] if rot else None,
            spin_dps=float(np.linalg.norm([g["p_dps"], g["q_dps"], g["r_dps"]])) if rot else None,
            heat_load_j_m2=g["heat_load"] if I[K.I_HEAT] else None, wall_k=g["wall_k"] if I[K.I_COOL] else None)
        self.event(f"impact:{tr.id}", t, f"{tr.label} reaches the surface", "impact", tr.id)


def _tensor(r):
    return np.array([[r[K.IXX], -r[K.IXY], -r[K.IXZ]], [-r[K.IXY], r[K.IYY], -r[K.IYZ]], [-r[K.IXZ], -r[K.IYZ], r[K.IZZ]]])
