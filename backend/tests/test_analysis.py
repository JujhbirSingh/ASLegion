"""Checks on readiness, landing grids, weather, imports and orbit data. No network is needed:
forecast fields and web answers are made up here, and marked as such.
Run from the backend folder:  python -m unittest discover -s tests
"""
import copy
import io
import json
import math
import sys
import tempfile
import time
import unittest
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

import numpy as np
from scipy.integrate import solve_ivp

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fallline import designs, gfs, orbits, planner, readiness, rocketpy_check, service, uncertainty  # noqa: E402
from fallline import kernel as K  # noqa: E402
from fallline.atmosphere import standard  # noqa: E402
from fallline.constants import GM_EARTH, OMEGA_EARTH, WGS84_A  # noqa: E402
from fallline.geo import ecef, great_circle_m  # noqa: E402
from fallline.schema import Scenario, ScenarioProblem  # noqa: E402

SMALL = json.loads((ROOT / "fallline" / "data" / "small_rocket.json").read_text(encoding="utf8"))


def small(**launch):
    d = copy.deepcopy(SMALL)
    d["weather"] = dict(source="standard")
    d["launch"].update(launch)
    return d


def one_stage(thrust=3000.0, dry=20.0, prop=10.0, burn=5.0, **launch):
    return dict(name="One stage", vehicle=dict(name="One stage", components=[dict(
        id="body", name="Body", type="core", length_m=2.0, diameter_m=0.15, dry_mass_kg=dry, nose="ogive", nose_length_m=0.5,
        fins=dict(count=4, root_chord_m=0.25, tip_chord_m=0.12, span_m=0.2, sweep_m=0.1),
        motor=dict(method="thrust_curve", propellant_mass_kg=prop, thrust_curve=[[0, thrust], [burn, thrust]], ignition=dict(kind="time", time_s=0)))]),
        launch=dict(latitude_deg=0, longitude_deg=0, altitude_m=0, elevation_deg=85, rail_length_m=5) | launch, weather=dict(source="standard"))


def model_of(d):
    return service.prepare(Scenario.model_validate(d))[0]


class Readiness(unittest.TestCase):
    def test_thrust_to_weight_by_hand(self):
        """3,000 N on 30 kg at the equator, where WGS 84 normal gravity is 9.7803 m/s²."""
        r = readiness.report(Scenario.model_validate(one_stage()))
        self.assertAlmostEqual(r["figures"]["twr"], 3000 / (30 * 9.7803253359), delta=0.01)
        self.assertAlmostEqual(readiness.gravity(90, 0), 9.8321849, places=5)
        self.assertAlmostEqual(readiness.gravity(45, 0) - readiness.gravity(45, 1000), 0.003085, delta=5e-6)

    def test_no_go_when_weight_wins(self):
        r = readiness.report(Scenario.model_validate(one_stage(thrust=250)))
        c = next(c for c in r["checks"] if c["key"] == "twr")
        self.assertEqual((r["verdict"], c["state"]), ("no_go", "no_go"))
        self.assertIn("No-go under entered assumptions", c["text"])
        self.assertLess(r["figures"]["twr"], 1)

    def test_thin_margin_is_a_caution(self):
        r = readiness.report(Scenario.model_validate(one_stage(thrust=330, burn=40, prop=10)))
        self.assertEqual(next(c for c in r["checks"] if c["key"] == "twr")["state"], "caution")

    def test_fixes_change_nothing_by_themselves(self):
        sc = Scenario.model_validate(one_stage(thrust=250))
        before = sc.model_dump_json()
        out = readiness.fixes(sc)
        self.assertEqual(sc.model_dump_json(), before)
        self.assertTrue(out["fixes"])
        for f in out["fixes"]:
            self.assertAlmostEqual(f["after"]["twr"], 1.5, delta=0.02)
            self.assertTrue(f["changes"])
            again = readiness.report(Scenario.model_validate(f["scenario"]))
            self.assertAlmostEqual(again["figures"]["twr"], f["after"]["twr"], places=6)

    def test_target_is_only_checked_when_given(self):
        d = one_stage()
        self.assertFalse([c for c in readiness.report(Scenario.model_validate(d))["checks"] if c["key"] == "altitude"])
        d["targets"] = dict(altitude_m=1e6)
        self.assertEqual(next(c for c in readiness.report(Scenario.model_validate(d))["checks"] if c["key"] == "altitude")["state"], "no_go")


