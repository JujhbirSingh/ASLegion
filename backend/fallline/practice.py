"""A practice breakup of a replayed vehicle: where its pieces would go if it came apart at a chosen moment.

Each piece is a point mass under gravity (with the J2 term) and air drag in the rotating standard atmosphere. It leaves
the vehicle's position with the vehicle's velocity plus a push in a random direction. Lift, wind, tumbling, melting and
further breakup are left out, so a landing point belongs to a piece that survives the fall.
"""
from __future__ import annotations

import json
import math
from datetime import datetime
from pathlib import Path

import numpy as np
from numba import njit
from pydantic import BaseModel, Field, model_validator

from . import atmosphere
from .constants import GM_EARTH, J2, OMEGA_EARTH, WGS84_A, WGS84_E2, WGS84_F

CASES = Path(__file__).parent / "data" / "historical"
STEP_Z, TOP = 250.0, atmosphere.TOP_M
LOG_RHO = np.log(atmosphere.standard(np.arange(0, TOP + 1, STEP_Z))[2])


class Request(BaseModel):
    case: str
    t_s: float = Field(ge=0, allow_inf_nan=False)
    pieces: int = Field(40, ge=2, le=150)
    push_mps: float = Field(60, ge=0, le=1500)
    light_kg_m2: float = Field(30, ge=1, le=20000)
    heavy_kg_m2: float = Field(500, ge=1, le=20000)
    hours: float = Field(6, ge=0.25, le=24)
    seed: int = Field(1, ge=0, le=2**31 - 1)

    @model_validator(mode="after")
    def order(self):
        if self.light_kg_m2 > self.heavy_kg_m2:
            raise ValueError("The lightest piece must not be heavier for its size than the heaviest piece.")
        return self


class Refused(ValueError):
    pass


def gmst(unix):
    return math.radians((280.46061837 + 360.98564736629 * (unix / 86400 + 2440587.5 - 2451545.0)) % 360)


def segment_state(s, t):
    """Position and velocity on one stored orbit segment, in inertial axes."""
    d, rad = t - s["t_s"], math.radians
    m, node, w, i, e, a = (rad(s["mean_deg"] + s["mean_rate"] * d), rad(s["node_deg"] + s["node_rate"] * d), rad(s["perigee_deg"] + s["perigee_rate"] * d), rad(s["i_deg"]), s["e"], s["a_m"])
    x = m
    for _ in range(12):
        x -= (x - e * math.sin(x) - m) / (1 - e * math.cos(x))
    p = (math.cos(node) * math.cos(w) - math.sin(node) * math.sin(w) * math.cos(i), math.sin(node) * math.cos(w) + math.cos(node) * math.sin(w) * math.cos(i), math.sin(w) * math.sin(i))
    q = (-math.cos(node) * math.sin(w) - math.sin(node) * math.cos(w) * math.cos(i), -math.sin(node) * math.sin(w) + math.cos(node) * math.cos(w) * math.cos(i), math.cos(w) * math.sin(i))
    b, k = math.sqrt(1 - e * e), math.sqrt(GM_EARTH / a) / (1 - e * math.cos(x))
    return (a * (math.cos(x) - e) * np.array(p) + a * b * math.sin(x) * np.array(q), -k * math.sin(x) * np.array(p) + k * b * math.cos(x) * np.array(q))


def ecef(lat, lon, h):
    la, lo = math.radians(lat), math.radians(lon)
    n = WGS84_A / math.sqrt(1 - WGS84_E2 * math.sin(la) ** 2)
    return np.array([(n + h) * math.cos(la) * math.cos(lo), (n + h) * math.cos(la) * math.sin(lo), (n * (1 - WGS84_E2) + h) * math.sin(la)])


