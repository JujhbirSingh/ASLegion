"""The stored orbits and the practice breakup."""
import json
import math

import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fallline import practice
from fallline.constants import GM_EARTH, WGS84_A

CASE = {k: json.loads((practice.CASES / f"{k}.json").read_text("utf8")) for k in ("apollo9", "starship15")}


def geo(r):
    p = math.hypot(r[0], r[1])
    return math.degrees(math.atan2(r[2], p * (1 - practice.WGS84_E2))), math.degrees(math.atan2(r[1], r[0]))


class Orbits(unittest.TestCase):
    def test_apollo_meets_its_published_states(self):
        c = CASE["apollo9"]
        lat, lon = geo(practice.vehicle_state(c, 240 * 3600 + 44 * 60 + 10.2)[0])
        self.assertAlmostEqual(lat, 33.52, delta=0.1)
        self.assertAlmostEqual(lon, -99.05, delta=0.1)
        r, v = practice.vehicle_state(c, 674.66)
        self.assertAlmostEqual(np.linalg.norm(v), 25569.78 * 0.3048, delta=1)
        self.assertAlmostEqual(geo(r)[1], -55.1658, delta=0.01)
        turns = sum((x["until"] - x["t_s"]) * (x["mean_rate"] + x["perigee_rate"]) for x in c["orbit"]["segments"]) / 360
        self.assertAlmostEqual(turns - 240.5 / 23.934, 151, delta=0.6)      # the source counts 151 orbits over the turning Earth

    def test_no_large_jump_at_a_burn(self):
        for name, limit in (("apollo9", 25e3), ("starship15", 8e3)):
            segs = CASE[name]["orbit"]["segments"]
            for a, b in zip(segs, segs[1:]):
                gap = practice.segment_state(a, b["t_s"])[0] - practice.segment_state(b, b["t_s"])[0]
                self.assertLess(np.linalg.norm(gap), limit)


class Pieces(unittest.TestCase):
    def test_without_drag_the_orbit_keeps_its_size(self):
        r, v = practice.vehicle_state(CASE["apollo9"], 30 * 3600)
        keep = np.empty((4000, 4))
        n, landed = practice.fall(np.concatenate([r, v]), 1e12, 6 * 3600.0, practice.LOG_RHO, keep)
        self.assertFalse(landed)
        s = [x for x in CASE["apollo9"]["orbit"]["segments"] if x["t_s"] <= 30 * 3600][-1]
        radius = np.linalg.norm(keep[:n, 1:], axis=1)
        self.assertAlmostEqual(radius.min(), s["a_m"] * (1 - s["e"]), delta=15e3)
        self.assertAlmostEqual(radius.max(), s["a_m"] * (1 + s["e"]), delta=15e3)

    def test_free_fall_matches_gravity(self):
        r = np.array([WGS84_A + 20000.0, 0, 0])
        keep = np.empty((1000, 4))
        n, landed = practice.fall(np.concatenate([r, np.cross([0, 0, practice.OMEGA_EARTH], r)]), 1e12, 600.0, practice.LOG_RHO, keep)
        self.assertTrue(landed)
        g = GM_EARTH / (WGS84_A + 1e4) ** 2 * (1 + 1.5 * practice.J2) - practice.OMEGA_EARTH ** 2 * WGS84_A
        self.assertAlmostEqual(keep[n - 1, 0] / math.sqrt(2 * 20000 / g), 1, delta=2e-3)

    def test_a_climb_comes_down_and_an_orbit_stays_up(self):
        run = lambda **k: practice.run(practice.Request(**k))
        self.assertEqual(run(case="starship15", t_s=120, hours=1)["landed"], 40)
        self.assertEqual(run(case="apollo9", t_s=30 * 3600, hours=2, push_mps=20, light_kg_m2=200)["aloft"], 40)
        self.assertEqual(run(case="apollo9", t_s=240 * 3600 + 46 * 60, hours=1)["landed"], 40)

    def test_same_seed_gives_the_same_answer(self):
        q = practice.Request(case="apollo9", t_s=5000, hours=.5)
        self.assertEqual(practice.run(q)["pieces"][7]["p"], practice.run(q)["pieces"][7]["p"])

    def test_refusals(self):
        with self.assertRaises(practice.Refused):
            practice.run(practice.Request(case="apollo9", t_s=900000))
        with self.assertRaises(practice.Refused):
            practice.run(practice.Request(case="columbia", t_s=600))


if __name__ == "__main__":
    unittest.main()
