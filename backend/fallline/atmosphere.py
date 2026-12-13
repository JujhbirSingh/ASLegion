"""Standard atmosphere and the altitude tables the solver reads.

0-86 km: U.S. Standard Atmosphere 1976 defining equations (geopotential layers).
86-800 km: values copied from Table I of the same report, interpolated linearly in
temperature and log-linearly in pressure and density.
Above 800 km the solver uses zero density.

Below the top of a forecast the forecast replaces the standard values (weather.py).
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from .constants import (AVOGADRO, COLLISION_DIAMETER, G0, GAMMA, M0, P0, R_AIR, R_EARTH_USSA,
                        SUTHERLAND_BETA, SUTHERLAND_S)

# Geopotential base heights (m) and molecular-scale temperature gradients (K/m), table 4.
LAYER_H = np.array([0, 11000, 20000, 32000, 47000, 51000, 71000, 84852.0])
LAYER_L = np.array([-6.5, 0, 1.0, 2.8, 0, -2.8, -2.0]) / 1000
T0 = 288.15

# USSA 1976 Table I: geometric altitude km, T (K), T_M (K), P (mb), rho (kg/m3).
UPPER = np.array([
    [86, 186.87, 186.95, 3.7338e-3, 6.958e-6], [88, 186.87, 187.00, 2.6173e-3, 4.875e-6],
    [90, 186.87, 187.21, 1.8359e-3, 3.416e-6], [92, 186.96, 187.64, 1.2887e-3, 2.393e-6],
    [95, 188.42, 189.92, 7.5966e-4, 1.393e-6], [97, 190.40, 192.69, 5.3571e-4, 9.685e-7],
    [100, 195.08, 198.99, 3.2011e-4, 5.604e-7], [103, 202.23, 208.42, 1.9742e-4, 3.300e-7],
    [106, 212.89, 222.09, 1.2454e-4, 1.954e-7], [110, 240.00, 254.93, 7.1042e-5, 9.708e-8],
    [115, 300.00, 325.69, 4.0096e-5, 4.289e-8], [120, 360.00, 397.91, 2.5382e-5, 2.222e-8],
    [125, 417.23, 468.35, 1.7354e-5, 1.291e-8], [130, 469.27, 534.36, 1.2505e-5, 8.152e-9],
    [140, 559.63, 654.94, 7.2028e-6, 3.831e-9], [150, 634.39, 762.35, 4.5422e-6, 2.076e-9],
    [160, 696.29, 858.63, 3.0395e-6, 1.233e-9], [170, 747.57, 945.46, 2.1210e-6, 7.815e-10],
    [180, 790.07, 1024.24, 1.5271e-6, 5.194e-10], [190, 825.31, 1096.07, 1.1266e-6, 3.581e-10],
    [200, 854.56, 1161.85, 8.4736e-7, 2.541e-10], [210, 878.84, 1222.31, 6.4756e-7, 1.846e-10],
    [220, 899.01, 1278.02, 5.0149e-7, 1.367e-10], [230, 915.78, 1329.43, 3.9276e-7, 1.029e-10],
    [240, 929.73, 1376.91, 3.1059e-7, 7.858e-11], [250, 941.33, 1420.80, 2.4767e-7, 6.073e-11],
    [270, 959.04, 1498.80, 1.6083e-7, 3.738e-11], [300, 976.01, 1594.83, 8.7704e-8, 1.916e-11],
    [340, 988.15, 1692.90, 4.1320e-8, 8.503e-12], [400, 995.83, 1804.54, 1.4518e-8, 2.803e-12],
    [500, 999.24, 2019.69, 3.0236e-9, 5.215e-13], [600, 999.85, 2517.10, 8.2130e-10, 1.137e-13],
    [700, 999.97, 3621.27, 3.1908e-10, 3.070e-14], [800, 999.99, 5225.06, 1.7036e-10, 1.136e-14],
])
UPPER_Z = UPPER[:, 0] * 1000
TOP_M = 800_000.0


def geopotential(z):
    return R_EARTH_USSA * z / (R_EARTH_USSA + z)


def standard(z):
    """Kinetic temperature (K), pressure (Pa) and density (kg/m3) at geometric altitude z (m)."""
    z = np.atleast_1d(np.asarray(z, float))
    H = np.minimum(geopotential(z), LAYER_H[-1])
    T = np.empty_like(z)
    p = np.empty_like(z)
    tb, pb = T0, P0
    for i, rate in enumerate(LAYER_L):
        inside = (H >= LAYER_H[i]) if i else np.ones_like(H, bool)
        h = np.minimum(H[inside], LAYER_H[i + 1]) - LAYER_H[i]
        t = tb + rate * h
        T[inside] = t
        p[inside] = pb * ((tb / t) ** (G0 / (R_AIR * rate)) if rate else np.exp(-G0 * h / (R_AIR * tb)))
        dh = LAYER_H[i + 1] - LAYER_H[i]
        t1 = tb + rate * dh
        pb = pb * ((tb / t1) ** (G0 / (R_AIR * rate)) if rate else np.exp(-G0 * dh / (R_AIR * tb)))
        tb = t1
    rho = p / (R_AIR * T)
    up = z > 86_000
    if up.any():
        T[up] = np.interp(z[up], UPPER_Z, UPPER[:, 1])
        p[up] = np.exp(np.interp(z[up], UPPER_Z, np.log(UPPER[:, 3] * 100)))
        rho[up] = np.exp(np.interp(z[up], UPPER_Z, np.log(UPPER[:, 4])))
    return T, p, rho


def speed_of_sound(T):
    """sqrt(gamma R T). Above 86 km this uses the 86 km value, as the report stops defining it there."""
    return np.sqrt(GAMMA * R_AIR * T)


def viscosity(T):
    return SUTHERLAND_BETA * T ** 1.5 / (T + SUTHERLAND_S)


def mean_free_path(T, p):
    """USSA 1976 eq. for mean free path with sigma = 3.65e-10 m and number density p/(kT)."""
    n = AVOGADRO * p / (R_AIR * M0 * T)
    return 1 / (np.sqrt(2) * np.pi * COLLISION_DIAMETER ** 2 * n)


# Table altitudes: fine in the weather layer, coarser above. Uniform segments allow direct indexing.
GRID = np.concatenate([np.arange(-500, 40_000, 250.0), np.arange(40_000, 140_000, 1000.0),
                       np.arange(140_000, 800_001, 10_000.0)])


@dataclass
class Column:
    """One vertical profile on GRID, at one place and time."""
    lat: float
    lon: float
    T: np.ndarray
    p: np.ndarray
    rho: np.ndarray
    u: np.ndarray          # towards east, m/s
    v: np.ndarray          # towards north, m/s
    info: dict = field(default_factory=dict)


def standard_column(lat=0.0, lon=0.0, wind=None) -> Column:
    T, p, rho = standard(GRID)
    zero = np.zeros_like(GRID)
    u, v = wind(GRID) if wind else (zero, zero.copy())
    return Column(lat, lon, T, p, rho, u, v)


LAYERS = [
    {"name": "Troposphere", "from_m": 0, "to_m": 11_000, "note": "Most weather, the strongest winds near its top, and the highest loads on an ascending rocket."},
    {"name": "Stratosphere", "from_m": 11_000, "to_m": 47_000, "note": "Thin, dry air. Forecast winds end in this layer."},
    {"name": "Mesosphere", "from_m": 47_000, "to_m": 86_000, "note": "Falling bodies meet their first strong drag and heating here."},
    {"name": "Thermosphere", "from_m": 86_000, "to_m": 800_000, "note": "Drag is too weak to change a short flight by much."},
]
