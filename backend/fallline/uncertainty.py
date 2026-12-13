"""Repeated runs over uncertain inputs, and fitting of inputs to observations.

Every run flies the complete scenario again through engine.Model.run: ascent, separations, breakup
and every detached part or fragment. One draw of an input is used by everything that shares it in
that run (the same wind and air density for all objects, the same thrust for the whole ascent), so
those correlations are kept. Inputs of different names are drawn independently.
"""
from __future__ import annotations

import math
import os
from concurrent.futures import ThreadPoolExecutor, as_completed

import numpy as np
from scipy.optimize import least_squares
from scipy.stats import norm

from . import kernel as K
from . import propulsion
from .atmosphere import GRID
from .constants import G0, WGS84_A
from .engine import Model
from .schema import Scenario, ScenarioProblem

WORKERS = max(1, (os.cpu_count() or 4) - 2)
WIND_CORRELATION_M = 3000.0        # vertical distance over which wind errors stay alike (assumption)
ENSEMBLE_RTOL = 1e-6

# key: (label, unit, default spread, multiplier?, what to measure)
GLOBAL = {
    "wind": ("Wind error", "m/s", 3.0, False, "a balloon sounding close to the launch time and the landing area"),
    "density": ("Air density", "%", 3.0, True, "a temperature and pressure sounding"),
    "drag": ("Drag model, all parts", "%", 15.0, True, "drag coefficients from tests or tracked falls"),
    "normal": ("Lift and moment model, all parts", "%", 20.0, True, "normal-force and moment coefficients from tests"),
}
PAD = {
    "azimuth": ("Launch direction", "deg", 0.5, False, "the launch azimuth"),
    "elevation": ("Launch elevation", "deg", 0.3, False, "the launch elevation"),
}
STATE = {
    "speed": ("Initial speed", "m/s", 10.0, False, "the speed at the starting point"),
    "flight_path": ("Initial flight-path angle", "deg", 0.5, False, "the climb angle at the starting point"),
    "course": ("Initial course", "deg", 0.5, False, "the course at the starting point"),
    "altitude": ("Initial altitude", "m", 100.0, False, "the altitude at the starting point"),
}
PART = {
    "dry_mass": ("dry mass", "%", 3.0, True, "the dry mass"),
    "propellant_mass": ("propellant mass", "%", 1.0, True, "the loaded propellant mass"),
    "thrust": ("thrust", "%", 2.0, True, "thrust or acceleration during the burn"),
    "misalign": ("thrust misalignment", "deg", 0.1, False, "the thrust line"),
    "cg": ("centre of mass", "m", None, False, "the centre of mass"),
    "drag": ("drag", "%", 10.0, True, "the drag coefficient of this part"),
    "sep_time": ("separation time", "s", 0.5, False, "the separation time"),
    "sep_speed": ("separation speed", "%", 25.0, True, "the speed just after separation"),
    "tipoff": ("rotation rate at separation", "deg/s", 1.0, False, "the rotation rate just after separation"),
    "strength": ("load limit", "%", 10.0, True, "the load at which the part fails"),
    "breakup_time": ("breakup time", "s", 1.0, False, "the time of breakup"),
    "breakup_speed": ("breakup speed", "%", 30.0, True, "the speed of the part just after breakup"),
}
ADD_KEYS = {"tipoff": 3, "misalign": 2}       # inputs drawn as a vector
FRAGMENT = {
    "breakup_time": ("Vehicle breakup time", "s", 1.0, False, "the time of breakup"),
    "fragment_mass": ("Fragment mass", "%", 30.0, True, "the mass of recovered fragments"),
    "fragment_drag": ("Fragment drag", "%", 30.0, True, "the shape and drag of fragments"),
    "fragment_speed": ("Fragment release speed", "%", 30.0, True, "the speed spread just after breakup"),
}


