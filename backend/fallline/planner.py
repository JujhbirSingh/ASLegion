"""Compares candidate launch periods with limits the user sets.

Every period uses one NOAA GFS forecast hour. With a rocket, its whole flight is simulated in that
hour's air, so the limits are also tested along the path and at each landing point. A rating is a
comparison of a forecast with the entered limits. It is not a safety clearance.
"""
from __future__ import annotations

import itertools
import threading
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import numpy as np
from pydantic import Field, model_validator

from . import gfs
from . import kernel as K
from .schema import M, NonNeg, Pos, Scenario, ScenarioProblem
from typing import Annotated

IX = {n: i for i, n in enumerate(K.DIAG)}


class Limits(M):
    """An empty limit is not checked."""
    surface_wind_mps: NonNeg = None
    gust_mps: NonNeg = None
    aloft_wind_mps: NonNeg = None
    aloft_top_m: Annotated[float, Field(ge=500, le=40_000)] = 12_000
    rain_mm_h: NonNeg = None
    cloud_percent: NonNeg = None
    visibility_m: NonNeg = None
    storm_km: NonNeg = None
    storm_dbz: Annotated[float, Field(ge=10, le=70)] = 35
    cape_j_kg: NonNeg = None
    path_wind_mps: NonNeg = None
    landing_wind_mps: NonNeg = None
    wind_drift_m: Pos = None


class PlanRequest(M):
    latitude_deg: Annotated[float, Field(ge=-89, le=89)]
    longitude_deg: Annotated[float, Field(ge=-180, le=180)]
    start_utc: datetime
    end_utc: datetime
    step_h: Annotated[int, Field(ge=3, le=24, multiple_of=3)] = 3
    limits: Limits = Field(default_factory=Limits)
    scenario: Scenario | None = None

    @model_validator(mode="after")
    def same_place(self):
        """The limits at the pad and the flight have to describe one place."""
        if self.scenario:
            l = self.scenario.launch
            if abs(l.latitude_deg - self.latitude_deg) > 0.02 or abs((l.longitude_deg - self.longitude_deg + 180) % 360 - 180) > 0.02:
                raise ValueError("The rocket's launch site differs from the place being checked.")
        return self


# key, label, unit, whether exceeding means going above (+1) or below (-1), where it applies
CHECKS = [
    ("surface_wind_mps", "Wind at the pad", "m/s", 1, "pad"),
    ("gust_mps", "Gusts at the pad", "m/s", 1, "pad"),
    ("aloft_wind_mps", "Strongest wind above the pad", "m/s", 1, "pad"),
    ("rain_mm_h", "Precipitation", "mm/h", 1, "pad"),
    ("cloud_percent", "Cloud cover", "%", 1, "pad"),
    ("visibility_m", "Visibility", "m", -1, "pad"),
    ("storm_km", "Distance to a storm cell", "km", -1, "pad"),
    ("cape_j_kg", "Storm energy (CAPE)", "J/kg", 1, "pad"),
    ("path_wind_mps", "Strongest wind met in flight", "m/s", 1, "path"),
    ("landing_wind_mps", "Wind at the landing points", "m/s", 1, "landing"),
    ("wind_drift_m", "Landing moved by wind", "m", 1, "landing"),
]
MARGIN = 0.2          # a value inside the last 20 % before its limit is a caution


def check(key, label, unit, sign, where, value, limit, sigma=None, note=""):
    """One limit against one value. `sigma` is the ensemble spread of the value, where there is one."""
    r = dict(key=key, label=label, unit=unit, where=where, value=value, limit=limit, sigma=sigma, note=note)
    if value is None:
        return {**r, "state": "unknown", "reason": "The forecast does not give this value here."}
    if sign * (value - limit) > 0:
        return {**r, "state": "exceeded", "reason": "Above the limit." if sign > 0 else "Below the limit."}
    if sigma and sign * (value + sign * sigma - limit) > 0:
        return {**r, "state": "caution", "reason": "Inside the limit, but one ensemble standard deviation would pass it."}
    if sign * (value - limit * (1 - sign * MARGIN)) > 0:
        return {**r, "state": "caution", "reason": "Within 20 % of the limit."}
    return {**r, "state": "ok", "reason": "Inside the limit."}


def rating(checks):
    s = {c["state"] for c in checks}
    return "none" if not checks else "no_go" if "exceeded" in s else "caution" if s & {"caution", "unknown"} else "favourable"


