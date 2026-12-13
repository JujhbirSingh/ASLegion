"""Conversions between geodetic, ECEF, ECI, local north-east-down and body axes."""
from __future__ import annotations

import numpy as np

from .constants import OMEGA_EARTH, WGS84_A, WGS84_E2


def ecef(lat_deg, lon_deg, h, a=WGS84_A, e2=WGS84_E2):
    la, lo = np.radians(lat_deg), np.radians(lon_deg)
    n = a / np.sqrt(1 - e2 * np.sin(la) ** 2)
    return np.array([(n + h) * np.cos(la) * np.cos(lo), (n + h) * np.cos(la) * np.sin(lo),
                     (n * (1 - e2) + h) * np.sin(la)])


def ned_axes(lat_deg, lon_deg):
    """Rows are the north, east and down unit vectors in ECEF."""
    la, lo = np.radians(lat_deg), np.radians(lon_deg)
    sl, cl, so, co = np.sin(la), np.cos(la), np.sin(lo), np.cos(lo)
    return np.array([[-sl * co, -sl * so, cl], [-so, co, 0.0], [-cl * co, -cl * so, -sl]])


def rot_z(angle):
    c, s = np.cos(angle), np.sin(angle)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1.0]])


def body_from_ned(yaw, pitch, roll):
    """3-2-1 Euler angles in degrees to the matrix taking NED components to body components."""
    y, p, r = np.radians([yaw, pitch, roll])
    cy, sy, cp, sp, cr, sr = np.cos(y), np.sin(y), np.cos(p), np.sin(p), np.cos(r), np.sin(r)
    return np.array([[cp * cy, cp * sy, -sp],
                     [sr * sp * cy - cr * sy, sr * sp * sy + cr * cy, sr * cp],
                     [cr * sp * cy + sr * sy, cr * sp * sy - sr * cy, cr * cp]])


def quat_from_matrix(R):
    """Scalar-first unit quaternion of a rotation matrix."""
    t = np.trace(R)
    if t > 0:
        s = 2 * np.sqrt(t + 1)
        q = [s / 4, (R[2, 1] - R[1, 2]) / s, (R[0, 2] - R[2, 0]) / s, (R[1, 0] - R[0, 1]) / s]
    else:
        i = int(np.argmax(np.diag(R)))
        j, k = (i + 1) % 3, (i + 2) % 3
        s = 2 * np.sqrt(max(1 + R[i, i] - R[j, j] - R[k, k], 1e-300))
        q = [0.0] * 4
        q[0] = (R[k, j] - R[j, k]) / s
        q[1 + i] = s / 4
        q[1 + j] = (R[j, i] + R[i, j]) / s
        q[1 + k] = (R[k, i] + R[i, k]) / s
    q = np.array(q)
    return q / np.linalg.norm(q)


def matrix_from_quat(q):
    w, x, y, z = q / np.linalg.norm(q)
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
                     [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
                     [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]])


def initial_state(lat, lon, h, v_ned, euler_deg, rate_dps, t=0.0, wall_k=288.15,
                  omega=OMEGA_EARTH, a=WGS84_A, e2=WGS84_E2, rate_relative_to="earth"):
    """Solver state from an Earth-relative position, velocity, attitude and body rate."""
    Z = rot_z(omega * t)
    r = Z @ ecef(lat, lon, h, a, e2)
    N = ned_axes(lat, lon)
    v = Z @ (N.T @ np.asarray(v_ned, float)) + np.cross([0, 0, omega], r)
    R = Z @ N.T @ body_from_ned(*euler_deg).T
    w = np.radians(np.asarray(rate_dps, float))
    if rate_relative_to == "earth":
        w = w + R.T @ np.array([0, 0, omega])
    return np.concatenate([r, v, quat_from_matrix(R), w, [wall_k, 0.0]])


def direction_ecef(lat, lon, azimuth_deg, elevation_deg):
    az, el = np.radians([azimuth_deg, elevation_deg])
    return ned_axes(lat, lon).T @ np.array([np.cos(el) * np.cos(az), np.cos(el) * np.sin(az), -np.sin(el)])


def great_circle_m(lat1, lon1, lat2, lon2):
    from pyproj import Geod
    return Geod(ellps="WGS84").inv(lon1, lat1, lon2, lat2)[2]