class Engines(unittest.TestCase):
    def test_rocketpy_agrees_on_powered_flight(self):
        m = model_of(small())
        r = rocketpy_check.compare(m.sc, m)
        self.assertTrue(r["available"], r)
        for row in r["rows"][:3]:
            self.assertLess(abs(row["difference"]), 0.01 * row["ours"], row)

    def test_rocketpy_refuses_what_it_cannot_fly(self):
        d = small()
        d["steering"] = dict(mode="hold")
        m = model_of(d)
        self.assertFalse(rocketpy_check.compare(m.sc, m)["available"])

    def test_falling_body_matches_scipy(self):
        """The same point mass with drag, integrated separately with solve_ivp in inertial axes."""
        m0, S, cd, h0, v0 = 120.0, math.pi * 0.25 ** 2, 0.9, 30_000.0, 800.0
        d = dict(name="Drop", vehicle=dict(name="Drop", components=[dict(id="body", name="Body", type="custom", length_m=2.0, diameter_m=0.5, dry_mass_kg=m0,
                 aero=dict(method="constant", drag_coefficient=cd))]), physics=dict(rotation=False, j2=False, heating=False),
                 launch=dict(mode="state", latitude_deg=0, longitude_deg=0, altitude_m=h0, speed_mps=v0, flight_path_deg=0, course_deg=90, elevation_deg=0), weather=dict(source="standard"))
        ours = model_of(d).run(rtol=1e-9).tracks[0].impact
        # On the equator the motion stays in one plane, so height is radius minus the equatorial radius.
        r0 = np.array([WGS84_A + h0, 0.0])

        def f(t, y):
            r, v = y[:2], y[2:]
            R = np.hypot(*r)
            air = OMEGA_EARTH * np.array([-r[1], r[0]])
            rel = v - air
            rho = standard(np.array([R - WGS84_A]))[2][0]
            return np.r_[v, -GM_EARTH / R ** 3 * r - 0.5 * rho * np.hypot(*rel) * cd * S / m0 * rel]
        ground = lambda t, y: np.hypot(*y[:2]) - WGS84_A
        ground.terminal = True
        s = solve_ivp(f, (0, 2000), np.r_[r0, 0, v0 + OMEGA_EARTH * r0[0]], events=ground, rtol=1e-10, atol=1e-6)
        x, y = s.y_events[0][0][:2]
        lon = math.degrees(math.atan2(y, x) - OMEGA_EARTH * s.t_events[0][0])
        self.assertAlmostEqual(ours["t_s"], s.t_events[0][0], delta=0.05)
        self.assertLess(abs(ours["longitude_deg"] - lon) * 111_320, 25)


