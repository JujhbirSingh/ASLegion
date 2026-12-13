"""Comparisons of the solver with NASA's 6-DOF check cases and with closed-form results.

Reference trajectories: NASA/TM-2015-218675, atmospheric cases 1-10 and 17, condensed from the
published CSV files. Each case was run by several NASA simulation tools, so the spread between
those tools is shown next to this solver's difference from their mean.

Run from the backend folder:  python -m fallline.verify
"""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

import numpy as np

from . import kernel as K
from .atmosphere import GRID, standard_column
from .constants import (G0, GM_EARTH, J2, OMEGA_EARTH, R_AIR, SPHERE_R, SUTTON_GRAVES_K_AIR, WGS84_A, WGS84_E2)
from .geo import initial_state

DATA = Path(__file__).parent / "data" / "nesc_checkcases.json"
FT, SLUG, SLUGFT2 = 0.3048, 14.593903, 1.35581795
INF = np.full(K.NL, np.inf)
NO_ALT = np.zeros((0, 2))


def pack(columns):
    atm = np.stack([np.column_stack([c.T, np.log(c.p), np.log(c.rho), c.u, c.v]) for c in columns])
    return atm, np.radians([[c.lat, c.lon] for c in columns])


def params(**kw):
    P = np.zeros(K.NP)
    P[[K.P_GM, K.P_J2, K.P_OMEGA, K.P_A, K.P_E2]] = GM_EARTH, J2, OMEGA_EARTH, WGS84_A, WGS84_E2
    P[[K.P_KD, K.P_KN, K.P_S, K.P_L, K.P_LEN, K.P_DIAM, K.P_YAWDAMP]] = 1
    P[K.P_GROUND] = -1e4
    for k, v in kw.items():
        P[getattr(K, "P_" + k)] = v
    return P


def constant_row(mass, inertia, cg=0.0):
    row = np.zeros((2, K.NT))
    row[1, 0] = 1e6
    row[:, K.MASS] = mass
    row[:, K.CGX] = cg
    row[:, K.IXX:K.IZZ + 1] = inertia
    return row


def constant_grid(ca=0.0, cmq=0.0):
    """Drag coefficient independent of angle: CA = CD cos, CN = CD sin."""
    al = np.linspace(0, np.pi, 181)
    g = np.zeros((2, 2, 181, 4))
    g[..., 0], g[..., 1], g[..., 3] = ca * np.cos(al), ca * np.sin(al), cmq
    return np.array([0.0, 100.0]), g


def _sphere_or_brick(case):
    ft = 30000 * FT
    sphere = case in (4, 5)
    wind = None
    if case == 7:
        wind = lambda z: (np.full_like(z, 20 * FT), np.zeros_like(z))
    if case == 8:
        wind = lambda z: ((0.003 * z / FT - 20) * FT, np.zeros_like(z))
    P = params()
    if sphere:
        P[[K.P_J2, K.P_A, K.P_E2]] = 0, SPHERE_R, 0
    if case == 4:
        P[K.P_OMEGA] = 0
    I = np.zeros(K.NI, np.int64)
    I[K.I_ROT] = 1
    I[K.I_AERO] = 0 if case in (1, 2) else 1
    if case in (2, 3):
        tt = constant_row(0.155404754 * SLUG, np.array([0.00189422, 0.006211019, 0.007194665]) * SLUGFT2)
        machs, grid = constant_grid(0.0, -1.0)
        P[[K.P_S, K.P_L]] = 0.22222 * FT ** 2, 0.66667 * FT
        P[[K.P_CLP, K.P_YAWDAMP]] = -(0.33333 / 0.66667) ** 2, (0.33333 / 0.66667) ** 2
    else:
        tt = constant_row(SLUG, np.full(3, 3.6 * SLUGFT2))
        machs, grid = constant_grid(0.1)
        P[K.P_S] = 0.1963495 * FT ** 2
    v, e, w, h = [0, 0, 0], [0, 0, 0], [0, 0, 0], ft
    rel = "earth"
    if case in (2, 3):
        w = [9.995821927, 20, 30]
    elif case in (4, 5):
        w, rel = [10, 20, 30], "inertial"
    elif case in (1, 6, 7, 8):
        w = [-0.004178073, 0, 0]
    elif case == 9:
        v, e, h = [0, 1000 * FT, -1000 * FT], [90, 0, 0], 0.0
    elif case == 10:
        v, h = [1000 * FT, 0, -1000 * FT], 0.0
    y0 = initial_state(0, 0, h, v, e, w, omega=P[K.P_OMEGA], a=P[K.P_A], e2=P[K.P_E2], rate_relative_to=rel)
    atm, cols = pack([standard_column(wind=wind)])
    return [(0.0, 30.0, tt, machs, grid, P)], y0, atm, cols, I