def available_inputs(sc: Scenario, columns=None) -> list[dict]:
    """Inputs that this scenario depends on, with the spread in use. User entries replace defaults."""
    out = []

    def add(key, spec, label=None, spread=None, nominal=None):
        out.append(dict(key=key, label=label or spec[0], unit=spec[1], spread=spec[2] if spread is None else spread,
                        multiplier=spec[3], measure=spec[4], distribution="normal", basis="assumed", enabled=True, nominal=nominal))
    if sc.physics.wind:
        add("wind", GLOBAL["wind"])
    if sc.physics.aerodynamics:
        for k in ("density", "drag", "normal"):
            add(k, GLOBAL[k])
    for k, v in (PAD if sc.launch.mode == "pad" else STATE).items():
        add(k, v)
    broken = sc.vehicle_breakup.kind != "never"
    for c in sc.vehicle.components:
        def part(k, spread=None, nominal=None):
            spec = PART[k]
            add(f"{k}:{c.id}", (spec[0], spec[1], spec[2], spec[3], f"{spec[4]} ({c.name})"), f"{c.name}, {spec[0]}", spread, nominal)
        part("dry_mass", nominal=c.dry_mass_kg)
        if c.motor:
            part("propellant_mass", nominal=c.motor.propellant_mass_kg)
            part("thrust")
            part("misalign")
        if c.length_m:
            part("cg", spread=round(0.01 * c.length_m, 3), nominal=c.cg_m)
        if sc.physics.aerodynamics:
            part("drag")
        if c.separation.trigger.kind in ("time", "after"):
            part("sep_time")
        if c.separation.trigger.kind != "never":
            if c.separation.speed_mps or c.separation.impulse_ns:
                part("sep_speed")
            part("tipoff")
        if broken and any(c.breakup.velocity_body_mps):
            part("breakup_speed")
        if c.breakup.on_limit:
            part("strength")
        if c.breakup.trigger.kind in ("time", "after"):
            part("breakup_time")
    if sc.vehicle_breakup.kind in ("time", "after"):
        add("breakup_time", FRAGMENT["breakup_time"])
    if any(c.breakup.fragments for c in sc.vehicle.components):
        for k in ("fragment_mass", "fragment_drag", "fragment_speed"):
            add(k, FRAGMENT[k])
    spread = columns[0].info.get("spread") if columns else None
    if spread and sc.physics.wind:                  # the forecast's own ensemble says how uncertain its wind is
        low = [w for h, w in zip(spread["altitude_m"], spread["wind_mps"]) if h < 16_000]
        out[0].update(spread=round(float(np.mean(low)), 2), basis="forecast", label="Wind error, from the GEFS ensemble")
    own = {u.key: u for u in sc.uncertainty.inputs}
    for x in out:
        if u := own.get(x["key"]):
            x.update(enabled=u.enabled, distribution=u.distribution, spread=u.spread, basis=u.basis)
    return out


def _unit_draw(rng, dist, n=None):
    """Zero mean. A uniform spread is the half-width; a normal spread is one standard deviation."""
    return rng.uniform(-1, 1, n) if dist == "uniform" else np.clip(rng.standard_normal(n), -4, 4)


def sample(inputs, rng):
    """One draw for Model.run, and the standardised values used to rank influence."""
    draw, z = {"seed": int(rng.integers(2 ** 31))}, {}
    for x in inputs:
        if not x["enabled"] or x["spread"] <= 0:
            continue
        key, name = x["key"], x["key"].split(":")[0]
        if name == "wind":
            h = np.arange(GRID[0], 100_001, 500.0)
            rho = math.exp(-500.0 / WIND_CORRELATION_M)
            e = np.empty((2, len(h)))
            e[:, 0] = rng.standard_normal(2)
            for i in range(1, len(h)):
                e[:, i] = rho * e[:, i - 1] + math.sqrt(1 - rho * rho) * rng.standard_normal(2)
            draw["wind"] = np.array([np.interp(GRID, h, row) for row in e]) * x["spread"]
            w = np.exp(-GRID / 8000)
            mean = (draw["wind"] * w).sum(1) / w.sum()
            z["wind#e"], z["wind#n"] = mean
            continue
        if name in ("tipoff", "misalign"):
            v = _unit_draw(rng, x["distribution"], 3 if name == "tipoff" else 2)
            draw[key] = v * x["spread"]
            for i, a in enumerate(v):
                z[f"{key}#{i}"] = a
            continue
        v = float(_unit_draw(rng, x["distribution"]))
        z[key] = v
        draw[key] = max(1 + v * x["spread"] / 100, 0.02) if x["multiplier"] else v * x["spread"]
    return draw, z


def perturbed_air(model: Model, draw):
    """Forecast plus the wind error and density factor of one run. Wind errors triple above the forecast."""
    if "wind" not in draw and "density" not in draw:
        return None
    atm = model.atm.copy()
    if "wind" in draw and model.sc.physics.wind:
        top = min((c.info.get("profile_top_m") or 0) for c in model.columns)
        grow = np.interp(GRID, [top, top + 15000], [1, 3]) * np.interp(GRID, [100e3, 120e3], [1, 0])
        atm[:, :, 3] += draw["wind"][0] * grow
        atm[:, :, 4] += draw["wind"][1] * grow
    if "density" in draw:
        atm[:, :, 2] += math.log(draw["density"])
    return atm


FIRST_RUNS = 50          # flown first, and kept with their paths
MIN_RUNS = 150           # no result counts as settled before this many
STABLE = 0.05            # largest relative change of any area between two checks that counts as settled