def vehicle_state(case, t):
    """Earth-fixed position, and the velocity an inertial observer sees written in the same axes."""
    orbit, pts = case["orbit"], case["paths"][0]["points"]
    if orbit["segments"][0]["t_s"] <= t <= orbit["segments"][-1]["until"]:
        s = [x for x in orbit["segments"] if x["t_s"] <= t][-1]
        r, v = segment_state(s, t)
        th = gmst(datetime.fromisoformat(case["epoch_utc"]).timestamp() + t)
        turn = np.array([[math.cos(th), math.sin(th), 0], [-math.sin(th), math.cos(th), 0], [0, 0, 1]])
        return turn @ r, turn @ v
    if not pts[0]["t_s"] <= t < pts[-1]["t_s"]:
        raise Refused("The vehicle is not flying at this time. Move the playhead to a moment during the flight.")
    i = max(k for k, p in enumerate(pts) if p["t_s"] <= t)
    a, b = pts[i], pts[i + 1]
    f = (t - a["t_s"]) / (b["t_s"] - a["t_s"])
    pa, pb = (ecef(p["lat_deg"], p["lon_deg"], p["alt_m"]) for p in (a, b))
    h = a["alt_m"] + (b["alt_m"] - a["alt_m"]) * f
    mid = pa * (1 - f) + pb * f
    r = mid * (np.linalg.norm(ecef(a["lat_deg"] + (b["lat_deg"] - a["lat_deg"]) * f, a["lon_deg"] + (b["lon_deg"] - a["lon_deg"]) * f, h)) / np.linalg.norm(mid))
    return r, (pb - pa) / (b["t_s"] - a["t_s"]) + np.cross([0, 0, OMEGA_EARTH], r)


@njit(cache=True, nogil=True, error_model="numpy")
def height(x, y, z):
    p = math.sqrt(x * x + y * y)
    la = math.atan2(z, p * (1 - WGS84_E2))
    for _ in range(3):
        n = WGS84_A / math.sqrt(1 - WGS84_E2 * math.sin(la) ** 2)
        la = math.atan2(z + WGS84_E2 * n * math.sin(la), p)
    s, c = math.sin(la), math.cos(la)
    return p * c + z * s - WGS84_A * math.sqrt(1 - WGS84_E2 * s * s)


@njit(cache=True, nogil=True, error_model="numpy")
def slope(y, bc, log_rho, out):
    r2 = y[0] * y[0] + y[1] * y[1] + y[2] * y[2]
    r = math.sqrt(r2)
    g, k, u = -GM_EARTH / (r2 * r), 1.5 * J2 * WGS84_A * WGS84_A / r2, 5 * y[2] * y[2] / r2
    out[0], out[1], out[2] = y[3], y[4], y[5]
    out[3], out[4], out[5] = g * y[0] * (1 + k * (1 - u)), g * y[1] * (1 + k * (1 - u)), g * y[2] * (1 + k * (3 - u))
    h = height(y[0], y[1], y[2])
    if h < TOP:
        q = max(h, 0.0) / STEP_Z
        i = min(int(q), len(log_rho) - 2)
        rho = math.exp(log_rho[i] + (log_rho[i + 1] - log_rho[i]) * (q - i))
        vx, vy, vz = y[3] + OMEGA_EARTH * y[1], y[4] - OMEGA_EARTH * y[0], y[5]
        d = -0.5 * rho * math.sqrt(vx * vx + vy * vy + vz * vz) / bc
        out[3] += d * vx
        out[4] += d * vy
        out[5] += d * vz
    return h


@njit(cache=True, nogil=True, error_model="numpy")
def fall(y0, bc, span, log_rho, keep):
    """Follows one piece. Saves Earth-fixed positions into keep (t, x, y, z). Returns how many, and whether it landed."""
    y, t, n, due = y0.copy(), 0.0, 0, 0.0
    a, b, c, d = np.empty(6), np.empty(6), np.empty(6), np.empty(6)
    h = height(y[0], y[1], y[2])
    while True:
        if (t >= due or t >= span) and n < len(keep) - 1:
            th = OMEGA_EARTH * t
            keep[n] = (t, math.cos(th) * y[0] + math.sin(th) * y[1], -math.sin(th) * y[0] + math.cos(th) * y[1], y[2])
            n += 1
            due = t + (30.0 if h > 130e3 else 10.0)
        if t >= span:
            return n, False
        h = slope(y, bc, log_rho, a)
        rate = math.sqrt(a[3] ** 2 + a[4] ** 2 + a[5] ** 2)
        dt = min(20.0 if h > 200e3 else 8.0 if h > 130e3 else 1.0, span - t, max(0.02, 25.0 / max(rate, 1e-9) * 0.1 + 0.05))
        slope(y + a * dt / 2, bc, log_rho, b)
        slope(y + b * dt / 2, bc, log_rho, c)
        slope(y + c * dt, bc, log_rho, d)
        new = y + (a + 2 * b + 2 * c + d) * dt / 6
        hn = height(new[0], new[1], new[2])
        if hn <= 0:
            f = h / max(h - hn, 1e-9)
            t += dt * f
            y = y + (new - y) * f
            th = OMEGA_EARTH * t
            keep[n] = (t, math.cos(th) * y[0] + math.sin(th) * y[1], -math.sin(th) * y[0] + math.cos(th) * y[1], y[2])
            return n + 1, True
        y, t, h = new, t + dt, hn