def two_stage_tables():
    al = np.radians([0, 2, 4, 6, 8, 10, 180])
    cl, cd = [0, .24, .49, .73, 1.0, 1.6, 1.6], [.21, .23, .25, .31, .38, .48, .48]
    a = np.linspace(0, np.pi, 1801)
    CL, CD = np.interp(a, al, cl), np.interp(a, al, cd)
    cm = np.interp(a, np.radians([0, 20, 180]), [0, -0.6, -0.6])
    g = np.zeros((2, 2, 1801, 4))
    g[..., 0] = CD * np.cos(a) - CL * np.sin(a)
    g[..., 1] = CL * np.cos(a) + CD * np.sin(a)
    g[..., 2] = cm
    return np.array([0.0, 100.0]), g


def _two_stage():
    g = 9.8066                                    # value used by the published propulsion model
    machs, grid = two_stage_tables()
    segs = []
    t = 0.0
    for thrust, isp, m0, m1, x0, x1, ix, iy, ref, base in (
            (17e6, 360, 314000, 134000, 16.91879, 9.421642, (353250, 150750),
             (33501637.473461, 10886636.572139), 16.91879, 35.0),
            (5e6, 390, 99000, 19000, 4.79798, 3.947368, (111375, 21375),
             (941063.762626, 212384.868421), 4.79798, 10.0)):
        md = thrust / (isp * g)
        tb = (m0 - m1) / md
        n = 65
        f = np.linspace(0, 1, n)
        tt = np.zeros((n, K.NT))
        lin = lambda a, b: a + (b - a) * f
        tt[:, 0] = t + tb * f
        tt[:, K.MASS] = lin(m0, m1)
        tt[:, K.CGX] = -lin(x0, x1)               # forward positive, measured from the nose
        tt[:, K.IXX] = lin(*ix)
        tt[:, K.IYY] = tt[:, K.IZZ] = lin(*iy)
        tt[:, K.FX], tt[:, K.MDOT], tt[:, K.XE] = thrust, md, -base
        # The NASA tools' published rates satisfy I dw/dt = M - w x Iw - 0.5 (dI/dt) w, without jet
        # damping. That form is selected here so the remaining terms can be compared like for like.
        # Vehicle simulations use the full open-system form (KIDOT = KJET = 1).
        segs.append((t, t + tb, tt, machs, grid, params(S=7, L=3, XREF=-ref, KIDOT=0.5, KJET=0)))
        t += tb
        if ref > 10:                              # coast until 134.17 s, where the published data show ignition
            segs.append((t, 134.17, constant_row(m1, [ix[1], iy[1], iy[1]], -x1), machs, grid,
                         params(S=7, L=3, XREF=-ref)))
            t = 134.17
    segs.append((t, 200.0, constant_row(19000, [21375, 212384.868421, 212384.868421], -3.947368), machs, grid,
                 params(S=7, L=3, XREF=-4.79798)))
    y0 = initial_state(0, 0, 0, [0, 0, -0.1], [90, 55.22, 0], [0, 0, 0])
    col = standard_column()
    col.rho[GRID > 86000] = 1e-30                 # two of the three tools used no air above 86 km
    atm, cols = pack([col])
    I = np.zeros(K.NI, np.int64)
    I[[K.I_ROT, K.I_AERO, K.I_VARMASS]] = 1
    return segs, y0, atm, cols, I


