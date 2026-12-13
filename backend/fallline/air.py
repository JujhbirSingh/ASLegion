"""Air columns for a flight: forecast, user-entered, sample or standard.

A forecast comes from NOAA GFS files (gfs.py, up to about 48 km) or from RocketPy's Open-Meteo reader
(up to about 24-31 km). If neither can be used the flight gets still standard air, and says so. Above the levels the
temperature moves to the U.S. Standard Atmosphere over 8 km, pressure follows from hydrostatic
balance up to 86 km, and the wind fades to zero at 60 km. Every column says where its data end.
"""
from __future__ import annotations

import json
import time
import warnings
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

from . import gfs
from .atmosphere import GRID, Column, standard
from .constants import G0, P0, R_AIR, R_EARTH_USSA
from .schema import Scenario, ScenarioProblem

DATA = Path(__file__).parent / "data"
CACHE = Path(__file__).parent.parent / "cache" / "weather"
CACHE_FRESH_S = 3600
WIND_ZERO_M = 60_000.0
JOIN_M = 8_000.0
MODEL_NAMES = {
    "best_match": "Open-Meteo best match", "gfs_seamless": "NOAA GFS (Open-Meteo)",
    "ecmwf_ifs025": "ECMWF IFS 0.25° (Open-Meteo)", "icon_seamless": "DWD ICON (Open-Meteo)",
}


class WeatherUnavailable(Exception):
    pass


def column(lat, lon, levels: dict, info: dict) -> Column:
    """Put measured or forecast levels on the solver grid and continue them upwards."""
    h0, p0, t0, u0, v0 = (np.asarray(levels[k], float) for k in
                          ("altitude_m", "pressure_pa", "temperature_k", "wind_u_mps", "wind_v_mps"))
    Ts, ps, rs = standard(GRID)
    top = h0[-1]
    blend = np.clip((GRID - top) / JOIN_M, 0, 1)
    T = np.where(GRID <= top, np.interp(GRID, h0, t0), (1 - blend) * t0[-1] + blend * Ts)
    p = np.empty_like(GRID)
    inside = (GRID <= top) & (GRID >= h0[0])
    p[inside] = np.exp(np.interp(GRID[inside], h0, np.log(p0)))
    below = GRID < h0[0]
    p[below] = p0[0] * np.exp(G0 * (h0[0] - GRID[below]) / (R_AIR * T[below]))
    last, hp, tp = p0[-1], top, t0[-1]
    for i in np.nonzero((GRID > top) & (GRID <= 86_000))[0]:
        g = G0 * (R_EARTH_USSA / (R_EARTH_USSA + 0.5 * (GRID[i] + hp))) ** 2
        last *= np.exp(-g * (GRID[i] - hp) / (R_AIR * 0.5 * (T[i] + tp)))
        p[i], hp, tp = last, GRID[i], T[i]
    rho = p / (R_AIR * T)
    high = GRID > 86_000
    j = int(np.nonzero(~high)[0][-1])
    ratio = p[j] / ps[j]                                # thin air above 86 km: standard shape, matched at the join
    T[high], p[high], rho[high] = Ts[high], ps[high] * ratio, rs[high] * ratio
    fade = np.clip((WIND_ZERO_M - GRID) / max(WIND_ZERO_M - top, 1), 0, 1)
    u = np.where(GRID <= top, np.interp(GRID, h0, u0), u0[-1] * fade)
    v = np.where(GRID <= top, np.interp(GRID, h0, v0), v0[-1] * fade)
    return Column(lat, lon, T, p, rho, u, v, {
        **info, "level_count": int(len(h0)), "profile_top_m": float(round(top)), "lat_deg": lat, "lon_deg": lon})


def _validate(levels: dict) -> None:
    a = {k: np.asarray(v, float) for k, v in levels.items()}
    h = a["altitude_m"]
    if len(h) < 8 or any(not np.all(np.isfinite(v)) for v in a.values()):
        raise WeatherUnavailable("The forecast has too few usable pressure levels here.")
    if np.any(np.diff(h) <= 0) or h[-1] < 15000:
        raise WeatherUnavailable("The forecast profile does not reach 15 km here.")
    if a["temperature_k"].min() < 150 or a["temperature_k"].max() > 335:
        raise WeatherUnavailable("The forecast returned temperatures outside the physical range.")