def surface(s: gfs.Snapshot, lat, lon, dbz):
    g = lambda k: gfs.point(s, k, lat, lon)
    u, v = g("wind10_u"), g("wind10_v")
    storm, known = gfs.storm_distance_km(s, lat, lon, dbz)
    rain, cloud = g("rain"), g("cloud")
    return dict(
        wind_mps=None if u is None else float(np.hypot(u, v)), wind_from_deg=None if u is None else float(np.degrees(np.arctan2(-u, -v)) % 360),
        gust_mps=g("gust"), temperature_k=g("temp2m"), pressure_pa=g("pressure"), rain_mm_h=None if rain is None else max(rain * 3600, 0.0),
        cloud_percent=None if cloud is None else float(np.clip(cloud, 0, 100)), visibility_m=g("visibility"), cape_j_kg=g("cape"), reflectivity_dbz=g("reflectivity"),
        storm_km=storm, storm_known=known, wind_sigma_mps=gfs.spread10(s, lat, lon))


def _aloft(s, lat, lon, top):
    p = gfs.levels_at(s, lat, lon)
    h, w = p["altitude_m"], np.hypot(p["wind_u_mps"], p["wind_v_mps"])
    z = np.append(h[h < top], top)
    v = np.interp(z, h, w)
    i = int(np.argmax(v))
    sp = gfs.spread_at(s, lat, lon)
    return float(v[i]), float(z[i]), float(np.interp(z[i], sp["altitude_m"], sp["wind_mps"])) if sp else None


def _fly(sc: Scenario, when, s, dbz):
    """The rocket's flight in the air of one forecast hour."""
    from . import service
    sc = sc.model_copy(update={
        "launch": sc.launch.model_copy(update={"time_utc": when}),
        "weather": sc.weather.model_copy(update={"source": "noaa_gfs", "along_path": True})})
    model, _ = service.prepare(sc)
    if model.columns[0].info.get("fallback"):
        raise ScenarioProblem([("weather", model.columns[0].info["fallback_reason"])])
    run = model.run(rtol=1e-6)
    still = {t.id: t for t in service._variant(sc, model, wind=False).run(rtol=1e-6, record=False).tracks}
    met, landings, paths, top = None, [], [], 0.0
    for tr in run.tracks:
        if tr.kind == "fragment":
            continue
        d, t = np.vstack(tr.d), np.concatenate(tr.t)
        w = np.hypot(d[:, IX["wind_e"]], d[:, IX["wind_n"]])
        i = int(np.argmax(w))
        if met is None or w[i] > met["wind_mps"]:
            met = dict(wind_mps=float(w[i]), altitude_m=float(d[i, IX["alt_m"]]), t_s=float(t[i]), object=tr.label)
        top = max(top, float(d[:, IX["alt_m"]].max()))
        k = np.unique(np.linspace(0, len(t) - 1, min(len(t), 90)).astype(int))
        paths.append(dict(id=tr.id, label=tr.label, points=[[round(float(d[j, 0]), 4), round(float(d[j, 1]), 4), round(float(d[j, 2]))] for j in k],
                          wind=[[round(float(d[j, IX["alt_m"]])), round(float(w[j]), 1), round(float(np.degrees(np.arctan2(-d[j, IX["wind_e"]], -d[j, IX["wind_n"]])) % 360))] for j in k]))
        if tr.impact:
            from .geo import great_circle_m
            la, lo = tr.impact["latitude_deg"], tr.impact["longitude_deg"]
            o = still.get(tr.id)
            landings.append(dict(id=tr.id, label=tr.label, latitude_deg=la, longitude_deg=lo, t_s=tr.impact["t_s"], speed_mps=tr.impact["speed_mps"],
                                 drift_m=float(great_circle_m(la, lo, o.impact["latitude_deg"], o.impact["longitude_deg"])) if o and o.impact else None,
                                 surface=surface(s, la, lo, dbz)))
    return dict(apogee_m=top, strongest=met, landings=landings, paths=paths, warnings=run.warnings)


