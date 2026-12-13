"""Flight checks on staged rockets. Run from the backend folder:  python -m unittest discover -s tests

Reference cases and problems with exact answers are in fallline/verify.py. These tests cover the
bookkeeping between objects, triggers, recovery and limits. They use the bundled sample weather,
so they need no network.
"""
import copy
import json
import math
import sys
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fallline import kernel as K  # noqa: E402
from fallline import air, service, verify  # noqa: E402
from fallline.engine import _tensor  # noqa: E402
from fallline.schema import Scenario, ScenarioProblem  # noqa: E402

DEMO = json.loads((ROOT / "fallline" / "data" / "demo_rocket.json").read_text(encoding="utf8"))


def demo(weather="bundled"):
    d = copy.deepcopy(DEMO)
    d["weather"] = dict(source=weather)
    return d


def part(d, i):
    return d["vehicle"]["components"][i]


def fly(d, rtol=1e-8):
    model, _ = service.prepare(Scenario.model_validate(d))
    return model, model.run(rtol=rtol)


def col(tr, name):
    return np.vstack(tr.d)[:, K.DIAG.index(name)]


def joint(tr, t):
    """States of a track just before and just after time t."""
    i = next(i for i, s in enumerate(tr.t) if abs(s[0] - t) < 1e-9 and i)
    return (tr.y[i - 1][-1], tr.d[i - 1][-1]), (tr.y[i][0], tr.d[i][0])


def single(**extra):
    """A 100 kg body dropped from 10 km."""
    c = dict(id="body", name="Body", type="custom", length_m=2.0, diameter_m=0.5, dry_mass_kg=100.0,
             aero=dict(method="constant", drag_coefficient=0.8), **extra)
    return dict(name="Drop", vehicle=dict(name="Drop", components=[c]),
                launch=dict(mode="state", latitude_deg=30, longitude_deg=-80, altitude_m=10000, speed_mps=0, flight_path_deg=0, course_deg=90, elevation_deg=0),
                weather=dict(source="standard"))