def _fetch(lat, lon, when: datetime, model: str) -> dict:
    now = datetime.now(timezone.utc)
    if when > now + timedelta(days=7):
        raise WeatherUnavailable("The forecast reaches 7 days ahead, and this launch is later than that.")
    if when < datetime(2021, 4, 1, tzinfo=timezone.utc):
        raise WeatherUnavailable("Pressure-level forecasts are archived from April 2021 onwards.")
    from rocketpy import Environment
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            env = Environment(date=when, latitude=lat, longitude=lon)
            env.set_atmospheric_model(type="open_meteo", file=model)
    except Exception as e:  # RocketPy raises RuntimeError, ValueError or a requests error
        raise WeatherUnavailable(str(e).split("\n")[0]) from e
    times = np.asarray(env.time_array, float)
    valid = float(times[np.abs(times - when.timestamp()).argmin()])
    if abs(valid - when.timestamp()) > 3600:
        raise WeatherUnavailable("The forecast does not cover this launch time.")
    levels = {"altitude_m": env.height, "pressure_pa": np.asarray(env.levels) * 100,
              "temperature_k": env.temperatures, "wind_u_mps": env.wind_us, "wind_v_mps": env.wind_vs}
    levels = {k: [float(x) for x in v] for k, v in levels.items()}
    _validate(levels)
    return {"levels": levels, "valid_time_utc": datetime.fromtimestamp(valid, timezone.utc).isoformat(),
            "fetched_at_utc": now.isoformat(), "fetched_epoch": time.time()}


def _bundled(lat, lon) -> Column:
    raw = json.loads((DATA / "bundled_weather.json").read_text("utf8"))
    return column(lat, lon, raw["levels"], {
        "source": "bundled", "model_name": "Saved sample weather, not a forecast", "valid_time_utc": None,
        "fetched_at_utc": None, "from_cache": False, "fallback": False, "fallback_reason": None})


def _noaa(lat, lon, when: datetime) -> Column:
    """GFS profile at the launch time, between the two nearest forecast hours."""
    try:
        levels, snap, spread = gfs.profile(lat, lon, when)
    except gfs.ForecastUnavailable as e:
        raise WeatherUnavailable(str(e)) from e
    _validate(levels)
    i = snap.info()
    return column(lat, lon, levels, {
        "source": "noaa_gfs", "model_name": "NOAA GFS", "valid_time_utc": when.isoformat(), "fetched_at_utc": i["fetched_at_utc"], "cycle_utc": i["cycle_utc"],
        "resolution_deg": 1.0, "from_cache": False, "fallback": False, "fallback_reason": None, "spread": spread})


def _standard(lat, lon, reason: str | None = None) -> Column:
    T, p, rho = standard(GRID)
    zero = np.zeros_like(GRID)
    return Column(lat, lon, T, p, rho, zero, zero.copy(), {
        "source": "standard", "model_name": "U.S. Standard Atmosphere 1976, no wind", "valid_time_utc": None, "fetched_at_utc": None,
        "from_cache": False, "fallback": reason is not None, "fallback_reason": reason, "level_count": 0, "profile_top_m": 0.0, "lat_deg": lat, "lon_deg": lon})


def _custom(lat, lon, rows) -> Column:
    rows = sorted(rows, key=lambda r: r.altitude_m)
    if not rows:
        raise ScenarioProblem([("weather.custom", "Add at least one wind level, or choose another weather source.")])
    h = np.array([r.altitude_m for r in rows], float)
    if np.any(np.diff(h) <= 0):
        raise ScenarioProblem([("weather.custom", "Two wind levels share the same altitude.")])
    a = np.radians([r.wind_from_deg for r in rows])
    s = np.array([r.wind_mps for r in rows], float)
    Ts = standard(h)[0]
    T = np.array([r.temperature_k or t for r, t in zip(rows, Ts)], float)
    # Pressure from hydrostatic balance, starting at the lowest entered pressure or at standard sea level
    fine = np.unique(np.concatenate([np.arange(min(h[0], 0), h[-1] + 1, 100.0), h]))
    Tf = np.interp(fine, h, T) if any(r.temperature_k for r in rows) else standard(fine)[0]
    z = np.concatenate([[0], np.cumsum(G0 / R_AIR * np.diff(fine) * 2 / (Tf[1:] + Tf[:-1]))])
    known = next((r for r in rows if r.pressure_pa), None)
    ref_h, ref_p = (known.altitude_m, known.pressure_pa) if known else (0.0, P0)
    p = ref_p * np.exp(np.interp(ref_h, fine, z) - np.interp(h, fine, z))
    p = np.array([r.pressure_pa or x for r, x in zip(rows, p)])
    return column(lat, lon, {"altitude_m": h, "pressure_pa": p, "temperature_k": T, "wind_u_mps": -s * np.sin(a), "wind_v_mps": -s * np.cos(a)}, {
        "source": "custom", "model_name": "Entered by you", "valid_time_utc": None, "fetched_at_utc": None, "from_cache": False,
        "fallback": False, "fallback_reason": None,
        "filled": [n for n, k in (("temperature", "temperature_k"), ("pressure", "pressure_pa")) if not all(getattr(r, k) for r in rows)]})