class LandingGrid(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        d = small()
        d["uncertainty"] = dict(runs=60, until_stable=False)
        cls.model = model_of(d)
        cls.out = uncertainty.ensemble(cls.model)

    def test_cells_hold_exactly_the_simulated_landings(self):
        self.assertTrue(self.out["groups"])
        for g in self.out["groups"]:
            cells = g["grid"]["cells"]
            self.assertEqual(sum(c["n"] for c in cells), len(g["points"]))
            self.assertAlmostEqual(sum(c["share"] for c in cells), 1, places=9)
            for la, lo in (p[:2] for p in g["points"]):
                inside = [c for c in cells if min(q[0] for q in c["ring"]) - 1e-5 <= la <= max(q[0] for q in c["ring"]) + 1e-5 and min(q[1] for q in c["ring"]) - 1e-5 <= lo <= max(q[1] for q in c["ring"]) + 1e-5]
                self.assertTrue(inside)

    def test_wider_inputs_widen_the_area(self):
        d = small()
        d["uncertainty"] = dict(runs=60, until_stable=False, inputs=[dict(key="wind", spread=12.0), dict(key="elevation", spread=2.0)])
        wide = uncertainty.ensemble(model_of(d))
        a = {g["id"]: g["spread_km"]["major"] for g in self.out["groups"]}
        b = {g["id"]: g["spread_km"]["major"] for g in wide["groups"]}
        for k in a:
            self.assertGreater(b[k], 1.5 * a[k])

    def test_first_runs_keep_their_paths(self):
        runs = {p["run"] for p in self.out["paths"]}
        self.assertEqual(len(runs), 50)
        self.assertFalse(self.out["stable"])


def made_up(cycle=datetime(2026, 1, 1, tzinfo=timezone.utc), lead=0, wind=10.0, missing=()):
    """A made-up forecast hour: standard air, a west wind growing with height, and one storm cell at 10 N, 20 E."""
    s = gfs.Snapshot(cycle, lead, datetime.now(timezone.utc), "test", {})
    p = np.array(gfs.LEVELS) * 100.0
    z = np.linspace(-400, 60_000, 4000)
    T, P, _ = standard(z)
    h = np.interp(np.log(p), np.log(P[::-1]), z[::-1])
    gp = gfs.R_GEO * h / (gfs.R_GEO + h)
    full = lambda v: np.broadcast_to(np.asarray(v)[:, None, None], (len(p), gfs.NJ, gfs.NI))
    for k, v in (("height", gp), ("temp", np.interp(h, z, T)), ("u", wind + h / 1000), ("v", 0 * h)):
        _, sc, o = gfs.PROFILE[k]
        s.raw[k] = gfs._pack(full(v), sc, o)
    flat = dict(gust=wind * 1.5, wind10_u=wind, wind10_v=0, temp2m=288.15, pressure=101325, terrain=0, cloud=40, rain=0, visibility=20000, cape=100, reflectivity=-20)
    for k, v in flat.items():
        if k not in missing:
            _, _, sc, o, *_ = gfs.SURFACE[k]
            a = np.full((gfs.NJ, gfs.NI), float(v))
            if k == "reflectivity":
                a[80, 20] = 45
            s.raw[k] = gfs._pack(a, sc, o)
    return s


class Weather(unittest.TestCase):
    def test_profile_keeps_direction_height_and_air(self):
        s = made_up()
        lv = gfs.levels_at(s, 5.5, 200.25)
        i = int(np.searchsorted(lv["altitude_m"], 10_000))
        self.assertTrue(np.all(np.diff(lv["altitude_m"]) > 0))
        self.assertAlmostEqual(lv["wind_u_mps"][i], 10 + lv["altitude_m"][i] / 1000, delta=0.05)
        T, p, _ = standard(lv["altitude_m"][2:])
        self.assertLess(np.abs(lv["pressure_pa"][2:] / p - 1).max(), 0.002)
        self.assertLess(np.abs(lv["temperature_k"][2:] - T).max(), 0.1)

    def test_storm_distance(self):
        d, known = gfs.storm_distance_km(made_up(), 10, 23, 35)
        self.assertTrue(known)
        self.assertAlmostEqual(d, 3 * 111.19 * math.cos(math.radians(10)), delta=1)
        self.assertEqual(gfs.storm_distance_km(made_up(), -40, 23, 35), (None, True))

    def test_ratings_name_the_limit(self):
        q = planner.PlanRequest(latitude_deg=10, longitude_deg=60, start_utc="2026-01-01T00:00Z", end_utc="2026-01-01T06:00Z", limits=dict(surface_wind_mps=15, cloud_percent=80))
        calm, windy = made_up(wind=5), made_up(wind=20, lead=3)
        with mock.patch.object(gfs, "snapshot", side_effect=lambda t: calm if t.hour == 0 else windy):
            a, b = (planner.period(q, datetime(2026, 1, 1, h, tzinfo=timezone.utc)) for h in (0, 3))
        self.assertEqual((a["rating"], b["rating"]), ("favourable", "no_go"))
        self.assertEqual([c["label"] for c in b["checks"] if c["state"] == "exceeded"], ["Wind at the pad"])
        self.assertEqual(planner.explain_changes([a, b])[1]["change"], ["Wind at the pad"])

    def test_flight_and_limits_describe_one_place(self):
        q = dict(start_utc="2026-01-01T00:00Z", end_utc="2026-01-01T06:00Z", scenario=small(latitude_deg=10, longitude_deg=60))
        planner.PlanRequest(latitude_deg=10, longitude_deg=60, **q)
        with self.assertRaises(ValueError):
            planner.PlanRequest(latitude_deg=34, longitude_deg=-101, **q)

    def test_missing_field_is_not_a_pass(self):
        q = planner.PlanRequest(latitude_deg=10, longitude_deg=60, start_utc="2026-01-01T00:00Z", end_utc="2026-01-01T06:00Z", limits=dict(visibility_m=5000))
        with mock.patch.object(gfs, "snapshot", return_value=made_up(missing=("visibility",))):
            p = planner.period(q, datetime(2026, 1, 1, tzinfo=timezone.utc))
        self.assertEqual((p["checks"][0]["state"], p["rating"]), ("unknown", "caution"))

    def test_forecast_moves_the_landing_and_outage_is_announced(self):
        d = small(time_utc="2026-01-01T00:00:00Z")
        d["weather"] = dict(source="noaa_gfs", along_path=False)
        with mock.patch.object(gfs, "snapshot", return_value=made_up(wind=15)):
            windy = service.simulate(Scenario.model_validate(d))
        with mock.patch.object(gfs, "snapshot", side_effect=gfs.ForecastUnavailable("No answer.")):
            none = service.simulate(Scenario.model_validate(d))
        self.assertEqual(windy["weather"]["source"], "noaa_gfs")
        self.assertEqual((none["weather"]["source"], none["weather"]["fallback"]), ("standard", True))
        a, b = (next(t["impact"] for t in r["tracks"] if t["id"] == "booster") for r in (windy, none))
        self.assertGreater(great_circle_m(a["latitude_deg"], a["longitude_deg"], b["latitude_deg"], b["longitude_deg"]), 100)


ORK = """<?xml version='1.0'?><openrocket version="1.8"><rocket><name>Test rocket</name><subcomponents><stage><name>Sustainer</name><subcomponents>
<nosecone><name>Nose</name><material type="bulk" density="1000">Plastic</material><length>0.3</length><thickness>0.002</thickness><shape>ogive</shape><aftradius>auto 0.05</aftradius></nosecone>
<bodytube><name>Tube</name><material type="bulk" density="700">Card</material><length>1.0</length><thickness>0.001</thickness><radius>0.05</radius><motormount><motor><manufacturer>X</manufacturer><designation>M1</designation></motor></motormount>
<subcomponents><trapezoidfinset><name>Fins</name><fincount>3</fincount><material density="600">Ply</material><thickness>0.003</thickness><rootchord>0.1</rootchord><tipchord>0.05</tipchord><sweeplength>0.05</sweeplength><height>0.08</height><axialoffset method="bottom">0.0</axialoffset></trapezoidfinset>
<masscomponent><name>Ballast</name><mass>0.5</mass></masscomponent></subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>"""


class Designs(unittest.TestCase):
    def test_openrocket_file(self):
        b = io.BytesIO()
        with zipfile.ZipFile(b, "w") as z:
            z.writestr("rocket.ork", ORK)
        r = designs.read_ork(b.getvalue())
        tube, nose = r["components"]
        self.assertEqual((tube["name"], nose["type"], tube["fins"]["count"]), ("Tube", "nose", 3))
        hand = 700 * math.pi * (0.05 ** 2 - 0.049 ** 2) * 1.0 + 3 * 600 * 0.003 * 0.5 * 0.15 * 0.08 + 0.5
        self.assertAlmostEqual(tube["dry_mass_kg"], hand, places=5)
        self.assertEqual(tube["motor"]["method"], "unknown")
        Scenario.model_validate(dict(name="x", vehicle=dict(name="x", components=r["components"]), launch=dict(latitude_deg=0, longitude_deg=0)))

    def test_other_files_are_refused(self):
        for bad in (b"hello", b"PK\x03\x04broken", b"<?xml version='1.0'?><!DOCTYPE a [<!ENTITY b 'c'>]><openrocket/>"):
            with self.assertRaises(ScenarioProblem):
                designs.read_ork(bad)


class Orbits(unittest.TestCase):
    def test_cache_is_reused_then_marked_when_the_source_fails(self):
        calls = []

        def answer(url, **k):
            calls.append(url)
            if len(calls) > 1:
                raise orbits.requests.ConnectionError()
            return mock.Mock(status_code=200, json=lambda: [dict(NORAD_CAT_ID=1)])
        with tempfile.TemporaryDirectory() as d, mock.patch.object(orbits, "CACHE", Path(d)), mock.patch.object(orbits.requests, "get", answer), mock.patch.dict(orbits._failed, clear=True):
            a = orbits.group("stations")
            orbits.group("stations")
            self.assertEqual((len(calls), a["problem"]), (1, None))
            p = Path(d) / "gp-stations.json"
            old = json.loads(p.read_text()) | dict(fetched=time.time() - 3 * 3600)
            p.write_text(json.dumps(old))
            b = orbits.group("stations")
            orbits.group("stations")
            self.assertEqual(len(calls), 2)                     # a failure is not retried at once
            self.assertEqual(b["records"], a["records"])
            self.assertIn("could not be reached", b["problem"])


if __name__ == "__main__":
    unittest.main()
