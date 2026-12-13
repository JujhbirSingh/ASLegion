"""Place names, time zones, ground height and ocean currents from Open-Meteo. Coordinates are rounded before they are sent."""
from __future__ import annotations

import threading
import time
from datetime import datetime, timedelta, timezone

import requests

_cache: dict[str, tuple[float, dict]] = {}
_lock = threading.Lock()


class PlaceProblem(Exception):
    pass


def _get(url, params, keep_s):
    key = url + repr(sorted(params.items()))
    with _lock:
        if key in _cache and time.time() - _cache[key][0] < keep_s:
            return _cache[key][1]
    try:
        r = requests.get(url, params=params, timeout=12)
        d = r.json()
    except (requests.RequestException, ValueError) as e:
        raise PlaceProblem("The Open-Meteo service could not be reached.") from e
    if r.status_code != 200:
        raise PlaceProblem(str(d.get("reason") or "Open-Meteo refused the request."))
    with _lock:
        _cache[key] = (time.time(), d)
        if len(_cache) > 400:
            _cache.pop(next(iter(_cache)))
    return d


def search(text: str):
    d = _get("https://geocoding-api.open-meteo.com/v1/search", {"name": text[:80], "count": 8, "language": "en"}, 86400)
    return [dict(name=x["name"], region=", ".join(v for v in (x.get("admin1"), x.get("country")) if v), latitude_deg=x["latitude"], longitude_deg=x["longitude"],
                 elevation_m=x.get("elevation"), time_zone=x.get("timezone")) for x in d.get("results", [])]


def describe(lat: float, lon: float):
    """Time zone and terrain height at a point (90 m digital elevation model, above mean sea level)."""
    d = _get("https://api.open-meteo.com/v1/forecast", {"latitude": round(lat, 3), "longitude": round(lon, 3), "timezone": "auto", "hourly": "temperature_2m", "forecast_days": 1}, 86400)
    return dict(elevation_m=d.get("elevation"), time_zone=d.get("timezone"), utc_offset_s=d.get("utc_offset_seconds"))


def current(lat: float, lon: float, when: datetime):
    """Surface ocean current for the hour of a landing, or the reason there is none."""
    when = when.astimezone(timezone.utc)
    now = datetime.now(timezone.utc)
    if not now - timedelta(days=90) < when < now + timedelta(days=7):
        raise PlaceProblem("The ocean current forecast does not cover this time.")
    day = when.date().isoformat()
    d = _get("https://marine-api.open-meteo.com/v1/marine", {
        "latitude": round(lat, 3), "longitude": round(lon, 3), "hourly": "ocean_current_velocity,ocean_current_direction", "start_date": day, "end_date": day, "timezone": "UTC",
        "wind_speed_unit": "ms", "cell_selection": "sea"}, 3600)
    h = d.get("hourly", {})
    v, a, i = h.get("ocean_current_velocity") or [], h.get("ocean_current_direction") or [], when.hour
    if i >= len(v) or v[i] is None or a[i] is None:
        raise PlaceProblem("There is no ocean current data at this point. It may be on land.")
    unit = d.get("hourly_units", {}).get("ocean_current_velocity", "km/h")
    k = {"km/h": 1 / 3.6, "m/s": 1.0}.get(unit)
    if k is None:
        raise PlaceProblem("The ocean current came in an unexpected unit.")
    return dict(speed_mps=v[i] * k, towards_deg=a[i], valid_time_utc=h["time"][i] + "Z", grid_latitude_deg=d["latitude"], grid_longitude_deg=d["longitude"],
                source="Open-Meteo Marine API, ocean current forecast of Copernicus Marine (about 8 km grid, tides included)")