def run_case(case, times, rtol=1e-9):
    """Diagnostics at the requested times. The centre of mass jump at staging moves the position."""
    segs, y, atm, cols, I = _two_stage() if case == 17 else _sphere_or_brick(case)
    rows = np.full((len(times), K.ND), np.nan)
    for k, (t0, t1, tt, machs, grid, P) in enumerate(segs):
        sel = [i for i, t in enumerate(times) if t0 <= t < t1 or (k == len(segs) - 1 and t >= t0 - 1e-9)]
        if not sel and t0 >= times[-1]:
            break
        t1 = min(t1, times[-1])
        stops = np.unique(np.concatenate([[times[i] for i in sel], tt[:, 0], [t1]]))
        _, _, ts, ys, _, _ = K.fly(t0, t1, y, stops, tt, atm, cols, machs, grid, P, I, INF, NO_ALT, rtol, True, 5.0)
        for i in sel:
            j = int(np.argmin(np.abs(ts - times[i])))
            rows[i] = K.diagnose(ts[j:j + 1], ys[j:j + 1], tt, atm, cols, machs, grid, P, I)[0]
        y = ys[-1].copy()
    return rows


TITLES = {1: "Dropped sphere, no drag", 2: "Tumbling brick, no damping", 3: "Tumbling brick with aerodynamic damping",
          4: "Dropped sphere, spherical Earth, not rotating", 5: "Dropped sphere, spherical rotating Earth",
          6: "Dropped sphere, WGS 84 rotating Earth", 7: "Dropped sphere in steady wind",
          8: "Dropped sphere in wind shear", 9: "Ballistic flight, eastward", 10: "Ballistic flight, northward",
          17: "Two-stage rocket, unguided"}
EXERCISES = {1: "J2 gravity, Earth rotation", 2: "Euler equation, quaternion", 3: "Damping moments",
             4: "Drag, inverse-square gravity", 5: "Air rotating with the Earth", 6: "Ellipsoid with drag",
             7: "Wind sign and direction", 8: "Wind varying with height", 9: "Coriolis effect, eastward",
             10: "Coriolis effect, northward", 17: "Thrust, mass depletion, staging, moments"}


def _wrap(a):
    return (a + 180) % 360 - 180


def check_case(case, rtol=1e-9):
    ref = json.loads(DATA.read_text("utf8"))[str(case)]
    times = next(iter(ref.values()))["t"]
    rows = run_case(case, times, rtol)
    ix = {n: i for i, n in enumerate(K.DIAG)}
    out = {}

    def compare(name, values, sims, unit, scale=1.0, wrap=False):
        s = np.array(sims, float)
        mean = np.nanmean(s, axis=0)
        f = _wrap if wrap else (lambda a: a)
        ours = np.nanmax(np.abs(f(np.asarray(values) - mean))) * scale
        spread = np.nanmax(np.abs(f(s - mean))) * scale
        nearest = min(np.nanmax(np.abs(f(np.asarray(values) - one))) for one in s) * scale
        out[name] = {"difference": float(ours), "reference_spread": float(spread), "nearest_tool": float(nearest), "unit": unit}

    get = lambda k: [v[k] for v in ref.values() if k in v]
    compare("Altitude", rows[:, ix["alt_m"]], get("alt_m"), "m")
    m_per_deg = np.pi / 180 * WGS84_A
    compare("North position", rows[:, 0], get("lat_deg"), "m", m_per_deg)
    compare("East position", rows[:, 1], get("lon_deg"), "m", m_per_deg)
    for c, n in (("vn", "North velocity"), ("ve", "East velocity"), ("vd", "Down velocity")):
        compare(n, rows[:, ix[c]], get(c), "m/s")
    if case in (2, 3, 17):
        for c, n in (("p_dps", "Roll rate"), ("q_dps", "Pitch rate"), ("r_dps", "Yaw rate")):
            compare(n, rows[:, ix[c]], get(c), "deg/s")
        compare("Pitch", rows[:, ix["pitch_deg"]], get("pitch_deg"), "deg")
        if case != 17:
            compare("Yaw", rows[:, ix["yaw_deg"]], get("yaw_deg"), "deg", wrap=True)
    return {"case": case, "title": TITLES[case], "exercises": EXERCISES[case], "duration_s": times[-1],
            "tools": len(ref), "quantities": out}