def _forecast(lat, lon, when: datetime, model: str) -> Column:
    hour = when.replace(minute=0, second=0, microsecond=0)
    path = CACHE / f"{model}_{lat:.2f}_{lon:.2f}_{hour:%Y%m%d%H}.json"
    cached = None
    if path.exists():
        try:
            cached = json.loads(path.read_text("utf8"))
            _validate(cached["levels"])
        except (ValueError, KeyError, WeatherUnavailable):
            cached = None
    reason, from_cache = None, True
    if cached is None or time.time() - cached["fetched_epoch"] > CACHE_FRESH_S:
        try:
            cached = _fetch(lat, lon, when, model)
            from_cache = False
            CACHE.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(cached), "utf8")
        except WeatherUnavailable as e:
            if cached is None:
                raise
            reason = f"Using the forecast saved earlier. {e}"
    return column(lat, lon, cached["levels"], {
        "source": "open_meteo", "model_name": MODEL_NAMES[model], "valid_time_utc": cached["valid_time_utc"],
        "fetched_at_utc": cached["fetched_at_utc"], "from_cache": from_cache, "fallback": False, "fallback_reason": reason})


def _online(sc: Scenario, lat, lon, when) -> Column:
    return _noaa(lat, lon, when) if sc.weather.source == "noaa_gfs" else _forecast(lat, lon, when, sc.weather.model)


def launch_column(sc: Scenario) -> Column:
    la, w = sc.launch, sc.weather
    if w.source == "standard":
        return _standard(la.latitude_deg, la.longitude_deg)
    if w.source == "custom":
        return _custom(la.latitude_deg, la.longitude_deg, w.custom)
    if w.source == "bundled":
        return _bundled(la.latitude_deg, la.longitude_deg)
    if la.time_utc is None:
        raise ScenarioProblem([("launch.time_utc", "A forecast needs a launch time. Enter one, or choose another weather source.")])
    when = la.time_utc if la.time_utc.tzinfo else la.time_utc.replace(tzinfo=timezone.utc)
    try:
        return _online(sc, la.latitude_deg, la.longitude_deg, when.astimezone(timezone.utc))
    except WeatherUnavailable as e:
        return _standard(la.latitude_deg, la.longitude_deg, str(e))


def path_columns(sc: Scenario, first: Column, points: list[tuple[float, float]]) -> list[Column]:
    """More forecast columns near the landing points, at most three, at least 0.4 degrees apart."""
    if first.info["source"] not in ("open_meteo", "noaa_gfs") or not sc.weather.along_path:
        return [first]
    spots = []
    for lat, lon in points:
        s = (round(lat * 4) / 4, round(lon * 4) / 4)             # a fixed grid keeps the cache useful between edits
        if all(max(abs(s[0] - a), abs((s[1] - b + 180) % 360 - 180)) >= 0.4 for a, b in [(first.lat, first.lon), *spots]):
            spots.append(s)
    while len(spots) > 3:
        spots.pop(len(spots) // 2)
    when = sc.launch.time_utc
    when = (when if when.tzinfo else when.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)

    def get(s):
        try:
            return _online(sc, *s, when)
        except WeatherUnavailable:
            return None
    with ThreadPoolExecutor(3) as ex:
        more = [c for c in ex.map(get, spots)]
    first.info["missing_columns"] = sum(c is None for c in more)
    return [first, *[c for c in more if c is not None]]
