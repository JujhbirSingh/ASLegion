"""Public orbit records from CelesTrak and public observations from SatNOGS, kept on disk.

CelesTrak asks users not to download the same data more than once per update, which is every two
hours. Every group is therefore stored with the time it was fetched, and a failed request is not
repeated for a while.
"""
from __future__ import annotations

import json
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

import requests

CACHE = Path(__file__).parent.parent / "cache" / "orbits"
HEADERS = {"User-Agent": "orbit-viewer/1.0"}
GROUPS = {
    "visual": "Brightest satellites", "stations": "Space stations", "starlink": "Starlink", "oneweb": "OneWeb", "gps-ops": "GPS", "galileo": "Galileo", "glo-ops": "GLONASS",
    "beidou": "BeiDou", "weather": "Weather", "resource": "Earth resources", "science": "Science", "geo": "Geostationary", "iridium-NEXT": "Iridium NEXT", "kuiper": "Amazon Leo (Kuiper)", "qianfan": "Qianfan", "globalstar": "Globalstar", "orbcomm": "Orbcomm", "planet": "Planet", "spire": "Spire",
    "intelsat": "Intelsat", "ses": "SES", "eutelsat": "Eutelsat", "amateur": "Amateur radio",
    "cubesat": "CubeSats", "last-30-days": "Launched in the last 30 days",
}
GP = "https://celestrak.org/NORAD/elements/gp.php"
SUP = "https://celestrak.org/NORAD/elements/supplemental/sup-gp.php"
SATCAT = "https://celestrak.org/satcat/records.php"
FRESH_S = 2 * 3600 + 300
RETRY_S = 900
_locks: dict[str, threading.Lock] = {}
_guard = threading.Lock()
_failed: dict[str, tuple[float, str]] = {}


class OrbitsUnavailable(Exception):
    pass


def _iso(t):
    return datetime.fromtimestamp(t, timezone.utc).isoformat().replace("+00:00", "Z")


def cached(key: str, url: str, params: dict, fresh_s: float, valid=lambda d: isinstance(d, list) and len(d) > 0):
    """Stored copy while fresh. Otherwise one request, falling back to the stored copy with the reason."""
    path = CACHE / f"{key}.json"
    with _guard:
        lock = _locks.setdefault(key, threading.Lock())
    with lock:
        old = None
        if path.exists():
            try:
                old = json.loads(path.read_text("utf8"))
            except ValueError:
                path.unlink(missing_ok=True)
        now = time.time()
        if old and now - old["fetched"] < fresh_s:
            return old["data"], old["fetched"], None
        why = None
        if key in _failed and now - _failed[key][0] < RETRY_S:
            why = _failed[key][1]
        else:
            try:
                r = requests.get(url, params=params, headers=HEADERS, timeout=60)
                d = r.json() if r.status_code == 200 else None
                if d is not None and valid(d):
                    CACHE.mkdir(parents=True, exist_ok=True)
                    tmp = path.with_suffix(".tmp")
                    tmp.write_text(json.dumps(dict(fetched=now, data=d)), "utf8")
                    tmp.replace(path)
                    _failed.pop(key, None)
                    return d, now, None
                why = f"The service answered with status {r.status_code}." if r.status_code != 200 else "The service sent no records."
            except ValueError:
                why = "The service sent something other than data."
            except requests.RequestException:
                why = "The service could not be reached."
            _failed[key] = (now, why)
        if old:
            return old["data"], old["fetched"], why
        raise OrbitsUnavailable(why)


def group(name: str, supplemental=False):
    if name not in GROUPS:
        raise KeyError(name)
    if supplemental:
        data, t, why = cached(f"sup-{name}", SUP, {"FILE": name, "FORMAT": "json"}, FRESH_S)
    else:
        data, t, why = cached(f"gp-{name}", GP, {"GROUP": name, "FORMAT": "json"}, FRESH_S)
    return dict(group=name, label=GROUPS[name], supplemental=supplemental, records=data, fetched_at_utc=_iso(t), problem=why,
                source="CelesTrak supplemental GP data, fitted to operator ephemerides" if supplemental else "CelesTrak GP data from the 18th and 19th Space Defense Squadrons",
                url=f"{SUP}?FILE={name}" if supplemental else f"{GP}?GROUP={name}")


