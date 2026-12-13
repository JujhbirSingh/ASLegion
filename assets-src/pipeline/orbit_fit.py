"""Orbits for the historical replays, built from published orbit sizes instead of tracked positions.

Between two burns an orbit is a Kepler ellipse whose node and perigee turn at the J2 rate. At a burn the position stays
the same, and the new ellipse takes the published apogee, perigee and inclination. Lengths are metres, angles radians.
"""
import math

import numpy as np

MU, J2, RE, F = 3.986004418e14, 1.08262668e-3, 6378137.0, 1 / 298.257223563
NMI, FT = 1852.0, 0.3048


def gmst(unix):
    d = unix / 86400 + 2440587.5 - 2451545.0
    return math.radians((280.46061837 + 360.98564736629 * d) % 360)


def rates(a, e, i):
    n = math.sqrt(MU / a ** 3)
    k = 1.5 * J2 * (RE / (a * (1 - e * e))) ** 2 * n
    return n * (1 + 0.5 * 1.5 * J2 * (RE / (a * (1 - e * e))) ** 2 * math.sqrt(1 - e * e) * (3 * math.cos(i) ** 2 - 1)), -k * math.cos(i), k * (2 - 2.5 * math.sin(i) ** 2)


def elements(r, v):
    """Classical elements from an inertial state."""
    r, v = np.asarray(r, float), np.asarray(v, float)
    h, R = np.cross(r, v), np.linalg.norm(r)
    ev = np.cross(v, h) / MU - r / R
    e, a = np.linalg.norm(ev), 1 / (2 / R - v @ v / MU)
    i, node = math.acos(h[2] / np.linalg.norm(h)), math.atan2(h[0], -h[1])
    n = np.array([math.cos(node), math.sin(node), 0])
    m = np.cross(h / np.linalg.norm(h), n)
    w = math.atan2(ev @ m, ev @ n)
    nu = math.atan2(r @ m, r @ n) - w
    E = 2 * math.atan2(math.sqrt(1 - e) * math.sin(nu / 2), math.sqrt(1 + e) * math.cos(nu / 2))
    return dict(a=a, e=e, i=i, node=node, w=w, M=E - e * math.sin(E))


def segment(t, el, label, apogee=None, perigee=None, speed=1.0):
    n, dn, dw = rates(el["a"], el["e"], el["i"])
    return dict(t_s=t, a_m=el["a"], e=el["e"], i_deg=math.degrees(el["i"]), node_deg=math.degrees(el["node"]) % 360, perigee_deg=math.degrees(el["w"]) % 360, mean_deg=math.degrees(el["M"]) % 360,
                mean_rate=math.degrees(n) * speed, node_rate=math.degrees(dn), perigee_rate=math.degrees(dw), label=label, apogee_m=apogee, perigee_m=perigee)


def state(s, t):
    """Inertial position and velocity on one segment."""
    d, R = t - s["t_s"], math.radians
    M, node, w, i, e, a = R(s["mean_deg"] + s["mean_rate"] * d), R(s["node_deg"] + s["node_rate"] * d), R(s["perigee_deg"] + s["perigee_rate"] * d), R(s["i_deg"]), s["e"], s["a_m"]
    E = M
    for _ in range(12):
        E -= (E - e * math.sin(E) - M) / (1 - e * math.cos(E))
    x, y, k = a * (math.cos(E) - e), a * math.sqrt(1 - e * e) * math.sin(E), math.sqrt(MU / a) / (1 - e * math.cos(E))
    vx, vy = -k * math.sin(E), k * math.sqrt(1 - e * e) * math.cos(E)
    cw, sw, cn, sn, ci, si = math.cos(w), math.sin(w), math.cos(node), math.sin(node), math.cos(i), math.sin(i)
    P = np.array([cn * cw - sn * sw * ci, sn * cw + cn * sw * ci, sw * si])
    Q = np.array([-cn * sw - sn * cw * ci, -sn * sw + cn * cw * ci, cw * si])
    return P * x + Q * y, P * vx + Q * vy


def burn(r, v, apogee, perigee, inc, rising=None):
    """A state at the same place on an ellipse of the given size and inclination. Sizes are radii."""
    R = np.linalg.norm(r)
    a, e = (apogee + perigee) / 2, (apogee - perigee) / (apogee + perigee)
    R_ = min(max(R, perigee + 1), apogee - 1)                # a published size is rounded, so the place can fall just outside it
    up = r / R
    fpa = math.acos(min(1, math.sqrt(MU * a * (1 - e * e)) / (R_ * math.sqrt(MU * (2 / R_ - 1 / a)))))
    climbing = (r @ v > 0) if rising is None else rising
    fpa = fpa if climbing else -fpa
    east = np.cross([0, 0, 1], up)
    east /= np.linalg.norm(east)
    north = np.cross(up, east)
    s = min(1, max(-1, math.cos(inc) / math.hypot(up[0], up[1])))
    c = math.copysign(math.sqrt(1 - s * s), v @ north)
    speed = math.sqrt(MU * (2 / R_ - 1 / a))
    return up * R_, speed * (math.sin(fpa) * up + math.cos(fpa) * (s * east + c * north))


def ground(r, unix):
    """Latitude, longitude and height above the ellipsoid."""
    th = gmst(unix)
    x, y, z = math.cos(th) * r[0] + math.sin(th) * r[1], -math.sin(th) * r[0] + math.cos(th) * r[1], r[2]
    e2, p = F * (2 - F), math.hypot(x, y)
    la = math.atan2(z, p * (1 - e2))
    for _ in range(6):
        n = RE / math.sqrt(1 - e2 * math.sin(la) ** 2)
        la = math.atan2(z + e2 * n * math.sin(la), p)
    n = RE / math.sqrt(1 - e2 * math.sin(la) ** 2)
    return math.degrees(la), math.degrees(math.atan2(y, x)), p / math.cos(la) - n


def along(r, v, q):
    """How far ahead of r the direction q lies in the plane of the orbit, and how far off the plane. Radians."""
    h = np.cross(r, v)
    h /= np.linalg.norm(h)
    u, q = r / np.linalg.norm(r), q / np.linalg.norm(q)
    return math.atan2(q @ np.cross(h, u), q @ u), math.asin(q @ h)


def inertial(lat, lon, alt, unix):
    la, lo, e2 = math.radians(lat), math.radians(lon) + gmst(unix), F * (2 - F)
    n = RE / math.sqrt(1 - e2 * math.sin(la) ** 2)
    return np.array([(n + alt) * math.cos(la) * math.cos(lo), (n + alt) * math.cos(la) * math.sin(lo), (n * (1 - e2) + alt) * math.sin(la)])
