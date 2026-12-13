"""NOAA GFS forecast fields and GEFS ensemble spread on a global one-degree grid.

Herbie finds each file on a public archive and reads its index. Only the fields listed here are
requested, as byte ranges, then decoded with ecCodes and kept as scaled integers. One stored
forecast hour serves every place and every map layer, so nothing is downloaded twice in a cycle.
"""
from __future__ import annotations

import contextlib
import io
import os
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import requests

CACHE = Path(__file__).parent.parent / "cache" / "gfs"
PRIORITY = ["aws", "nomads", "google"]
LEVELS = (1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300, 250, 200, 150, 100, 70, 50, 30, 20, 10, 5, 2, 1)       # hPa
SPREAD_LEVELS = (1000, 925, 850, 700, 500, 400, 300, 250, 200, 100, 50, 10)
STEP_H = 3
MAX_LEAD_H = 240
KEEP_FILES = 90
R_GEO = 6_356_766.0                     # m, radius used to turn geopotential into geometric height
NJ, NI = 181, 360                       # rows from 90 N to 90 S, columns from 0 E

# name: (GRIB variable, level text, stored units per unit, offset, unit, label)
SURFACE = {
    "gust": ("GUST", "surface", 100, 0, "m/s", "Surface gust"),
    "wind10_u": ("UGRD", "10 m above ground", 100, 0, "m/s", "Wind at 10 m, towards east"),
    "wind10_v": ("VGRD", "10 m above ground", 100, 0, "m/s", "Wind at 10 m, towards north"),
    "temp2m": ("TMP", "2 m above ground", 100, 250, "K", "Temperature at 2 m"),
    "pressure": ("PRES", "surface", 0.4, 60000, "Pa", "Surface pressure"),
    "terrain": ("HGT", "surface", 4, 0, "m", "Model terrain height"),
    "cloud": ("TCDC", "entire atmosphere", 100, 0, "%", "Total cloud cover"),
    "rain": ("PRATE", "surface", 1.0e6, 0, "kg/m²/s", "Precipitation rate"),
    "visibility": ("VIS", "surface", 1, 0, "m", "Visibility"),
    "cape": ("CAPE", "surface", 3, 0, "J/kg", "Convective available potential energy"),
    "reflectivity": ("REFC", "entire atmosphere", 100, 0, "dBZ", "Simulated composite radar reflectivity"),
}
PROFILE = {"height": ("HGT", 0.6, 30000), "temp": ("TMP", 100, 250), "u": ("UGRD", 100, 0), "v": ("VGRD", 100, 0)}


_import = threading.Lock()


class ForecastUnavailable(Exception):
    pass


def _herbie():
    """Herbie prints a banner and writes a settings folder when imported; both are kept out of the way."""
    with _import:
        if "herbie" in sys.modules:
            from herbie import Herbie
            return Herbie
        os.environ.setdefault("HERBIE_CONFIG_PATH", str(CACHE / "herbie"))
        CACHE.mkdir(parents=True, exist_ok=True)
        with contextlib.redirect_stdout(io.StringIO()):
            from herbie import Herbie
        return Herbie


@dataclass
class Snapshot:
    """All stored fields for one valid time."""
    cycle: datetime
    lead_h: int
    fetched: datetime
    source: str
    raw: dict[str, np.ndarray]

    @property
    def valid(self):
        return self.cycle + timedelta(hours=self.lead_h)

    def has(self, name):
        return name in self.raw

    def field(self, name, level: int | None = None) -> np.ndarray | None:
        a = self.raw.get(name)
        if a is None:
            return None
        if name in PROFILE:
            _, s, o = PROFILE[name]
            return a[LEVELS.index(level)].astype(np.float32) / s + o
        if name.startswith("spread"):
            return a.astype(np.float32) / 100
        _, _, s, o, *_ = SURFACE[name]
        return a.astype(np.float32) / s + o

    def info(self):
        return dict(model="NOAA GFS, 1.0° grid", cycle_utc=_iso(self.cycle), lead_h=self.lead_h, valid_time_utc=_iso(self.valid),
                    fetched_at_utc=_iso(self.fetched), archive=self.source, resolution_deg=1.0, step_h=STEP_H,
                    top_hpa=LEVELS[-1], levels=len(LEVELS), missing=[k for k in SURFACE if k not in self.raw],
                    ensemble_spread="spread_u" in self.raw)