def ensemble(model: Model, progress=lambda done, total: None, cancelled=lambda: False, partial=lambda result: None) -> dict:
    """Flies the scenario again and again. Results are summarised after 50 runs, then at every growth by half."""
    sc = model.sc
    inputs = available_inputs(sc, model.columns)
    n = sc.uncertainty.runs
    seeds = np.random.SeedSequence(sc.uncertainty.seed).spawn(n)

    def one(i):
        draw, z = sample(inputs, np.random.default_rng(seeds[i]))
        keep = i < FIRST_RUNS
        try:
            r = model.run(draw, record=keep, rtol=ENSEMBLE_RTOL, atm=perturbed_air(model, draw))
        except ScenarioProblem as e:
            return i, z, None, str(e), None
        hits = [dict(id=t.id, group=t.group, label=t.label, kind=t.kind, t=t.impact["t_s"], lat=t.impact["latitude_deg"],
                     lon=t.impact["longitude_deg"], v=t.impact["speed_mps"], m=t.impact["mass_kg"], w=t.info.get("represents", 1),
                     pitch=t.impact["pitch_deg"], yaw=t.impact["yaw_deg"], spin=t.impact["spin_dps"])
                for t in r.tracks if t.impact]
        flags = dict(exceeded=any(t.exceeded for t in r.tracks), breakup="breakup" in r.log or any(k.startswith("breakup:") for k in r.log),
                     aloft=[t.id for t in r.tracks if not t.impact and t.end != "breakup"])
        return i, z, hits, flags, _paths(r, i) if keep else None

    res, history, out, done = [None] * n, [], None, 0
    with ThreadPoolExecutor(WORKERS) as ex:
        while done < n:
            size = min(n, FIRST_RUNS if done == 0 else max(done + 25, int(done * 1.5)))
            futures = [ex.submit(one, i) for i in range(done, size)]
            for f in as_completed(futures):
                if cancelled():
                    for g in futures:
                        g.cancel()
                    raise RuntimeError("cancelled")
                i, *rest = f.result()
                res[i] = rest
                done += 1
                progress(done, n)
            out = summarise(model, inputs, res[:done], history)
            if done < n:
                partial(out)
                if sc.uncertainty.until_stable and out["stable"]:
                    break
    return out


def _paths(run, i):
    """A thinned path of every object, for drawing one alternative flight."""
    out = []
    for tr in run.tracks:
        if not tr.d:
            continue
        d, t = np.vstack(tr.d), np.concatenate(tr.t)
        k = np.unique(np.linspace(0, len(t) - 1, min(len(t), 12 if tr.kind == "fragment" else 48)).astype(int))
        out.append(dict(run=i, id=tr.id, group=tr.group, points=[[round(float(d[j, 0]), 5), round(float(d[j, 1]), 5), round(float(d[j, 2])), round(float(t[j]), 1)] for j in k]))
    return out


def summarise(model, inputs, res, history=None):
    sc = model.sc
    failed = [r[2] for r in res if r[1] is None]
    good = [r for r in res if r[1] is not None]
    number = [i for i, r in enumerate(res) if r[1] is not None]
    groups: dict[str, dict] = {}
    for run, (z, hits, *_) in enumerate(good):
        for h in hits:
            g = groups.setdefault(h["group"], dict(id=h["group"], kind=h["kind"], tracks={}))
            g["tracks"].setdefault(h["id"], []).append((run, h))
    names = {c.id: c.name for c in sc.vehicle.components}
    used = [x for x in inputs if x["enabled"] and x["spread"] > 0]
    out = []
    for gid, g in groups.items():
        pts = [(run, h, tid) for tid, hs in g["tracks"].items() for run, h in hs]
        lat, lon = np.array([p[1]["lat"] for p in pts]), np.unwrap(np.radians([p[1]["lon"] for p in pts]))
        lat0, lon0 = float(np.median(lat)), float(np.degrees(np.median(lon)))
        kx, ky = math.cos(math.radians(lat0)) * WGS84_A * math.pi / 180, WGS84_A * math.pi / 180
        x, y = (np.degrees(lon) - lon0) * kx, (lat - lat0) * ky
        tid = np.array([p[2] for p in pts])
        cid = gid.split(".f")[0]
        label = sc.vehicle.name if gid == "vehicle" else names.get(cid, gid)
        if ".f" in gid:
            c = next(c for c in sc.vehicle.components if c.id == cid)
            label = f"{label}: {c.breakup.fragments[int(gid.split('.f')[1]) - 1].name}"
        speed, t = np.array([p[1]["v"] for p in pts]), np.array([p[1]["t"] for p in pts])
        out.append(dict(
            id=gid, label=label, kind=g["kind"], runs=len({p[0] for p in pts}), points=[[round(float(a), 5), round(float(math.degrees(b)), 5)] for a, b in zip(lat, lon)],
            tracks=sorted(g["tracks"]), track_of=[sorted(g["tracks"]).index(k) for k in tid],
            contours=contours(x, y, tid, lat0, lon0, kx, ky), grid=cells(x, y, pts, used, good, number, lat0, lon0, kx, ky),
            median=[lat0, lon0], spread_km=dict(major=_axes(x, y, tid)[0], minor=_axes(x, y, tid)[1], bearing_deg=_axes(x, y, tid)[2]),
            speed_mps=_pct(speed), time_s=_pct(t), influence=_influence(used, good, pts, x, y, tid)))
    order = {c.id: i for i, c in enumerate(sc.vehicle.components)}
    out.sort(key=lambda g: (g["id"] == "vehicle", order.get(g["id"].split(".f")[0], 99), g["id"]))
    total = {}
    for g in out:
        for x in g["influence"]["inputs"]:
            total[x["key"]] = total.get(x["key"], 0) + x["share"] / len(out)
    lookup = {x["key"]: x for x in used}
    ranked = [dict(key=k, label=lookup[k]["label"], share=v, basis=lookup[k]["basis"], measure=lookup[k]["measure"],
                   spread=lookup[k]["spread"], unit=lookup[k]["unit"]) for k, v in sorted(total.items(), key=lambda a: -a[1])]
    weight = sum(x["share"] for x in ranked if x["basis"] == "assumed")
    measured = bool(ranked) and weight < 0.1 * sum(x["share"] for x in ranked)
    flags = [r[2] for r in good]
    stable = _settled(history, len(good), out) if history is not None else None
    even = bool(used) and all(x["distribution"] == "uniform" for x in used)
    return dict(
        stable=bool(stable), history=list(history or []), even_bounds=even, paths=[p for r in good if r[3] for p in r[3]],
        runs=len(res), completed=len(good), failed=len(failed), failure_reasons=sorted(set(failed))[:3], seed=sc.uncertainty.seed,
        inputs=inputs, groups=out, ranking=ranked, measured=measured,
        statement=("Share of runs. The inputs that matter most were entered as measured, so the share can be read as a probability only as far as those ranges are right."
                   if measured and not even else
                   "Sensitivity envelope. The inputs are only known by their furthest values, so the grid shows where objects can land and not how likely each place is."
                   if even else
                   "Scenario range, not a probability. The spreads that matter most are assumptions, so the share of runs in a cell says nothing about real odds."),
        exceeded_share=float(np.mean([f["exceeded"] for f in flags])) if flags else 0.0,
        breakup_share=float(np.mean([f["breakup"] for f in flags])) if flags else 0.0,
        aloft_share=float(np.mean([bool(f["aloft"]) for f in flags])) if flags else 0.0,
        wind_correlation_m=WIND_CORRELATION_M, rtol=ENSEMBLE_RTOL)


