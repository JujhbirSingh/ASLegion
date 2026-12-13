"""Turns what is known about a motor into thrust and mass flow against time.

Thrust is stored as a vacuum value with an exit area, so the solver applies
T = T_vac - p_air * Ae. Only one independent description is used for each quantity; other
entries are compared with it and reported, never added.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from .constants import G0, P0
from .schema import Motor


@dataclass
class Burn:
    t: np.ndarray                    # s after ignition
    f_vac: np.ndarray                # N
    mdot: np.ndarray                 # kg/s
    exit_area: float
    propellant: float                # kg available
    isp_vac: float = 0.0
    notes: list[str] = field(default_factory=list)
    burned: np.ndarray = None        # kg used at each node

    def __post_init__(self):
        dm = 0.5 * (self.mdot[1:] + self.mdot[:-1]) * np.diff(self.t)
        self.burned = np.concatenate([[0], np.cumsum(dm)])

    @property
    def duration(self):
        return float(self.t[-1])

    def used(self, dt):
        """Propellant used dt seconds after ignition (exact integral of the piecewise-linear flow)."""
        dt = np.clip(dt, 0, self.duration)
        i = np.clip(np.searchsorted(self.t, dt, "right") - 1, 0, len(self.t) - 2)
        h = dt - self.t[i]
        k = np.diff(self.mdot)[i] / np.diff(self.t)[i]
        return self.burned[i] + self.mdot[i] * h + 0.5 * k * h * h


def _area(y, x):
    return float(np.sum(0.5 * (y[1:] + y[:-1]) * np.diff(x)))


def _curve(points, what):
    a = np.asarray(points, float)
    if len(a) < 2 or np.any(np.diff(a[:, 0]) <= 0) or a[0, 0] < 0:
        raise ValueError(f"{what} needs at least two points with increasing times.")
    if np.any(a[:, 1] < 0) or a[:, 1].max() <= 0:
        raise ValueError(f"{what} needs values of zero or more, with at least one above zero.")
    if a[0, 0] > 0:
        a = np.vstack([[0, a[0, 1]], a])
    return a


def _steady(m: Motor):
    tb, md, mp = m.burn_duration_s, m.mass_flow_kg_s, m.propellant_mass_kg
    if md is None:
        if not (tb and mp):
            raise ValueError("Enter two of propellant mass, burn duration and mass flow.")
        md = mp / tb
    elif tb is None:
        if not mp:
            raise ValueError("Enter two of propellant mass, burn duration and mass flow.")
        tb = mp / md
    return np.array([0.0, tb]), np.array([md, md])


def _flow(m: Motor):
    if m.mass_flow_curve:
        f = _curve(m.mass_flow_curve, "The mass-flow curve")
        return f[:, 0], f[:, 1]
    return _steady(m)


def build(m: Motor) -> Burn:
    """Raises ValueError with a sentence for the user when the data are not enough."""
    notes = []
    ae = m.exit_area_m2 or 0.0
    pref = 0.0 if m.reference == "vacuum" else P0
    mp = m.propellant_mass_kg
    if m.method == "unknown":
        raise ValueError("the burn is unknown. Enter a thrust curve, specific impulse, engine data, or measurements "
                         "taken before and after the burn, or remove the motor.")
    if m.method == "observed":
        raise ValueError("the burn has to be estimated from its measurements first.")
    if not ae:
        notes.append("Nozzle exit area is unknown, so thrust does not change with air pressure.")
    if m.method == "thrust_curve":
        if not m.thrust_curve:
            raise ValueError("enter the thrust curve.")
        c = _curve(m.thrust_curve, "The thrust curve")
        t, ref = c[:, 0], c[:, 1]
        if m.mass_flow_curve:
            f = _curve(m.mass_flow_curve, "The mass-flow curve")
            t = np.union1d(t, f[:, 0])
            t = t[t <= min(c[-1, 0], f[-1, 0]) + 1e-9]
            ref = np.interp(t, c[:, 0], c[:, 1])
            mdot = np.interp(t, f[:, 0], f[:, 1])
            if m.isp_s:
                implied = _area(ref, t) / (_area(mdot, t) * G0)
                if abs(implied / m.isp_s - 1) > 0.02:
                    notes.append(f"The two curves imply {implied:.0f} s of specific impulse, not the {m.isp_s:.0f} s entered. The curves are used.")
        elif m.isp_s:
            mdot = ref / (m.isp_s * G0)
        elif mp:
            mdot = ref * mp / _area(ref, t)
            notes.append(f"Mass flow follows the thrust curve and uses all the propellant, which implies {_area(ref, t) / (mp * G0):.0f} s of specific impulse.")
        else:
            raise ValueError("enter the propellant mass, the specific impulse or a mass-flow curve with the thrust curve.")
    elif m.method == "isp":
        if not m.isp_s:
            raise ValueError("enter the specific impulse.")
        t, mdot = _flow(m)
        ref = m.isp_s * G0 * mdot
    else:
        ve, pe = m.exhaust_velocity_mps, m.exit_pressure_pa
        if not ve:
            raise ValueError("enter the exhaust velocity.")
        t, mdot = _flow(m)
        ref = mdot * ve + (pe or 0.0) * ae
        pref = 0.0
        if pe is None or not ae:
            notes.append("Exit pressure or area is unknown, so only the momentum part of thrust is used.")
            ae = 0.0
    if m.method != "thrust_curve" and m.thrust_curve:
        notes.append("A thrust curve is also stored but is not used with this method.")
    f_vac = np.where(ref > 0, ref + pref * ae, 0.0)
    b = Burn(t, f_vac, mdot, ae, mp or 0.0)
    total = float(b.burned[-1])
    if not mp:
        b.propellant = total
        notes.append(f"Propellant mass was not given; the burn uses {total:,.0f} kg.")
    elif total > mp * 1.0005:
        lo, hi = 0.0, b.duration                        # the tank runs dry before the curve ends
        for _ in range(60):
            mid = 0.5 * (lo + hi)
            lo, hi = (mid, hi) if b.used(mid) < mp else (lo, mid)
        cut = np.append(t[t < hi - 1e-9], hi)
        notes.append(f"The burn stops after {hi:.1f} s because the propellant is used up before the curve ends.")
        b = Burn(cut, np.interp(cut, t, f_vac), np.interp(cut, t, mdot), ae, mp)
    elif total < mp * 0.9995:
        notes.append(f"{mp - total:,.0f} kg of propellant is left when the burn ends and stays on board.")
    b.notes = notes
    b.isp_vac = _area(b.f_vac, b.t) / (float(b.burned[-1]) * G0)
    if b.isp_vac > 480:
        notes.append(f"The implied specific impulse of {b.isp_vac:.0f} s is above that of common chemical propellants. Check the masses and thrust.")
    return b


def mean_burn(m: Motor, thrust: float) -> Burn:
    """Constant thrust and flow for a burn known only from measurements either side of it."""
    o = m.observed
    used = o.mass_before_kg - o.mass_after_kg
    t = np.array([0.0, o.duration_s])
    ae = m.exit_area_m2 or 0.0
    b = Burn(t, np.full(2, thrust), np.full(2, used / o.duration_s), ae, max(m.propellant_mass_kg or 0.0, used))
    b.isp_vac = thrust * o.duration_s / (used * G0)
    return b