def closed_form():
    """Limits with a known answer, each computed through the same compiled functions."""
    res = []

    def add(name, value, expected, unit, limit, relative=True, note=""):
        err = abs(value - expected) / (abs(expected) if relative and expected else 1)
        res.append({"name": name, "value": float(value), "expected": float(expected), "unit": unit,
                    "error": float(err), "relative": relative, "limit": limit, "passed": bool(err <= limit), "note": note})

    atm, cols = pack([standard_column()])
    I0 = np.zeros(K.NI, np.int64)
    machs, grid = constant_grid(0.0)
    none = np.zeros(0)
    # Drag-free ballistic flight keeps its orbital energy (inverse-square gravity)
    P = params(J2=0)
    y0 = initial_state(28.6, -80.6, 80e3, [0, 2500, -1500], [0, 0, 0], [0, 0, 0])
    tt = constant_row(1000, [1, 1, 1])
    _, _, ts, ys, _, _ = K.fly(0.0, 400.0, y0, none, tt, atm, cols, machs, grid, P, I0, INF, NO_ALT, 1e-9, True, 5.0)
    e = lambda y: 0.5 * y[3:6] @ y[3:6] - GM_EARTH / np.linalg.norm(y[:3])
    add("Energy of a drag-free ballistic arc", e(ys[-1]), e(ys[0]), "J/kg", 1e-9)
    # Rocket equation in free space
    ve, m0, m1, tb = 3000.0, 1000.0, 400.0, 60.0
    n = 257
    tt = np.zeros((n, K.NT))
    tt[:, 0] = np.linspace(0, tb, n)
    tt[:, K.MASS] = np.linspace(m0, m1, n)
    tt[:, K.IXX:K.IZZ + 1] = 100
    tt[:, K.MDOT] = (m0 - m1) / tb
    tt[:, K.FX] = ve * (m0 - m1) / tb
    P = params(GM=0, J2=0, OMEGA=0)
    I = I0.copy()
    I[K.I_ROT] = 1
    y0 = initial_state(0, 0, 500e3, [0, 0, 0], [0, 0, 0], [0, 0, 0], omega=0.0)
    _, _, ts, ys, _, _ = K.fly(0.0, tb, y0, tt[:, 0], tt, atm, cols, machs, grid, P, I, INF, NO_ALT, 1e-9, True, 5.0)
    add("Velocity gain against the rocket equation", np.linalg.norm(ys[-1][3:6] - ys[0][3:6]), ve * np.log(m0 / m1), "m/s", 1e-8)
    # Torque-free asymmetric body: |H| in ECI and kinetic energy are constant
    inertia = np.array([10.0, 40.0, 60.0])
    y0 = initial_state(0, 0, 500e3, [0, 0, 0], [0, 0, 0], [40, 5, 25], omega=0.0)
    _, _, ts, ys, _, _ = K.fly(0.0, 300.0, y0, none, constant_row(100, inertia), atm, cols, machs, grid, P, I, INF, NO_ALT, 1e-9, True, 5.0)
    H = lambda y: K.rotation(y[6:10]) @ (inertia * y[10:13])
    add("Angular momentum of a free tumbling body", np.linalg.norm(H(ys[-1]) - H(ys[0])) / np.linalg.norm(H(ys[0])), 0, "", 1e-6, False,
        "Change of the vector in the inertial frame over 300 s, as a fraction")
    add("Quaternion length after 300 s of tumbling", np.linalg.norm(ys[-1][6:10]), 1, "", 1e-12)
    # Terminal speed
    P = params(S=1.0, GROUND=0.0)
    machs1, grid1 = constant_grid(1.0)
    I = I0.copy()
    I[K.I_AERO] = 1
    y0 = initial_state(0, 0, 3000, [0, 0, 0], [0, 0, 0], [0, 0, 0])
    tt = constant_row(50, [1, 1, 1])
    _, _, ts, ys, _, _ = K.fly(0.0, 2000.0, y0, none, tt, atm, cols, machs1, grid1, P, I, INF, NO_ALT, 1e-9, True, 5.0)
    d = K.diagnose(ts[-1:], ys[-1:], tt, atm, cols, machs1, grid1, P, I)[0]
    grav = GM_EARTH / WGS84_A ** 2 * (1 + 1.5 * J2) - OMEGA_EARTH ** 2 * WGS84_A
    add("Terminal speed of a 50 kg body at sea level", d[K.DIAG.index("vrel")], np.sqrt(2 * 50 * grav / d[K.DIAG.index("density")]), "m/s", 2e-3,
        note="Lags the closed-form value slightly because air density rises during the fall")
    add("Impact altitude found by the ground event", d[K.DIAG.index("alt_m")], 0, "m", 1e-3, False)
    # Drag, pressure-corrected thrust, friction-free heat flux
    add("Pitot pressure ratio at Mach 2", K.stagnation(1.0, 250.0, 2.0), 5.6404, "", 1e-4, note="Normal-shock tables, gamma = 1.4")
    rho, V, rn = 1e-4, 7000.0, 0.5
    add("Stagnation heating at 7 km/s", SUTTON_GRAVES_K_AIR * np.sqrt(rho * V * V / rn) * 0.5 * V * V,
        1.7415e-4 * np.sqrt(rho / rn) * V ** 3, "W/m2", 0.01,
        note="Against the commonly quoted simplified coefficient 1.7415e-4")
    # Parallel form of the equations of motion in the rotating frame, integrated independently
    res.append(_rotating_frame())
    return res