def apsides(r, v):
    """Highest and lowest heights of the orbit a piece starts on, above the equatorial radius. No top when it escapes."""
    R = np.linalg.norm(r)
    a = 1 / (2 / R - v @ v / GM_EARTH)
    e = math.sqrt(max(0.0, 1 - np.linalg.norm(np.cross(r, v)) ** 2 / (GM_EARTH * a)))
    return (a * (1 + e) - WGS84_A if a > 0 else None), a * (1 - e) - WGS84_A


def run(q: Request):
    case = json.loads((CASES / f"{q.case}.json").read_text("utf8"))
    if "practice" not in case:
        raise Refused("This flight has a real breakup record, so it has no practice breakup.")
    r, v = vehicle_state(case, q.t_s)
    rng = np.random.default_rng(q.seed)
    way = rng.normal(size=(q.pieces, 3))
    way /= np.linalg.norm(way, axis=1, keepdims=True)
    push = q.push_mps * rng.random(q.pieces) ** 0.5
    bc = np.exp(rng.uniform(math.log(q.light_kg_m2), math.log(q.heavy_kg_m2), q.pieces)) if q.heavy_kg_m2 > q.light_kg_m2 else np.full(q.pieces, q.light_kg_m2)
    way[0], push[0], bc[0] = 0, 0, q.heavy_kg_m2              # the first piece is the heaviest and gets no push
    span, out = q.hours * 3600, []
    for i in range(q.pieces):
        keep = np.empty((int(span / 10) + 8, 4))
        vel = v + way[i] * push[i]
        n, landed = fall(np.concatenate([r, vel]), bc[i], span, LOG_RHO, keep)
        k = keep[:n]
        x, y, z = k[-1, 1:]
        p = math.hypot(x, y)
        la = math.atan2(z, p * (1 - WGS84_E2))
        for _ in range(4):
            la = math.atan2(z + WGS84_E2 * WGS84_A / math.sqrt(1 - WGS84_E2 * math.sin(la) ** 2) * math.sin(la), p)
        top, low = apsides(r, vel)
        out.append(dict(id=i + 1, kg_m2=round(float(bc[i]), 1), push_mps=round(float(push[i]), 1), landed=bool(landed), end_s=round(q.t_s + float(k[-1, 0]), 2), lat_deg=round(math.degrees(la), 4), lon_deg=round(math.degrees(math.atan2(y, x)), 4),
                        apogee_m=None if top is None else round(top), perigee_m=round(low), t=[round(q.t_s + float(a), 2) for a in k[:, 0]], p=[round(float(a)) for a in k[:, 1:].ravel()]))
    down = [p for p in out if p["landed"]]
    return dict(case=q.case, t_s=q.t_s, until_s=q.t_s + span, inputs=q.model_dump(), pieces=out, landed=len(down), aloft=len(out) - len(down), first_landing_s=min((p["end_s"] for p in down), default=None), last_landing_s=max((p["end_s"] for p in down), default=None),
                notes=["This is a practice run. Nothing like it happened on this flight.",
                       "The number of pieces, their push and their mass for their size are your settings, not data about this vehicle.",
                       "The pieces start from the replayed path, which is itself calculated or illustrative where the record gives no position.",
                       "Melting is not worked out. A landing point is for a piece that survives the fall.",
                       "Standard air without wind or solar activity is used. How long pieces stay in orbit depends strongly on the real upper air."])