def _iso(t: datetime):
    return t.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _pack(v, scale, offset):
    return np.clip(np.rint((v - offset) * scale), -32767, 32767).astype(np.int16)


# ---- finding and downloading ----------------------------------------------------------------------

def _find(model, product, cycle, lead, **kw):
    H = _herbie()
    h = H(cycle.replace(tzinfo=None), model=model, product=product, fxx=lead, verbose=False, priority=PRIORITY, save_dir=str(CACHE / "raw"), **kw)
    return h if h.grib and h.idx else None


def _ranges(inv, size_gap=60_000):
    """Byte ranges of the wanted messages, with near neighbours joined into one request."""
    out = []
    for a, b in sorted((int(r.start_byte), int(r.end_byte) if np.isfinite(r.end_byte) else None) for r in inv.itertuples()):
        if out and out[-1][1] is not None and a - out[-1][1] < size_gap:
            out[-1][1] = b
        else:
            out.append([a, b])
    return out


def _get(url, rng):
    for attempt in range(3):
        try:
            r = requests.get(url, headers={"Range": f"bytes={rng[0]}-{'' if rng[1] is None else rng[1]}"}, timeout=40)
            if r.status_code == 206:
                return r.content
        except requests.RequestException:
            pass
        time.sleep(0.5 * (attempt + 1))
    raise ForecastUnavailable("The forecast archive stopped answering during the download.")


def _messages(blob: bytes):
    """Decoded GRIB2 messages, as (GRIB numbers, grid of values). Each message states its own length."""
    import eccodes as ec
    at = 0
    while (at := blob.find(b"GRIB", at)) >= 0:
        size = int.from_bytes(blob[at + 8:at + 16], "big")
        if size < 100 or at + size > len(blob):
            break
        g = ec.codes_new_from_message(blob[at:at + size])
        try:
            key = tuple(ec.codes_get(g, k, int) for k in ("discipline", "parameterCategory", "parameterNumber", "typeOfFirstFixedSurface", "level"))
            yield key, ec.codes_get_values(g).reshape(ec.codes_get(g, "Nj"), ec.codes_get(g, "Ni"))
        finally:
            ec.codes_release(g)
        at += size


def _fetch(h, rx):
    inv = h.inventory(rx)
    if not len(inv):
        raise ForecastUnavailable("The forecast file does not list the needed fields.")
    with ThreadPoolExecutor(12) as ex:
        return b"".join(ex.map(lambda r: _get(str(h.grib), r), _ranges(inv)))


# GRIB2 numbers of the fields used here: (discipline, category, number, first surface type, level)
_PRES = 100            # isobaric surface
KEYS = {
    (0, 2, 22, 1, 0): "gust", (0, 2, 2, 103, 10): "wind10_u", (0, 2, 3, 103, 10): "wind10_v", (0, 0, 0, 103, 2): "temp2m", (0, 3, 0, 1, 0): "pressure",
    (0, 3, 5, 1, 0): "terrain", (0, 6, 1, 10, 0): "cloud", (0, 1, 7, 1, 0): "rain", (0, 19, 0, 1, 0): "visibility", (0, 7, 6, 1, 0): "cape",
    (0, 16, 196, 10, 0): "reflectivity",
}
PRES_KEYS = {(0, 3, 5): "height", (0, 0, 0): "temp", (0, 2, 2): "u", (0, 2, 3): "v"}


def _download(cycle: datetime, lead: int) -> Snapshot:
    h = _find("gfs", "pgrb2.1p00", cycle, lead)
    if not h:
        raise ForecastUnavailable("NOAA has not published this forecast hour yet.")
    lev = "|".join(map(str, LEVELS))
    when = "(?:anl|\\d+ hour fcst)"
    surf = "|".join(f"{v}:{re.escape(l)}:{when}" for v, l, *_ in SURFACE.values())
    blob = _fetch(h, rf":(?:HGT|TMP|UGRD|VGRD):(?:{lev}) mb:{when}|:(?:{surf})")
    raw = {k: np.zeros((len(LEVELS), NJ, NI), np.int16) for k in PROFILE}
    seen = {k: set() for k in PROFILE}
    for key, v in _messages(blob):
        if v.shape != (NJ, NI):
            continue
        if key[3] == _PRES and key[:3] in PRES_KEYS and key[4] in LEVELS:
            n = PRES_KEYS[key[:3]]
            _, s, o = PROFILE[n]
            raw[n][LEVELS.index(key[4])] = _pack(v, s, o)
            seen[n].add(key[4])
        elif key in KEYS:
            _, _, s, o, *_ = SURFACE[KEYS[key]]
            raw.setdefault(KEYS[key], _pack(v, s, o))
    if any(len(s) < len(LEVELS) for s in seen.values()):
        raise ForecastUnavailable("The forecast file is incomplete.")
    try:
        raw.update(_spread(cycle, lead))
    except Exception:                        # the ensemble is extra information; the forecast stands without it
        pass
    return Snapshot(cycle, lead, datetime.now(timezone.utc), str(h.grib_source), raw)