def _rotating_frame():
    """Same drag-free flight integrated by SciPy in ECEF with explicit Coriolis and centrifugal terms."""
    from scipy.integrate import solve_ivp
    from .geo import ecef, ned_axes
    w = np.array([0, 0, OMEGA_EARTH])
    r0 = ecef(28.6, -80.6, 80e3)
    v0 = ned_axes(28.6, -80.6).T @ np.array([300, 2500, -1500.0])

    def f(t, y):
        r, v = y[:3], y[3:]
        g = np.array(K.gravity(*r, GM_EARTH, J2, WGS84_A))
        return np.concatenate([v, g - 2 * np.cross(w, v) - np.cross(w, np.cross(w, r))])
    sol = solve_ivp(f, (0, 400), np.concatenate([r0, v0]), rtol=1e-11, atol=1e-6, method="DOP853").y[:3, -1]
    atm, cols = pack([standard_column()])
    machs, grid = constant_grid(0.0)
    y0 = initial_state(28.6, -80.6, 80e3, [300, 2500, -1500], [0, 0, 0], [0, 0, 0])
    _, _, _, ys, _, _ = K.fly(0.0, 400.0, y0, np.zeros(0), constant_row(1, [1, 1, 1]), atm, cols, machs, grid, params(),
                              np.zeros(K.NI, np.int64), INF, NO_ALT, 1e-9, False, 5.0)
    from .geo import rot_z
    ours = rot_z(-OMEGA_EARTH * 400) @ ys[-1][:3]
    d = float(np.linalg.norm(ours - sol))
    return {"name": "Inertial solution against a rotating-frame solution", "value": d, "expected": 0.0, "unit": "m",
            "error": d, "relative": False, "limit": 0.01, "passed": d <= 0.01,
            "note": "SciPy DOP853 in ECEF with a = g - 2 w x v - w x (w x r)"}


@lru_cache(maxsize=1)
def report():
    return {"cases": [check_case(c) for c in TITLES], "closed_form": closed_form()}


if __name__ == "__main__":
    r = report()
    for c in r["cases"]:
        print(f"\nCase {c['case']}: {c['title']} ({c['tools']} NASA tools, {c['duration_s']} s)")
        for k, q in c["quantities"].items():
            print(f"  {k:16s} difference {q['difference']:.3g} {q['unit']}, spread between tools {q['reference_spread']:.3g}, closest tool {q['nearest_tool']:.3g}")
    print()
    for q in r["closed_form"]:
        print(f"{'pass' if q['passed'] else 'FAIL'}  {q['name']}: {q['value']:.8g} vs {q['expected']:.8g} {q['unit']}, error {q['error']:.2g} (limit {q['limit']:g})")
