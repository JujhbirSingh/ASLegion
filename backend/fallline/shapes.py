"""Geometry, mass-property and aerodynamic estimates from a component's outer dimensions.

Normal force and pitching moment: Jorgensen, NASA TR R-474 eqs. 2.12-2.14 (slender-body term plus
viscous crossflow) for angles of attack from 0 to 180 degrees. Crossflow drag against Mach number
is read from fig. 1, against Reynolds number from figs. 2-3, and the finite-length factor from fig. 4.
Axial force: modified Newtonian pressure on the leading face, a base-pressure fit, and turbulent skin
friction (added in the solver because it depends on Reynolds number).
Fins: Barrowman's subsonic normal-force slope and centre of pressure.
These are engineering estimates for clean bodies, not test data for a particular vehicle.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .constants import GAMMA

MACHS = np.array([0, .3, .5, .6, .7, .8, .9, .95, 1.0, 1.1, 1.2, 1.4, 1.7, 2.0, 2.5, 3, 4, 5, 7, 10, 15, 25.0])
ALPHA = np.linspace(0, np.pi, 73)
# Crossflow drag coefficient of a circular cylinder read from TR R-474 fig. 1 (solid and dashed curves)
CDN_M = np.array([0, .2, .4, .5, .6, .7, .8, .85, .9, .95, 1.0, 1.1, 1.2, 1.4, 1.6, 2.0, 2.5, 3, 4, 5, 7])
CDN = np.array([1.2, 1.2, 1.28, 1.36, 1.47, 1.52, 1.50, 1.45, 1.60, 2.10, 1.97, 1.79, 1.68, 1.56, 1.50, 1.41, 1.36, 1.33, 1.29, 1.25, 1.25])
# Same above the critical Reynolds number, fig. 3: about 0.6 for Mn <= 0.35, joining fig. 1 by Mn = 0.5
CDN_SUPER = np.where(CDN_M <= 0.2, 0.60, np.where(CDN_M <= 0.4, 0.65, CDN))
ETA_LD = np.array([1, 2, 5, 10, 20, 40.0])
ETA = np.array([.53, .57, .62, .69, .76, .82])


@dataclass
class Body:
    """A body of revolution as radius against distance forward of the vehicle base."""
    x: np.ndarray
    r: np.ndarray
    nose_drag: float                  # Newtonian forebody factor: CA = factor * Cp_max
    slender: bool
    count: int = 1
    ring: float = 0.0                 # distance of each copy from the centre line

    @property
    def length(self):
        return self.x[-1] - self.x[0]

    @property
    def diameter(self):
        return 2 * self.r.max()


def profile(c, x0=0.0):
    """Radius profile of one component from its base to its tip."""
    L, R = c.length_m, c.diameter_m / 2
    s = np.linspace(0, 1, 41)
    if c.shape == "cone":
        return x0 + s * L, R * (1 - s) + 0.02 * R * s
    if c.shape == "ogive":
        return x0 + s * L, np.maximum(_ogive(s, L, R), 0.02 * R)
    if c.shape == "frustum":
        top = (c.top_diameter_m if c.top_diameter_m is not None else 0.5 * c.diameter_m) / 2
        return x0 + s * L, R + (max(top, 0.01 * R) - R) * s
    if c.nose == "flat":
        return x0 + np.array([0, L]), np.array([R, R])
    Ln = min(c.nose_length_m or (R if c.nose == "hemisphere" else 3 * R), L)
    if c.nose == "cone":
        rn = R * (1 - s)
    elif c.nose == "ogive":
        rn = _ogive(s, Ln, R)
    else:
        rn = R * np.sqrt(np.maximum(1 - s ** 2, 0))
    x = np.concatenate([[0], L - Ln + s * Ln])
    return x0 + x, np.concatenate([[R], np.maximum(rn, 0.02 * R)])


def _ogive(s, L, R):
    rho = (R * R + L * L) / (2 * R)
    return np.sqrt(np.maximum(rho ** 2 - (s * L) ** 2, 0)) + R - rho


def newtonian_factor(x, r):
    """Integral of sin^2(surface angle) over the forward-facing area, divided by the maximum area."""
    dr, dx = -np.diff(r), np.diff(x)
    rm = 0.5 * (r[1:] + r[:-1])
    fwd = dr > 0
    sin2 = np.where(fwd, dr ** 2 / np.maximum(dr ** 2 + dx ** 2, 1e-12), 0)
    return float((np.sum(2 * rm * dr * sin2) + r[-1] ** 2) / r.max() ** 2)


def make_body(x, r, count=1, ring=0.0):
    f = newtonian_factor(x, r)
    return Body(np.asarray(x), np.asarray(r), f, f < 0.35, count, ring)


def cp_max(M):
    """Stagnation pressure coefficient (isentropic below Mach 1, behind a normal shock above)."""
    M = np.maximum(np.asarray(M, float), 0.05)
    g = GAMMA
    iso = (1 + 0.5 * (g - 1) * M ** 2) ** (g / (g - 1))
    with np.errstate(invalid="ignore", divide="ignore"):
        ray = ((g + 1) ** 2 * M ** 2 / (4 * g * M ** 2 - 2 * (g - 1))) ** (g / (g - 1)) * (1 - g + 2 * g * M ** 2) / (g + 1)
    return (np.where(M <= 1, iso, ray) - 1) / (0.5 * g * M ** 2)


def base_drag(M):
    """Base drag coefficient on base area: 0.12 + 0.13 M^2 below Mach 1, 0.25/M above (textbook fit)."""
    M = np.asarray(M, float)
    return np.where(M < 1, 0.12 + 0.13 * M ** 2, 0.25 / np.maximum(M, 1))


def trapz(y, x):
    return float(np.sum(0.5 * (y[1:] + y[:-1]) * np.diff(x)))


def body_grid(b: Body, S, L, xref):
    """CA, CN, Cm, Cmq on (Reynolds regime, MACHS, ALPHA) about xref, with Cmq referred to the same point."""
    d = b.diameter
    A = np.pi * d * d / 4
    Ab = np.pi * b.r[0] ** 2
    At = np.pi * b.r[-1] ** 2
    Ap = trapz(2 * b.r, b.x)
    xc = trapz(2 * b.r * b.x, b.x) / Ap
    V = trapz(np.pi * b.r ** 2, b.x)
    tip = b.x[-1]
    ln = b.length
    eta = np.interp(ln / d, ETA_LD, ETA)
    a = np.where(ALPHA <= np.pi / 2, ALPHA, np.pi - ALPHA)
    fwd = ALPHA <= np.pi / 2
    sn, cs = np.sin(ALPHA), np.cos(ALPHA)
    pot = np.sin(2 * a) * np.cos(a / 2)
    xm = tip - xref                                           # distance aft of the nose tip
    xcn = tip - xc
    M = MACHS[:, None]
    blunt = cp_max(MACHS) * b.nose_drag
    if b.slender:                                             # no pressure drag on slender noses below Mach 0.8
        blunt = blunt * np.clip((MACHS - 0.8) / 0.3, 0, 1)
    rear_face = cp_max(MACHS) * Ab / A                        # flying backwards, the flat base leads
    ca0 = (blunt + base_drag(MACHS) * Ab / A)[:, None]
    ca180 = (rear_face + base_drag(MACHS) * max(At / A, 0.2))[:, None]
    CA = np.where(fwd, ca0 * cs ** 2, -ca180 * cs ** 2) * A / S
    out = np.zeros((2, len(MACHS), len(ALPHA), 4))
    J = trapz(2 * b.r * (b.x - xref) ** 2, b.x)
    for k, table in enumerate((CDN, CDN_SUPER)):
        cdn = np.interp(M * sn, CDN_M, table)
        visc = eta * cdn * Ap / S * sn ** 2
        CN = Ab / S * pot + visc
        slope = np.where(fwd, (V - Ab * (ln - xm)) / (S * L), -(V - Ab * xm) / (S * L))
        Cm = slope * pot + visc * (xm - xcn) / L
        # Pitch damping: crossflow drag linearised in the rate, plus the slender-body base term
        lever = np.where(fwd, b.x[0] - xref, tip - xref)
        Cmq = -4 * eta * cdn * J * sn / (S * L ** 2) - 4 * Ab / S * (lever / L) ** 2 * np.abs(cs)
        out[k, ..., 0], out[k, ..., 1], out[k, ..., 2], out[k, ..., 3] = CA, CN, Cm, Cmq
    return out * b.count


def fin_grid(f, x_root_te, r, S, L, xref):
    """Normal force of a fin set. Barrowman slope, sin*cos to high angles, flat-plate crossflow at 90 degrees."""
    s, cr, ct = f.span_m, f.root_chord_m, f.tip_chord_m
    mid = np.hypot(s, f.sweep_m + (ct - cr) / 2)
    d = 2 * r
    area = 0.5 * (cr + ct) * s
    slope = (1 + r / (s + r)) * 4 * f.count * (s / d) ** 2 / (1 + np.sqrt(1 + (2 * mid / (cr + ct)) ** 2))
    slope *= np.pi * r * r / S
    beta = np.sqrt(np.abs(MACHS ** 2 - 1))
    comp = 1 / np.maximum(beta, 0.6)                          # Prandtl-Glauert/Ackeret trend, capped near Mach 1
    comp[MACHS < 0.3] = 1
    le = x_root_te + cr
    xcp = le - (f.sweep_m / 3 * (cr + 2 * ct) / (cr + ct) + (cr + ct - cr * ct / (cr + ct)) / 6)
    sn, cs = np.sin(ALPHA), np.cos(ALPHA)
    plate = 1.2 * area * f.count / 2 / S * sn ** 2
    CN = (slope * comp)[:, None] * np.abs(sn * cs) + plate
    out = np.zeros((2, len(MACHS), len(ALPHA), 4))
    out[..., 1] = CN
    out[..., 2] = CN * (xcp - xref) / L
    out[..., 3] = -2 * (slope * comp)[:, None] * ((xcp - xref) / L) ** 2
    clp = -slope * f.count ** 0 * ((r + s / 2) / L) ** 2      # roll damping of the same lifting area
    return out, clp, dict(xcp=xcp, slope=float(slope), area=area)


def shell_mass_properties(x, r, mass, cg=None):
    """Centre of mass and inertia of a thin uniform shell with closed ends, about its centre of mass."""
    ds = np.hypot(np.diff(x), np.diff(r))
    rm, xm = 0.5 * (r[1:] + r[:-1]), 0.5 * (x[1:] + x[:-1])
    a = np.concatenate([2 * np.pi * rm * ds, [np.pi * r[0] ** 2, np.pi * r[-1] ** 2]])
    xa = np.concatenate([xm, [x[0], x[-1]]])
    r2 = np.concatenate([rm ** 2, [r[0] ** 2 / 2, r[-1] ** 2 / 2]])
    seg = np.concatenate([np.diff(x) ** 2 / 12, [0, 0]])
    w = a / a.sum() * mass
    xc = float((w * xa).sum() / mass)
    ref = xc if cg is None else cg
    ixx = float((w * r2).sum())
    iyy = float((w * (r2 / 2 + seg + (xa - xc) ** 2)).sum())
    return ref, ixx, iyy