def _spread(cycle, lead):
    """Standard deviation of the GEFS members, thinned from half a degree to one degree."""
    h = _find("gefs", "atmos.5", cycle, lead, member="spr")
    if not h:
        return {}
    lev = "|".join(map(str, SPREAD_LEVELS))
    out = {k: np.zeros((len(SPREAD_LEVELS), NJ, NI), np.int16) for k in ("spread_u", "spread_v")}
    n = 0
    for key, v in _messages(_fetch(h, rf":[UV]GRD:(?:(?:{lev}) mb|10 m above ground):")):
        v = v[::2, ::2]
        if v.shape != (NJ, NI) or key[:2] != (0, 2) or key[2] not in (2, 3):
            continue
        c = "u" if key[2] == 2 else "v"
        if key[3] == _PRES and key[4] in SPREAD_LEVELS:
            out[f"spread_{c}"][SPREAD_LEVELS.index(key[4])] = _pack(v, 100, 0)
            n += 1
        elif key[3] == 103:
            out[f"spread10_{c}"] = _pack(v, 100, 0)
    return out if n == 2 * len(SPREAD_LEVELS) else {}


# ---- cache ----------------------------------------------------------------------------------------

_locks: dict[str, threading.Lock] = {}
_guard = threading.Lock()
_memory: dict[str, Snapshot] = {}
_latest: tuple[float, datetime] | None = None


def latest_cycle() -> datetime:
    """Newest cycle whose ten-day forecast is complete. Looked up at most every ten minutes."""
    global _latest
    with _guard:
        if _latest and time.time() - _latest[0] < 600:
            return _latest[1]
    now = datetime.now(timezone.utc)
    c = (now - timedelta(hours=3)).replace(minute=0, second=0, microsecond=0)
    c -= timedelta(hours=c.hour % 6)
    for _ in range(5):
        try:
            if _find("gfs", "pgrb2.1p00", c, MAX_LEAD_H):
                with _guard:
                    _latest = (time.time(), c)
                return c
        except Exception:
            pass
        c -= timedelta(hours=6)
    if _latest:                              # offline: keep using the last cycle that was found
        return _latest[1]
    stored = sorted(CACHE.glob("*.npz"))
    if stored:
        return datetime.strptime(stored[-1].stem.split("_")[0], "%Y%m%d%H").replace(tzinfo=timezone.utc)
    raise ForecastUnavailable("The NOAA forecast archives could not be reached.")


def steps(start: datetime, end: datetime, hours=STEP_H):
    t = start.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
    t -= timedelta(hours=t.hour % STEP_H)
    out = []
    while t <= end:
        out.append(t)
        t += timedelta(hours=hours)
    return out