def period(q: PlanRequest, when: datetime):
    """Everything known about one candidate period."""
    s = gfs.snapshot(when)
    at, L = surface(s, q.latitude_deg, q.longitude_deg, q.limits.storm_dbz), q.limits
    aloft, aloft_h, aloft_sd = _aloft(s, q.latitude_deg, q.longitude_deg, L.aloft_top_m)
    flight, problem = None, None
    if q.scenario:
        try:
            flight = _fly(q.scenario, when, s, L.storm_dbz)
        except ScenarioProblem as e:
            problem = str(e)
    far = "none within 800 km" if at["storm_known"] and at["storm_km"] is None else ""
    values = {
        "surface_wind_mps": (at["wind_mps"], at["wind_sigma_mps"], ""), "gust_mps": (at["gust_mps"], None, ""),
        "aloft_wind_mps": (aloft, aloft_sd, f"at {aloft_h / 1000:.1f} km"), "rain_mm_h": (at["rain_mm_h"], None, ""), "cloud_percent": (at["cloud_percent"], None, ""),
        "visibility_m": (at["visibility_m"], None, ""), "storm_km": (800.0 if far else at["storm_km"], None, far), "cape_j_kg": (at["cape_j_kg"], None, ""),
    }
    if flight and flight["strongest"]:
        m = flight["strongest"]
        values["path_wind_mps"] = (m["wind_mps"], None, f"{m['object']} at {m['altitude_m'] / 1000:.1f} km, T+{m['t_s']:.0f} s")
        if flight["landings"]:
            g = max(flight["landings"], key=lambda x: x["surface"]["wind_mps"] or 0)
            values["landing_wind_mps"] = (g["surface"]["wind_mps"], g["surface"]["wind_sigma_mps"], g["label"])
            d = max(flight["landings"], key=lambda x: x["drift_m"] or 0)
            values["wind_drift_m"] = (d["drift_m"], None, d["label"])
    checks = []
    for key, label, unit, sign, where in CHECKS:
        lim = getattr(L, key)
        if lim is None or (where != "pad" and not q.scenario):
            continue
        v, sd, note = values.get(key, (None, None, ""))
        checks.append(check(key, label, unit, sign, where, v, lim, sd, note))
    if flight:                                              # rain and storms are also tested where things land
        for key, label, unit, sign, field in (("rain_mm_h", "Precipitation at a landing point", "mm/h", 1, "rain_mm_h"), ("storm_km", "Storm distance from a landing point", "km", -1, "storm_km")):
            lim = getattr(L, key)
            if lim is None or not flight["landings"]:
                continue
            pick = lambda x: (800.0 if x["surface"][field] is None and x["surface"]["storm_known"] and field == "storm_km" else x["surface"][field])
            known = [x for x in flight["landings"] if pick(x) is not None]
            w = (max if sign > 0 else min)(known, key=pick) if known else None
            checks.append(check(f"landing_{key}", label, unit, sign, "landing", pick(w) if w else None, lim, None, w["label"] if w else ""))
    r = rating(checks)
    if problem and r == "favourable":
        r = "caution"
    return dict(valid_time_utc=gfs._iso(when), info=s.info(), surface=at, aloft=dict(wind_mps=aloft, altitude_m=aloft_h, sigma_mps=aloft_sd), checks=checks,
                rating=r, flight=flight, flight_problem=problem, change=None)


def explain_changes(periods):
    """What made the rating differ from the period before it."""
    last = None
    for p in periods:
        if last and not p.get("error") and p["rating"] != last["rating"]:
            before = {c["key"]: c["state"] for c in last["checks"]}
            moved = [c["label"] for c in p["checks"] if before.get(c["key"]) != c["state"]]
            p["change"] = moved or None
        if not p.get("error"):
            last = p
    return periods


# ---- jobs -----------------------------------------------------------------------------------------

class Plan:
    def __init__(self, q: PlanRequest):
        self.q = q
        start, end = (t if t.tzinfo else t.replace(tzinfo=timezone.utc) for t in (q.start_utc, q.end_utc))
        self.times = gfs.steps(start, end, q.step_h)[:60]
        self.periods: list = [None] * len(self.times)
        self.status, self.error, self.stop = "running", None, threading.Event()
        threading.Thread(target=self._work, daemon=True).start()

    def _one(self, i):
        if self.stop.is_set():
            return
        try:
            self.periods[i] = period(self.q, self.times[i])
        except gfs.ForecastUnavailable as e:
            self.periods[i] = dict(valid_time_utc=gfs._iso(self.times[i]), rating="unavailable", error=str(e), checks=[], flight=None)
        except Exception as e:
            self.periods[i] = dict(valid_time_utc=gfs._iso(self.times[i]), rating="unavailable", error=f"This period could not be calculated ({type(e).__name__}).", checks=[], flight=None)

    def _work(self):
        with ThreadPoolExecutor(3) as ex:
            list(ex.map(self._one, range(len(self.times))))
        self.status = "cancelled" if self.stop.is_set() else "done"

    def json(self):
        ready = [dict(p) for p in self.periods if p]
        return dict(status=self.status, done=len(ready), total=len(self.times), periods=explain_changes(ready), error=self.error)


_plans: OrderedDict[str, Plan] = OrderedDict()
_ids = itertools.count(1)
_lock = threading.Lock()


def start(q: PlanRequest) -> str:
    if q.end_utc <= q.start_utc:
        raise ScenarioProblem([("end_utc", "The last period must be after the first.")])
    with _lock:
        for p in _plans.values():
            p.stop.set()
        key = str(next(_ids))
        _plans[key] = Plan(q)
        while len(_plans) > 3:
            _plans.popitem(last=False)
        return key


def get(key):
    return _plans.get(key)