def find(text: str):
    """Records by name or catalogue number, from the whole public catalogue."""
    t = text.strip()[:40]
    if len(t) < 3:
        return dict(records=[], fetched_at_utc=None, problem=None)
    q = {"CATNR": t} if t.isdigit() else {"NAME": t}
    safe = "".join(c if c.isalnum() else "_" for c in t.lower())
    try:
        data, at, why = cached(f"find-{safe}", GP, {**q, "FORMAT": "json"}, FRESH_S)
    except OrbitsUnavailable as e:
        return dict(records=[], fetched_at_utc=None, problem=None if "other than data" in str(e) or "no records" in str(e) else str(e))
    return dict(records=data[:200], fetched_at_utc=_iso(at), problem=why)


def catalogue(number: int):
    data, t, why = cached(f"cat-{number}", SATCAT, {"CATNR": number, "FORMAT": "json"}, 3 * 86400)
    return dict(record=data[0], fetched_at_utc=_iso(t), problem=why)


def status(name: str):
    """Operational status and decay date of each object in a group, by catalogue number."""
    if name not in GROUPS:
        raise KeyError(name)
    data, t, why = cached(f"status-{name}", SATCAT, {"GROUP": name, "FORMAT": "json"}, 86400)
    return dict(status={str(d["NORAD_CAT_ID"]): [d.get("OPS_STATUS_CODE") or "", d.get("DECAY_DATE") or "", d.get("LAUNCH_DATE") or ""] for d in data}, fetched_at_utc=_iso(t), problem=why)


def satnogs(number: int):
    """Public transmitter records and recent observations. Each part can fail on its own."""
    out = {}
    anylist = lambda d: isinstance(d, list)
    for key, url, params, fresh in (
            ("transmitters", "https://db.satnogs.org/api/transmitters/", {"satellite__norad_cat_id": number, "format": "json"}, 86400),
            ("observations", "https://network.satnogs.org/api/observations/", {"norad_cat_id": number, "status": "good", "format": "json"}, 1800)):
        try:
            data, t, why = cached(f"satnogs-{key}-{number}", url, params, fresh, anylist)
            out[key] = dict(items=[x for x in data if x.get("norad_cat_id") == number], fetched_at_utc=_iso(t), problem=why)
        except OrbitsUnavailable as e:
            out[key] = dict(items=[], fetched_at_utc=None, problem=str(e))
    keep = ("id", "start", "end", "station_name", "station_lat", "station_lng", "ground_station", "status", "max_altitude", "waterfall", "transmitter_description", "transmitter_mode",
            "transmitter_downlink_low", "transmitter_baud", "observation_frequency")
    out["observations"]["items"] = [{**{k: x.get(k) for k in keep}, "frames": len(x.get("demoddata") or []),
                                     "frame_urls": [f["payload_demod"] for f in (x.get("demoddata") or []) if f.get("payload_demod")][:4],
                                     "url": f"https://network.satnogs.org/observations/{x['id']}/"} for x in out["observations"]["items"]]
    return out


def frame(url: str):
    """A decoded data frame stored with an observation, as bytes in hexadecimal."""
    from urllib.parse import urlparse
    host = urlparse(url).hostname or ""
    if urlparse(url).scheme != "https" or not (host.endswith(".wasabisys.com") or host == "network.satnogs.org"):
        raise KeyError(url)
    try:
        r = requests.get(url, headers=HEADERS, timeout=20, stream=True, allow_redirects=False)
        body = r.raw.read(4096, decode_content=True) if r.status_code == 200 else b""
    except requests.RequestException as e:
        raise OrbitsUnavailable("The stored frame could not be fetched.") from e
    if not body:
        raise OrbitsUnavailable("The stored frame is no longer available.")
    return dict(hex=body.hex(" "), text="".join(chr(b) if 32 <= b < 127 else "·" for b in body), bytes=len(body))