def _settled(history, runs, groups):
    """Adds the present sizes to the history and compares them with the last check."""
    now = {g["id"]: (g["spread_km"]["major"], g["median"]) for g in groups if g["kind"] != "fragment"} or {g["id"]: (g["spread_km"]["major"], g["median"]) for g in groups}
    change = None
    if history:
        before = history[-1]["sizes"]
        change = 0.0
        for k, (size, mid) in now.items():
            if k not in before or size <= 0:
                change = 1.0
                break
            old, was = before[k]
            move = math.hypot((mid[0] - was[0]) * 111.2, (mid[1] - was[1]) * 111.2 * math.cos(math.radians(mid[0])))
            change = max(change, abs(size / max(old, 1e-9) - 1), move / size)
    history.append(dict(runs=runs, sizes=now, change=change))
    return change is not None and change < STABLE and runs >= MIN_RUNS


def cells(x, y, pts, used, good, number, lat0, lon0, kx, ky):
    """Square cells that hold at least one simulated landing, with what the runs in each have in common.

    The cell side follows the spread and the number of runs, so a typical cell inside the area holds several landings.
    """
    n = len(x)
    if not n:
        return None
    a, b, _ = _axes(x, y, np.zeros(n))
    raw = max(1000 * 3.2 * math.sqrt(max(a, 0.01) * max(b, 0.1 * a, 0.01) / n), 1.0)
    step = 10 ** math.floor(math.log10(raw))
    size = next(s * step for s in (1, 2, 2.5, 5, 10) if s * step >= raw)
    ix, iy = np.floor(x / size).astype(int), np.floor(y / size).astype(int)
    weight = np.array([p[1]["w"] for p in pts], float)
    feats = sorted({k for r in good for k in r[0]})
    labels = {u["key"]: u["label"] for u in used}
    # With many inputs some line up with a cell by chance, so each must clear a bar that grows with their number.
    bar = float(norm.ppf(1 - 0.005 / max(len(feats), 1)))
    Z = np.array([[r[0].get(k, 0.0) for k in feats] for r in good]) if feats else np.zeros((len(good), 0))
    sd, mean = (Z.std(0) + 1e-12, Z.mean(0)) if len(good) else (1, 0)
    by: dict[tuple, list] = {}
    for k in range(n):
        by.setdefault((int(ix[k]), int(iy[k])), []).append(k)
    out = []
    med = lambda key, ks: (lambda v: float(np.median(v)) if v else None)([pts[k][1][key] for k in ks if pts[k][1][key] is not None])
    for (i, j), ks in by.items():
        runs = sorted({pts[k][0] for k in ks})
        why = []
        if len(runs) >= 3 and feats:
            score = (Z[runs].mean(0) - mean) / sd * math.sqrt(len(runs))
            for f in np.argsort(-np.abs(score))[:8]:
                key = feats[f].split("#")[0]
                if abs(score[f]) > bar and key in labels and labels[key] not in [w["label"] for w in why]:
                    why.append(dict(label=labels[key], direction=int(np.sign(score[f])) if "#" not in feats[f] else 0))
        corner = lambda p, q: [round(float(lat0 + q * size / ky), 6), round(float(lon0 + p * size / kx), 6)]
        out.append(dict(ring=[corner(i, j), corner(i + 1, j), corner(i + 1, j + 1), corner(i, j + 1)], n=len(ks), share=float(weight[ks].sum() / weight.sum()),
                        runs=[number[r] for r in runs[:12]], tracks=sorted({pts[k][2] for k in ks})[:6], t_s=med("t", ks), speed_mps=med("v", ks), mass_kg=med("m", ks),
                        pitch_deg=med("pitch", ks), spin_dps=med("spin", ks), why=why[:3]))
    out.sort(key=lambda c: -c["share"])
    return dict(size_m=size, cells=out, most=out[0]["share"])