class Bookkeeping(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.d = demo()
        cls.model, cls.run_ = fly(cls.d)

    def test_all_values_finite_and_mass_positive(self):
        for tr in self.run_.tracks:
            self.assertTrue(np.isfinite(np.vstack(tr.y)).all(), tr.id)
            self.assertGreater(col(tr, "mass").min(), 0, tr.id)
            if tr.rotation:
                q = np.linalg.norm(np.vstack(tr.y)[:, 6:10], axis=1)
                self.assertLess(abs(q - 1).max(), 1e-9, tr.id)

    def test_liftoff_mass(self):
        want = sum(c["count"] * (c["dry_mass_kg"] + ((c["motor"] or {}).get("propellant_mass_kg") or 0))
                   for c in Scenario.model_validate(self.d).model_dump()["vehicle"]["components"])
        vehicle = self.run_.tracks[0]
        # The flight starts when thrust exceeds weight, a moment after ignition
        self.assertLess(abs(col(vehicle, "mass")[0] / want - 1), 2e-4)

    def test_landed_mass_is_dry_mass(self):
        dry = {c["id"]: c["dry_mass_kg"] for c in self.d["vehicle"]["components"]}
        for tr in self.run_.tracks[1:]:
            self.assertLess(abs(tr.impact["mass_kg"] - dry[tr.group]), 0.01, tr.id)

    def test_separation_keeps_mass_momentum_and_centre_of_mass(self):
        vehicle = self.run_.tracks[0]
        m = K.DIAG.index("mass")
        times = sorted({tr.t[0][0] for tr in self.run_.tracks[1:]})
        self.assertEqual(len(times), 5)
        for t in times:
            (y0, d0), (y1, d1) = joint(vehicle, t)
            pieces = [(tr.y[0][0], tr.d[0][0]) for tr in self.run_.tracks[1:] if tr.t[0][0] == t] + [(y1, d1)]
            total = sum(d[m] for _, d in pieces)
            # A burning motor loses some grams between the two samples, so compare as fractions
            self.assertLess(abs(total / d0[m] - 1), 1e-6)
            v = sum(d[m] * y[3:6] for y, d in pieces) / total
            x = sum(d[m] * y[:3] for y, d in pieces) / total
            self.assertLess(np.linalg.norm(v - y0[3:6]), 1e-6, f"velocity at {t}")
            self.assertLess(np.linalg.norm(x - y0[:3]), 1e-5, f"position at {t}")

    def test_composite_inertia_is_the_sum_of_the_parts(self):
        for t in (20.0, 60.0, 120.0):
            units = [u for u in self.model.units if t < {"booster": 46, "core-aft": 95}.get(u.c.id, 999)]
            whole = self.run_.rows(units, t)[0]
            cg, total = whole[K.CGX:K.CGZ + 1], np.zeros((3, 3))
            for u in units:
                r = self.run_.rows([u], t)[0]
                s = r[K.CGX:K.CGZ + 1] - cg
                total += _tensor(r) + r[K.MASS] * (s @ s * np.eye(3) - np.outer(s, s))
            self.assertLess(abs(_tensor(whole) - total).max() / total.max(), 1e-9)

    def test_tip_off_keeps_angular_momentum(self):
        d = demo()
        part(d, 0)["separation"].update(speed_mps=0, tip_off_dps=[0, 4, 1])
        _, run = fly(d)
        vehicle = run.tracks[0]
        piece = next(tr for tr in run.tracks if tr.group == part(d, 0)["id"])
        t = piece.t[0][0]
        (y0, _), (y1, d1) = joint(vehicle, t)
        before = [u for u in run.m.units if u.id in vehicle.spans[[i for i, s in enumerate(vehicle.t) if abs(s[0] - t) < 1e-9 and i][0] - 1][2]]
        gone = [u for u in before if u.id == piece.id or u.c.id == piece.group]
        keep = [u for u in before if u not in gone]
        whole, a, b = (run.rows(g, t + 1e-9)[0] for g in (before, gone, keep))
        L = _tensor(whole) @ y0[10:13]
        after = np.zeros(3)
        for r, w in ((a, piece.y[0][0][10:13]), (b, y1[10:13])):
            s = r[K.CGX:K.CGZ + 1] - whole[K.CGX:K.CGZ + 1]
            after += _tensor(r) @ w + r[K.MASS] * np.cross(s, np.cross(y0[10:13], s))
        self.assertLess(np.linalg.norm(after - L) / np.linalg.norm(_tensor(a) @ np.radians([0, 4, 1])), 1e-6)

    def test_breakup_keeps_mass_and_momentum(self):
        d = demo()
        d["vehicle_breakup"] = dict(kind="time", time_s=60)
        part(d, 1)["breakup"] = dict(velocity_body_mps=[0, 8, 3])
        _, run = fly(d)
        m = K.DIAG.index("mass")
        vehicle, parts = run.tracks[0], [tr for tr in run.tracks[1:] if abs(tr.t[0][0] - run.log["breakup"]) < 1e-9]
        self.assertGreater(len(parts), 3)
        total = sum(tr.d[0][0][m] for tr in parts)
        self.assertLess(abs(total / vehicle.d[-1][-1][m] - 1), 1e-6)
        v = sum(tr.d[0][0][m] * tr.y[0][0][3:6] for tr in parts) / total
        self.assertLess(np.linalg.norm(v - vehicle.y[-1][-1][3:6]), 1e-6)


class Triggers(unittest.TestCase):
    def test_parachute_opens_at_height_and_slows_the_fall(self):
        area = 40.0
        _, run = fly(single(parachute=dict(drag_area_m2=area, fill_time_s=2, trigger=dict(kind="altitude", altitude_m=3000, direction="down"))))
        tr = run.tracks[0]
        i = int(np.argmin(abs(np.concatenate(tr.t) - tr.chute_t)))
        self.assertLess(abs(col(tr, "alt_m")[i] - 3000), 0.01)
        body = 0.8 * math.pi * 0.25 ** 2
        want = math.sqrt(2 * 100 * 9.79 / (1.225 * (area + body)))
        self.assertLess(abs(tr.impact["speed_mps"] / want - 1), 0.02)

    def test_altitude_separation(self):
        d = demo()
        part(d, 1)["separation"]["trigger"] = dict(kind="altitude", altitude_m=20000, direction="up")
        _, run = fly(d)
        t = next(v for k, v in run.log.items() if k.startswith("separation:" + part(d, 1)["id"]))
        (_, d0), _ = joint(run.tracks[0], t)
        self.assertLess(abs(d0[K.DIAG.index("alt_m")] - 20000), 0.01)

    def test_limit_is_reported_and_breaks_up_only_when_asked(self):
        d = demo()
        q = 40000.0
        part(d, 0)["limits"] = dict(dynamic_pressure_pa=q)
        _, run = fly(d)
        hit = run.tracks[0].exceeded[0]
        tr = run.tracks[0]
        self.assertLess(abs(np.interp(hit["t_s"], np.concatenate(tr.t), col(tr, "q_pa")) / q - 1), 1e-3)
        self.assertNotEqual(tr.end, "breakup")
        part(d, 0)["breakup"] = dict(on_limit=True)
        _, run = fly(d)
        self.assertEqual(run.tracks[0].end, "breakup")
        self.assertAlmostEqual(run.tracks[0].t_end, hit["t_s"], places=3)
        d["physics"] = dict(limits=False)
        _, run = fly(d)
        self.assertNotEqual(run.tracks[0].end, "breakup")

    def test_fragments_heavier_than_the_part_are_refused(self):
        d = single(breakup=dict(trigger=dict(kind="time", time_s=5), fragments=[dict(count=3, mass_kg=50, area_m2=0.1, drag_coefficient=1)]))
        with self.assertRaises(ScenarioProblem):
            fly(d)

    def test_missing_mass_is_refused(self):
        d = demo()
        part(d, 2)["dry_mass_kg"] = None
        with self.assertRaises(ScenarioProblem):
            fly(d)


class Wind(unittest.TestCase):
    def test_wind_direction(self):
        """Wind from the west carries a falling body east, and the reverse."""
        for deg, sign in ((270, 1), (90, -1)):
            d = single()
            d["weather"] = dict(source="custom", custom=[dict(altitude_m=0, wind_from_deg=deg, wind_mps=20), dict(altitude_m=12000, wind_from_deg=deg, wind_mps=20)])
            calm = fly(single())[1].tracks[0].impact["longitude_deg"]
            self.assertGreater(sign * (fly(d)[1].tracks[0].impact["longitude_deg"] - calm), 0.005)


class Forecast(unittest.TestCase):
    def test_standard_air_is_announced_when_the_forecast_fails(self):
        def fail(*_):
            raise air.WeatherUnavailable("No answer.")
        real, air._forecast = air._forecast, fail
        try:
            d = demo("open_meteo")
            d["launch"]["time_utc"] = "2026-12-14T15:00:00Z"
            out = service.simulate(Scenario.model_validate(d))
        finally:
            air._forecast = real
        self.assertTrue(out["weather"]["fallback"])
        self.assertEqual(out["weather"]["source"], "standard")
        self.assertTrue(any("no wind" in w for w in out["warnings"]))


class Solver(unittest.TestCase):
    def test_reference_problems(self):
        for r in verify.closed_form():
            self.assertTrue(r["pass"] if "pass" in r else r["passed"], r)


if __name__ == "__main__":
    unittest.main()
