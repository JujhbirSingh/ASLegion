"""Prepares scenarios, runs them, and keeps track of long uncertainty jobs."""
from __future__ import annotations

import itertools
import threading
from collections import OrderedDict

import numpy as np

from . import air, results
from .engine import Model
from .geo import great_circle_m
from .schema import Scenario, ScenarioProblem
from .uncertainty import apply_fit, available_inputs, compare, ensemble, fit, solve_observed

RECORD_RTOL = 1e-7
_lock = threading.Lock()
_observed: OrderedDict[str, tuple] = OrderedDict()


def _solve_burns(sc: Scenario, columns):
    if not any(c.motor and c.motor.method == "observed" for c in sc.vehicle.components):
        return {}, []
    key = sc.model_dump_json(exclude={"uncertainty", "observations", "fit", "name", "notes", "mode"}) + repr(columns[0].info.get("fetched_at_utc"))
    with _lock:
        if key in _observed:
            return _observed[key]
    out = solve_observed(sc, columns)
    with _lock:
        _observed[key] = out
        while len(_observed) > 8:
            _observed.popitem(last=False)
    return out


def prepare(sc: Scenario):
    """Model with air along the path. The path is first flown through the launch column alone."""
    first = air.launch_column(sc)
    burns, observed = _solve_burns(sc, [first])
    model = Model(sc, [first], burns)
    if first.info["source"] in ("open_meteo", "noaa_gfs") and sc.weather.along_path:
        hits = [(t.impact["latitude_deg"], t.impact["longitude_deg"]) for t in model.run(record=False, rtol=1e-5).tracks
                if t.impact and t.kind != "fragment"]
        columns = air.path_columns(sc, first, hits)
        if len(columns) > 1:
            model = Model(sc, columns, burns)
    return model, observed


def simulate(sc: Scenario):
    model, observed = prepare(sc)
    run = model.run(rtol=RECORD_RTOL)
    still = None
    if sc.physics.wind and sc.physics.aerodynamics and any(np.any(c.u) or np.any(c.v) for c in model.columns):
        still = _variant(sc, model, wind=False).run(rtol=RECORD_RTOL)
    out = results.build(sc, model, run, still, observed, compare(run, sc))
    out["uncertain_inputs"] = available_inputs(sc, model.columns)
    return out


def _variant(sc, model, **physics):
    s = sc.model_copy(update={"physics": sc.physics.model_copy(update=physics)})
    return Model(s, model.columns, model.burns)


SWITCHES = [
    ("wind", "Wind", "Landing points ignore drift. Use it to see how much the weather matters."),
    ("aerodynamics", "Air forces", "No drag, lift or air moments. Every object follows a vacuum arc."),
    ("rotation", "Rotation", "Objects become points with the drag of nose-first flight. No tumbling, lift or attitude."),
    ("earth_rotation", "Earth's rotation", "No Coriolis effect and no eastward start speed. Long flights land in a different place."),
    ("j2", "Earth's flattening in gravity", "Gravity becomes a plain central field."),
    ("variable_mass", "Changing inertia and nozzle flow in rotation", "Mass still falls, but the extra rotation terms of a burning motor are dropped."),
    ("limits", "Load limits", "Objects never break at a limit you entered."),
    ("heating", "Nose heating", "No heat flux or wall temperature. The path stays the same unless a temperature limit is entered."),
]


def checks(sc: Scenario):
    """Landing points at tighter tolerances and with each part of the physics switched off."""
    model, _ = prepare(sc)

    def hits(m, rtol):
        r = m.run(record=False, rtol=rtol)
        return {t.id: t.impact for t in r.tracks if t.impact}, r
    tight, ref = hits(model, 1e-10)
    rows = []
    for rtol in (1e-5, 1e-6, 1e-7, 1e-8, 1e-9):
        h, r = hits(model, rtol)
        rows.append(dict(rtol=rtol, steps=r.steps, shift_m={k: _gap(h.get(k), v) for k, v in tight.items()}))
    base, _ = hits(model, RECORD_RTOL)
    effects = []
    for key, label, note in SWITCHES:
        row = dict(key=key, label=label, note=note, on=getattr(sc.physics, key), shift_m=None, error=None)
        if row["on"]:
            try:
                h, _ = hits(_variant(sc, model, **{key: False}), RECORD_RTOL)
                row["shift_m"] = {k: _gap(h.get(k), v) for k, v in base.items()}
            except ScenarioProblem as e:
                row["error"] = str(e)
        effects.append(row)
    names = {t.id: t.label for t in ref.tracks}
    return dict(tolerances=rows, reference_rtol=1e-10, used_rtol=RECORD_RTOL, effects=effects, tracks=[dict(id=k, label=names[k]) for k in tight])


def _gap(a, b):
    if not a or not b:
        return None
    return float(great_circle_m(a["latitude_deg"], a["longitude_deg"], b["latitude_deg"], b["longitude_deg"]))


def run_fit(sc: Scenario):
    model, _ = prepare(sc)
    r = fit(model)
    return {**r, **apply_fit(sc, r)}


# ---- uncertainty jobs -----------------------------------------------------------------------------

class Job:
    def __init__(self, sc: Scenario):
        self.sc, self.done, self.total = sc, 0, sc.uncertainty.runs
        self.status, self.result, self.error, self.problems = "running", None, None, []
        self.version = 0
        self.stop = threading.Event()
        threading.Thread(target=self._work, daemon=True).start()

    def _work(self):
        try:
            model, _ = prepare(self.sc)
            model.run(record=False)                     # fills the shared aerodynamic grids before threads start
            self.result = ensemble(model, self._step, self.stop.is_set, self._partial)
            self.version += 1
            self.status = "done"
        except ScenarioProblem as e:
            self.status, self.error, self.problems = "failed", str(e), e.problems
        except Exception as e:
            self.status = "cancelled" if self.stop.is_set() else "failed"
            self.error = None if self.stop.is_set() else f"The runs stopped early: {e}"

    def _step(self, done, total):
        self.done, self.total = done, total

    def _partial(self, result):
        self.result = result
        self.version += 1

    def json(self, have=-1):
        """`have` is the version the browser already holds, so unchanged results are not sent again."""
        return dict(status=self.status, done=self.done, total=self.total, version=self.version, result=self.result if self.version != have else None, error=self.error,
                    fields=[dict(field=f, message=m) for f, m in self.problems])


_jobs: OrderedDict[str, Job] = OrderedDict()
_ids = itertools.count(1)


def start_job(sc: Scenario) -> str:
    """Only one ensemble runs at a time. A new one replaces the old one."""
    with _lock:
        for j in _jobs.values():
            j.stop.set()
        key = str(next(_ids))
        _jobs[key] = Job(sc)
        while len(_jobs) > 4:
            _jobs.popitem(last=False)
        return key


def job(key: str) -> Job | None:
    return _jobs.get(key)