def _pct(a):
    return dict(zip(("p5", "p50", "p95"), (float(v) for v in np.percentile(a, [5, 50, 95]))))


def _axes(x, y, tid):
    """Two standard deviations along and across the long axis, pooled within each track."""
    c = np.zeros((2, 2))
    ids = np.unique(tid)
    for k in ids:
        s = tid == k
        if s.sum() > 2:
            c += np.cov(x[s], y[s]) * s.mean()
    w, v = np.linalg.eigh(c)
    w = np.sqrt(np.maximum(w, 0)) * 2 / 1000
    return float(w[1]), float(w[0]), float(np.degrees(np.arctan2(v[0, 1], v[1, 1])) % 180)


def contours(x, y, tid, lat0, lon0, kx, ky):
    """Smallest areas holding 50 and 90 percent of the points, from a kernel density with one
    bandwidth per track, so separate clusters stay separate."""
    import contourpy
    from scipy.stats import gaussian_kde
    n = len(x)
    if n < 15:
        return []
    kernels = []
    for k in np.unique(tid):
        s = tid == k
        if s.sum() < 10:
            continue
        p = np.vstack([x[s], y[s]])
        scale = max(p.std(axis=1).max(), 1.0)
        jitter = np.random.default_rng(0).normal(0, 0.02 * scale, p.shape)       # keeps thin clouds invertible
        kernels.append((s.mean(), gaussian_kde(p + jitter)))
    if not kernels:
        return []
    pad = 0.35 * max(np.ptp(x), np.ptp(y), 200.0)
    gx, gy = np.linspace(x.min() - pad, x.max() + pad, 150), np.linspace(y.min() - pad, y.max() + pad, 150)
    X, Y = np.meshgrid(gx, gy)
    f = lambda a, b: sum(w * k(np.vstack([a, b])) for w, k in kernels)
    Z = f(X.ravel(), Y.ravel()).reshape(X.shape)
    at = np.sort(f(x, y))[::-1]
    gen = contourpy.contour_generator(gx, gy, Z)
    out = []
    for share in (0.5, 0.9):
        level = at[min(int(math.ceil(share * n)) - 1, n - 1)]
        rings = []
        for line in gen.lines(level):
            if len(line) < 8:
                continue
            step = max(1, len(line) // 120)
            ring = line[::step]
            rings.append([[round(float(lat0 + b / ky), 5), round(float(lon0 + a / kx), 5)] for a, b in ring])
        out.append(dict(share=share, rings=rings))
    return out


def _influence(used, good, pts, x, y, tid):
    """Least-squares linear response of the landing point to each input.

    share: part of the explained landing variance; shift: movement in km for one spread of the input.
    """
    first = np.unique(tid)[0]
    sel = [i for i, p in enumerate(pts) if p[2] == first]
    feats = sorted({k for i in sel for k in good[pts[i][0]][0]})
    n = len(sel)
    if n < 20 or not feats:
        return dict(r2=0.0, inputs=[])
    A = np.array([[good[pts[i][0]][0][k] for k in feats] for i in sel])
    B = np.column_stack([x[sel], y[sel]]) / 1000
    B = B - B.mean(0)
    A = A - A.mean(0)
    sd = A.std(0)
    ok = sd > 1e-12
    A, feats, sd = A[:, ok] / sd[ok], [k for k, o in zip(feats, ok) if o], sd[ok]
    corr = (A.T @ B) ** 2
    keep = np.argsort(-corr.sum(1))[:max(5, min(len(feats), n // 4))]
    coef, *_ = np.linalg.lstsq(A[:, keep], B, rcond=None)
    resid = B - A[:, keep] @ coef
    tot = (B ** 2).sum()
    r2 = float(1 - (resid ** 2).sum() / tot) if tot > 0 else 0.0
    by = {}
    for j, c in zip(keep, coef):
        key = feats[j].split("#")[0]
        e = by.setdefault(key, dict(v=0.0, parts=[]))
        e["v"] += float((c ** 2).sum())
        e["parts"].append((feats[j], c))
    s = sum(e["v"] for e in by.values()) or 1.0
    lookup = {u["key"]: u for u in used}
    rows = []
    for key, e in sorted(by.items(), key=lambda a: -a[1]["v"])[:12]:
        u = lookup[key]
        single = len(e["parts"]) == 1
        rows.append(dict(key=key, label=u["label"], spread=u["spread"], unit=u["unit"], basis=u["basis"], share=e["v"] / s,
                         shift_km=float(math.sqrt(e["v"])),
                         east_km=float(e["parts"][0][1][0]) if single else None, north_km=float(e["parts"][0][1][1]) if single else None))
    return dict(r2=r2, inputs=rows)


# ---- observed burns -------------------------------------------------------------------------------

def solve_observed(sc: Scenario, columns):
    """Mean thrust for burns known only from measurements before and after them.

    The thrust is the one unknown. It is adjusted until the simulated ground speed at burnout equals the
    measured speed, with the mass flow fixed by the measured masses and duration.
    """
    burns, report = {}, []
    todo = [c for c in sc.vehicle.components if c.motor and c.motor.method == "observed"]
    for c in todo:
        o = c.motor.observed
        i = sc.vehicle.components.index(c)
        need = [(k, n) for k, n in (("duration_s", "burn duration"), ("mass_before_kg", "mass before the burn"),
                                    ("mass_after_kg", "mass after the burn"), ("speed_after_mps", "speed after the burn")) if getattr(o, k) is None]
        if need:
            raise ScenarioProblem([(f"vehicle.components.{i}.motor.observed.{k}", f"{c.name}: enter the {n}.") for k, n in need])
        if o.mass_before_kg <= o.mass_after_kg:
            raise ScenarioProblem([(f"vehicle.components.{i}.motor.observed.mass_after_kg", f"{c.name}: the mass after the burn must be below the mass before it.")])
        # A start value only; the result does not depend on it
        burns[c.id] = propulsion.mean_burn(c.motor, 2.0 * G0 * o.mass_before_kg)
    for c in sorted(todo, key=lambda c: c.motor.ignition.time_s or 1e9):
        o, i = c.motor.observed, sc.vehicle.components.index(c)
        model = Model(sc, columns, burns)
        seen = {}

        def speed(thrust):
            b = propulsion.mean_burn(c.motor, thrust)
            for u in model.units:
                if u.c.id == c.id:
                    u.burn = b
            r = model.run(rtol=1e-6, until=3600)
            t = r.log.get(f"burnout:{c.id}")
            if t is None:
                raise ScenarioProblem([(f"vehicle.components.{i}.motor", f"{c.name}: its burn never happens in this timeline.")])
            row, _ = value_at(r, c.id, t - 1e-6)
            seen["mass"] = row[K.DIAG.index("mass")]
            return row[K.DIAG.index("speed")]

        lo, hi = 0.0, None
        T = 2.0 * G0 * o.mass_before_kg
        try:
            for _ in range(40):
                try:
                    f = speed(T) - o.speed_after_mps
                except ScenarioProblem as e:
                    if "never leaves the pad" not in str(e):
                        raise
                    f = -1.0
                if f < 0:
                    lo = T
                    T = T * 1.6 if hi is None else 0.5 * (lo + hi)
                else:
                    hi = T
                    T = 0.5 * (lo + hi)
                if hi and (hi - lo) / hi < 1e-5:
                    break
                if T > 1e10:
                    raise ScenarioProblem([(f"vehicle.components.{i}.motor.observed.speed_after_mps", f"{c.name}: no thrust reproduces this speed.")])
            dt = 0.01 * T
            slope = (speed(T + dt) - speed(T)) / dt
        finally:
            pass
        burns[c.id] = propulsion.mean_burn(c.motor, T)
        sv = o.speed_sigma_mps
        sigma = sv / slope if sv and slope > 0 else None
        isp = burns[c.id].isp_vac
        report.append(dict(part=c.id, name=c.name, thrust_n=float(T), thrust_sigma_n=sigma, specific_impulse_s=float(isp),
                           simulated_mass_after_kg=float(seen["mass"]), measured_mass_after_kg=o.mass_after_kg,
                           note=("The propellant is unknown. Mean thrust was adjusted until the simulated speed at burnout matched the measured one. "
                                 "It absorbs errors in drag, gravity loss and mass, and says nothing about how thrust varied during the burn."
                                 + ("" if sigma else " No measurement error was entered for the speed, so the error of this thrust is unknown."))))
    return burns, report


# ---- observations ---------------------------------------------------------------------------------

DEFAULT_SIGMA = {"altitude": 50.0, "speed": 5.0, "vertical_speed": 5.0, "north_speed": 5.0, "east_speed": 5.0, "acceleration": 0.5,
                 "latitude": 0.001, "longitude": 0.001, "mass": 100.0, "pitch": 1.0, "yaw": 1.0, "angular_rate": 0.5,
                 "dynamic_pressure": 500.0, "mach": 0.05}
UNITS = {"altitude": "m", "speed": "m/s", "vertical_speed": "m/s", "north_speed": "m/s", "east_speed": "m/s", "acceleration": "m/s²",
         "latitude": "deg", "longitude": "deg", "mass": "kg", "pitch": "deg", "yaw": "deg", "angular_rate": "deg/s",
         "dynamic_pressure": "Pa", "mach": ""}


def value_at(run, part, t):
    """Diagnostics of the object carrying `part` at time t, interpolated between solver steps: cubic for altitude, linear otherwise."""
    for tr in run.tracks:
        if part == "vehicle":
            if tr.id != "vehicle":
                continue
            hit = True
        else:
            hit = any(a - 1e-6 <= t <= b + 1e-6 and any(u.split(".")[0] == part for u in ids) for a, b, ids in tr.spans)
        if hit and tr.t:
            ts = np.concatenate(tr.t)
            if ts[0] - 1e-6 <= t <= ts[-1] + 1e-6:
                d = np.vstack(tr.d)
                j = int(np.clip(np.searchsorted(ts, t), 1, len(ts) - 1))
                h = ts[j] - ts[j - 1]
                f = float(np.clip((t - ts[j - 1]) / max(h, 1e-12), 0, 1))
                row = d[j - 1] + f * (d[j] - d[j - 1])
                z, w = K.DIAG.index("alt_m"), K.DIAG.index("vd")
                z0, z1, c0, c1 = d[j - 1, z], d[j, z], -h * d[j - 1, w], -h * d[j, w]
                row[z] = z0 + f * (c0 + f * (3 * (z1 - z0) - 2 * c0 - c1 + f * (2 * (z0 - z1) + c0 + c1)))
                return row, tr
    return None, None


def observed_value(row, q):
    g = lambda k: row[K.DIAG.index(k)]
    if q == "vertical_speed":
        return -g("vd")
    if q == "acceleration":                  # what an accelerometer on board reads
        return math.hypot(g("ax_g"), g("lat_g")) * G0
    if q == "angular_rate":
        return math.sqrt(g("p_dps") ** 2 + g("q_dps") ** 2 + g("r_dps") ** 2)
    return g({"altitude": "alt_m", "speed": "speed", "north_speed": "vn", "east_speed": "ve", "latitude": "lat_deg", "longitude": "lon_deg",
              "mass": "mass", "pitch": "pitch_deg", "yaw": "yaw_deg", "dynamic_pressure": "q_pa", "mach": "mach"}[q])


def compare(run, sc):
    """Simulated value and normalised residual at each observation."""
    out = []
    for i, o in enumerate(sc.observations):
        row, tr = value_at(run, o.track, o.t_s)
        s = o.sigma or DEFAULT_SIGMA[o.quantity]
        sim = None if row is None else float(observed_value(row, o.quantity))
        if sim is not None and not math.isfinite(sim):
            sim = None
        out.append(dict(index=i, t_s=o.t_s, track=o.track, flown_by=tr.id if tr else None, quantity=o.quantity, unit=UNITS[o.quantity],
                        observed=o.value, sigma=s, sigma_assumed=o.sigma is None, simulated=sim, use=o.use,
                        residual=None if sim is None else o.value - sim, normalised=None if sim is None else (o.value - sim) / s))
    return out


def fit(model: Model) -> dict:
    """Weighted least squares with the uncertainty spreads as prior knowledge.

    Minimises sum(((observed - simulated)/sigma)^2) + sum((parameter/spread)^2) over the selected inputs.
    Standard errors come from the Jacobian at the solution and assume the model is right.
    """
    sc = model.sc
    inputs = {x["key"]: x for x in available_inputs(sc, model.columns)}
    keys = [k for k in sc.fit if k in inputs and k.split(":")[0] not in ("wind", "tipoff", "misalign")]
    used = [o for o in sc.observations if o.use == "fit"]
    if not keys:
        raise ScenarioProblem([("fit", "Choose at least one input to estimate.")])
    if not used:
        raise ScenarioProblem([("observations", "Add at least one observation marked for fitting.")])
    spread = np.array([max(inputs[k]["spread"], 1e-9) for k in keys])
    horizon = max(o.t_s for o in sc.observations) + 1.0

    def draw(z):
        d = {}
        for k, a, s in zip(keys, z, spread):
            d[k] = max(1 + a * s / 100, 0.02) if inputs[k]["multiplier"] else a * s
        return d

    count = 0

    def resid(z):
        nonlocal count
        count += 1
        try:
            r = model.run(draw(z), rtol=1e-8, until=horizon, atm=perturbed_air(model, draw(z)))
            c = [x for x in compare(r, sc) if x["use"] == "fit"]
            e = [x["normalised"] if x["normalised"] is not None else 0.0 for x in c]
        except ScenarioProblem:
            e = [50.0] * len(used)
        return np.concatenate([e, z])

    sol = least_squares(resid, np.zeros(len(keys)), method="trf", x_scale=1.0, diff_step=1e-3, max_nfev=40, bounds=(-25, 25))
    J = sol.jac
    cov = np.linalg.pinv(J.T @ J)
    sd = np.sqrt(np.diag(cov))
    final = model.run(draw(sol.x), rtol=1e-8, until=horizon, atm=perturbed_air(model, draw(sol.x)))
    after, before = compare(final, sc), compare(model.run(rtol=1e-8, until=horizon), sc)
    rms = lambda c, use: (lambda v: float(np.sqrt(np.mean(np.square(v)))) if v else None)([x["normalised"] for x in c if x["use"] == use and x["normalised"] is not None])
    rows = []
    nobs = len(used)
    for j, k in enumerate(keys):
        x = inputs[k]
        strength = np.abs(J[:nobs, j])
        top = np.argsort(-strength)[:3]
        rows.append(dict(
            key=k, label=x["label"], unit=x["unit"], multiplier=x["multiplier"], nominal=x["nominal"], change=float(sol.x[j] * spread[j]),
            standard_error=float(sd[j] * spread[j]), prior_spread=float(spread[j]), constrained=bool(sd[j] < 0.7),
            observations=[dict(t_s=used[i].t_s, quantity=used[i].quantity) for i in top if strength[i] > 0.1 * max(strength.max(), 1e-12)]))
    corr = cov / np.outer(sd, sd)
    pairs = [dict(a=inputs[keys[i]]["label"], b=inputs[keys[j]]["label"], correlation=float(corr[i, j]))
             for i in range(len(keys)) for j in range(i + 1, len(keys)) if abs(corr[i, j]) > 0.8]
    return dict(parameters=rows, correlated=pairs, rms_before=rms(before, "fit"), rms_after=rms(after, "fit"),
                rms_check_before=rms(before, "compare"), rms_check_after=rms(after, "compare"), observations=after, evaluations=count,
                converged=bool(sol.success),
                note="Standard errors assume the model is right and the observation errors are independent. A fitted input matches these observations by construction, so the match is not independent validation. Observations marked for comparison only were not used.")


def apply_fit(sc: Scenario, result: dict) -> dict:
    """Fitted changes written into a copy of the scenario, with their spreads marked as fitted."""
    d = sc.model_dump(mode="json")
    parts = {c["id"]: c for c in d["vehicle"]["components"]}
    unc = {u["key"]: u for u in d["uncertainty"]["inputs"]}
    for p in result["parameters"]:
        name, _, cid = p["key"].partition(":")
        f = 1 + p["change"] / 100
        c = parts.get(cid)
        if name == "dry_mass":
            c["dry_mass_kg"] *= f
        elif name == "propellant_mass" and c["motor"]["propellant_mass_kg"]:
            c["motor"]["propellant_mass_kg"] *= f
        elif name == "thrust" and c["motor"]["thrust_curve"]:
            for k in ("thrust_curve", "mass_flow_curve"):
                if c["motor"][k]:
                    c["motor"][k] = [[t / f, v * f] for t, v in c["motor"][k]]
        elif name == "thrust" and c["motor"]["method"] != "observed" and (c["motor"]["mass_flow_kg_s"] or c["motor"]["burn_duration_s"]):
            if c["motor"]["mass_flow_kg_s"]:
                c["motor"]["mass_flow_kg_s"] *= f
            if c["motor"]["burn_duration_s"]:
                c["motor"]["burn_duration_s"] /= f
        elif name == "sep_time" and c["separation"]["trigger"]["kind"] == "time":
            c["separation"]["trigger"]["time_s"] += p["change"]
        elif name == "azimuth":
            d["launch"]["azimuth_deg"] = (d["launch"]["azimuth_deg"] + p["change"]) % 360
        elif name == "elevation" and d["launch"]["elevation_deg"] + p["change"] <= 90:
            d["launch"]["elevation_deg"] += p["change"]
        elif name in ("speed", "altitude") and not cid:
            d["launch"][{"speed": "speed_mps", "altitude": "altitude_m"}[name]] += p["change"]
        elif name in ("flight_path", "course"):
            d["launch"][f"{name}_deg"] += p["change"]
        else:
            old = d["adjustments"].get(p["key"], 0.0)
            d["adjustments"][p["key"]] = ((1 + old / 100) * f - 1) * 100 if p["multiplier"] else old + p["change"]
        unc[p["key"]] = dict(key=p["key"], enabled=True, distribution="normal", spread=p["standard_error"], basis="fitted")
    d["uncertainty"]["inputs"] = list(unc.values())
    return dict(scenario=d)