def _choose(valid: datetime):
    """Newest cycle that covers a valid time, with the lead time. Past times use the cycle just before them."""
    last = latest_cycle()
    if valid >= last:
        return last, int((valid - last).total_seconds() // 3600)
    return valid.replace(hour=valid.hour - valid.hour % 6), valid.hour % 6


def snapshot(valid: datetime) -> Snapshot:
    """Fields at a valid time on the three-hour grid."""
    valid = valid.astimezone(timezone.utc)
    if valid.hour % STEP_H or valid.minute:
        raise ValueError("Forecast hours are three hours apart.")
    if valid < datetime(2021, 4, 1, tzinfo=timezone.utc):
        raise ForecastUnavailable("The public archive of this GFS product starts in spring 2021.")
    cycle, lead = _choose(valid)
    if lead > MAX_LEAD_H:
        raise ForecastUnavailable(f"This forecast reaches {MAX_LEAD_H // 24} days ahead, to {_iso(cycle + timedelta(hours=MAX_LEAD_H))[:16].replace('T', ' ')} UTC.")
    key = f"{cycle:%Y%m%d%H}_{lead:03d}"
    with _guard:
        lock = _locks.setdefault(key, threading.Lock())
    with lock:
        if key in _memory:
            return _memory[key]
        path = CACHE / f"{key}.npz"
        snap = None
        if path.exists():
            try:
                with np.load(path) as z:
                    snap = Snapshot(cycle, lead, datetime.fromisoformat(str(z["_fetched"])), str(z["_source"]), {k: z[k] for k in z.files if not k.startswith("_")})
            except Exception:
                path.unlink(missing_ok=True)
        if snap is None:
            try:
                snap = _download(cycle, lead)
            except ForecastUnavailable:
                raise
            except Exception as e:
                raise ForecastUnavailable(f"The NOAA forecast could not be read ({type(e).__name__}).") from e
            tmp = path.with_suffix(".tmp.npz")
            np.savez(tmp, _fetched=snap.fetched.isoformat(), _source=snap.source, **snap.raw)
            tmp.replace(path)
            _prune()
        with _guard:
            _memory[key] = snap
            while len(_memory) > 12:
                _memory.pop(next(iter(_memory)))
        return snap


def _prune():
    files = sorted(CACHE.glob("*.npz"), key=lambda p: p.stat().st_mtime)
    for p in files[:-KEEP_FILES]:
        with contextlib.suppress(OSError):
            p.unlink()


# ---- reading --------------------------------------------------------------------------------------

def _weights(lat, lon):
    y, x = min(max(90 - lat, 0), NJ - 1 - 1e-9), lon % 360
    j, i = int(y), int(x)
    fy, fx = y - j, x - i
    i %= NI
    return (j, j, j + 1, j + 1), (i, (i + 1) % NI, i, (i + 1) % NI), np.array([(1 - fy) * (1 - fx), (1 - fy) * fx, fy * (1 - fx), fy * fx])


def point(s: Snapshot, name, lat, lon):
    """Bilinear value of a surface field, or None when the file lacks it."""
    a = s.raw.get(name)
    if a is None:
        return None
    _, _, sc, o, *_ = SURFACE[name]
    j, i, w = _weights(lat, lon)
    return float(a[j, i] @ w / sc + o)


def spread10(s: Snapshot, lat, lon):
    if "spread10_u" not in s.raw or "spread10_v" not in s.raw:
        return None
    j, i, w = _weights(lat, lon)
    return float(np.hypot(s.raw["spread10_u"][j, i] @ w, s.raw["spread10_v"][j, i] @ w) / 100 / np.sqrt(2))


def levels_at(s: Snapshot, lat, lon) -> dict:
    """Vertical profile at a point: the surface values, then every pressure level above the model terrain."""
    j, i, w = _weights(lat, lon)
    at = lambda n: (s.raw[n][:, j, i] @ w) / PROFILE[n][1] + PROFILE[n][2]
    h, T, u, v = (at(n) for n in ("height", "temp", "u", "v"))
    h = R_GEO * h / (R_GEO - h)                          # geopotential to geometric metres
    p = np.array(LEVELS, float) * 100
    ground = point(s, "terrain", lat, lon)
    base = {k: point(s, k, lat, lon) for k in ("pressure", "temp2m", "wind10_u", "wind10_v")}
    if ground is not None and None not in base.values():
        keep = (h > ground + 30) & (p < base["pressure"] - 200)
        h, T, u, v, p = np.r_[ground, ground + 10, h[keep]], np.r_[base["temp2m"], base["temp2m"], T[keep]], np.r_[base["wind10_u"], base["wind10_u"], u[keep]], \
            np.r_[base["wind10_v"], base["wind10_v"], v[keep]], np.r_[base["pressure"], base["pressure"] * np.exp(-9.80665 * 10 / (287.053 * base["temp2m"])), p[keep]]
    return dict(altitude_m=h, pressure_pa=p, temperature_k=T, wind_u_mps=u, wind_v_mps=v)


def spread_at(s: Snapshot, lat, lon):
    """Ensemble standard deviation of one wind component against height, or None."""
    if "spread_u" not in s.raw:
        return None
    j, i, w = _weights(lat, lon)
    h = (s.raw["height"][:, j, i] @ w) / PROFILE["height"][1] + PROFILE["height"][2]
    su, sv = (s.raw[f"spread_{c}"][:, j, i] @ w / 100 for c in "uv")
    z = np.interp(np.log(SPREAD_LEVELS)[::-1], np.log(LEVELS)[::-1], h[::-1])[::-1]
    return dict(altitude_m=[float(a) for a in z], wind_mps=[float(a) for a in np.sqrt((su ** 2 + sv ** 2) / 2)])


def bracket(when: datetime):
    """The stored hours either side of a time, with the weight of the later one."""
    when = when.astimezone(timezone.utc)
    a = when.replace(minute=0, second=0, microsecond=0)
    a -= timedelta(hours=a.hour % STEP_H)
    f = (when - a).total_seconds() / (STEP_H * 3600)
    if f < 1e-6:
        first = snapshot(a)
        return first, first, 0.0
    with ThreadPoolExecutor(2) as ex:
        first, second = ex.map(snapshot, (a, a + timedelta(hours=STEP_H)))
    return first, second, f


def profile(lat, lon, when: datetime):
    """Profile at any time, linear between the two nearest forecast hours."""
    a, b, f = bracket(when)
    pa = levels_at(a, lat, lon)
    if f == 0:
        return pa, a, spread_at(a, lat, lon)
    pb = levels_at(b, lat, lon)
    h = pa["altitude_m"]
    out = {"altitude_m": h}
    for k in ("pressure_pa", "temperature_k", "wind_u_mps", "wind_v_mps"):
        x = np.log(pb[k]) if k == "pressure_pa" else pb[k]
        y = np.interp(h, pb["altitude_m"], x)
        out[k] = np.exp((1 - f) * np.log(pa[k]) + f * y) if k == "pressure_pa" else (1 - f) * pa[k] + f * y
    return out, a, spread_at(a if f < 0.5 else b, lat, lon)


def storm_distance_km(s: Snapshot, lat, lon, dbz: float, reach_km=800.0):
    """Distance to the nearest grid cell whose simulated reflectivity reaches a threshold, or None if none is in reach."""
    f = s.field("reflectivity")
    if f is None:
        return None, False
    la, lo = np.radians(90 - np.arange(NJ)), np.radians(np.arange(NI))
    j, i = np.nonzero(f >= dbz)
    if not len(j):
        return None, True
    a, b = np.radians(lat), np.radians(lon)
    d = 6371.0 * np.arccos(np.clip(np.sin(a) * np.sin(la[j]) + np.cos(a) * np.cos(la[j]) * np.cos(lo[i] - b), -1, 1))
    return (float(d.min()) if d.min() <= reach_km else None), True


def nearest(when: datetime):
    a = when.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
    h = (when - a.replace(hour=0)).total_seconds() / 3600
    return snapshot(a.replace(hour=0) + timedelta(hours=STEP_H * round(h / STEP_H)))


def standard_levels(h):
    from .atmosphere import standard
    T, p, rho = standard(np.asarray(h, float))
    return dict(temperature_k=T.tolist(), pressure_pa=p.tolist(), density_kg_m3=rho.tolist())


def packed(when: datetime, name: str, level: int | None):
    """A map field with its scale. Wind is sent as its two components, one after the other."""
    s = nearest(when)
    meta = s.info() | dict(rows=NJ, columns=NI, level_hpa=level)
    if name in ("wind", "temperature"):
        if level is None or level not in LEVELS:
            raise ForecastUnavailable("Choose one of the stored pressure levels.")
        k = LEVELS.index(level)
        height = float(np.mean(s.field("height", level)))
        if name == "wind":
            return np.concatenate([s.raw["u"][k], s.raw["v"][k]]).astype("<i2").tobytes(), meta | dict(parts=2, scale=100, offset=0, unit="m/s", mean_height_m=height)
        return s.raw["temp"][k].astype("<i2").tobytes(), meta | dict(parts=1, scale=100, offset=250, unit="K", mean_height_m=height)
    if name == "wind10":
        if not (s.has("wind10_u") and s.has("wind10_v")):
            raise ForecastUnavailable("This forecast hour has no wind at 10 m.")
        return np.concatenate([s.raw["wind10_u"], s.raw["wind10_v"]]).astype("<i2").tobytes(), meta | dict(parts=2, scale=100, offset=0, unit="m/s", mean_height_m=10)
    if name not in SURFACE or not s.has(name):
        raise ForecastUnavailable("This forecast hour does not hold that field.")
    _, _, sc, o, unit, label = SURFACE[name]
    return s.raw[name].astype("<i2").tobytes(), meta | dict(parts=1, scale=sc, offset=o, unit=unit, label=label)
