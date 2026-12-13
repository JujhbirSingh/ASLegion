"""HTTP API and static file host."""
from __future__ import annotations

import json
import logging
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated

from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi import Path as PathParam
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from . import designs, gfs, orbits, places, planner, practice, readiness, rocketpy_check, service, sources, verify
from .air import MODEL_NAMES
from .schema import Scenario, ScenarioProblem

log = logging.getLogger("fallline")
DATA = Path(__file__).parent / "data"
DIST = Path(__file__).parent.parent.parent / "frontend" / "dist"

app = FastAPI(title="Fallline", docs_url="/api/docs", openapi_url="/api/openapi.json")
app.add_middleware(GZipMiddleware, minimum_size=2000, compresslevel=4)


def _invalid(problems):
    return JSONResponse(status_code=422, content={
        "error": "Some inputs need attention.", "fields": [{"field": f, "message": m} for f, m in problems]})


PLAIN = {
    "greater_than": "Must be greater than {gt}.", "greater_than_equal": "Must be at least {ge}.", "less_than": "Must be less than {lt}.",
    "less_than_equal": "Must be at most {le}.", "float_parsing": "Enter a number.", "float_type": "Enter a number.", "int_parsing": "Enter a whole number.",
    "int_from_float": "Enter a whole number.", "missing": "This value is required.", "finite_number": "Enter a finite number.",
    "string_too_short": "Enter a name.", "extra_forbidden": "This field is not part of a Fallline scenario.", "too_long": "Too many entries.",
}


class AppFiles(StaticFiles):
    """Pages are always checked for a newer build. Other files keep the browser's normal caching."""

    def file_response(self, *args, **kw):
        r = super().file_response(*args, **kw)
        if r.headers.get("content-type", "").startswith("text/html"):
            r.headers["Cache-Control"] = "no-cache"
        return r


@app.exception_handler(RequestValidationError)
async def schema_error(_: Request, e: RequestValidationError):
    out = []
    for x in e.errors():
        msg = PLAIN.get(x["type"], x["msg"].removeprefix("Value error, "))
        for k, v in (x.get("ctx") or {}).items():
            msg = msg.replace("{" + k + "}", f"{v:g}" if isinstance(v, (int, float)) else str(v))
        out.append((".".join(str(p) for p in x["loc"][1:]), msg))
    return _invalid(out)


@app.exception_handler(ScenarioProblem)
async def scenario_error(_: Request, e: ScenarioProblem):
    return _invalid(e.problems)


@app.exception_handler(Exception)
async def unexpected(_: Request, e: Exception):
    log.error("request failed", exc_info=e)
    return JSONResponse(status_code=500, content={
        "error": "The solver could not finish. Check the masses, thrust and timing, then try again.", "fields": []})


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/start")
def start():
    """Example scenarios and fixed choices. Launch is set to 15:00 UTC tomorrow so a forecast exists."""
    t = (datetime.now(timezone.utc) + timedelta(days=1)).replace(hour=15, minute=0, second=0, microsecond=0).isoformat().replace("+00:00", "Z")
    examples = []
    for key, name in (("small", "small_rocket"), ("demo", "demo_rocket"), ("two_stage", "two_stage_scenario")):
        d = Scenario.model_validate(json.loads((DATA / f"{name}.json").read_text("utf8"))).model_dump(mode="json")
        d["launch"]["time_utc"] = t
        examples.append({"id": key, "scenario": d})
    return {"examples": examples, "weather_models": [{"id": k, "name": v} for k, v in MODEL_NAMES.items()], "materials": sources.MATERIALS,
            "orbit_groups": [{"id": k, "name": v} for k, v in orbits.GROUPS.items()]}


@app.post("/api/simulate")
def simulate(sc: Scenario):
    return service.simulate(sc)


@app.post("/api/normalise")
def normalise(sc: Scenario):
    """Checks an imported file and fills in fields it leaves out."""
    return sc.model_dump(mode="json")


@app.post("/api/checks")
def checks(sc: Scenario):
    return service.checks(sc)


@app.post("/api/fit")
def fit(sc: Scenario):
    return service.run_fit(sc)


@app.post("/api/ensemble")
def ensemble(sc: Scenario):
    return {"id": service.start_job(sc)}


@app.get("/api/ensemble/{key}")
def ensemble_state(key: str, have: int = -1):
    j = service.job(key)
    if not j:
        raise HTTPException(404, "These runs are no longer available.")
    return j.json(have)


@app.delete("/api/ensemble/{key}")
def ensemble_stop(key: str):
    if j := service.job(key):
        j.stop.set()
    return {"ok": True}


@app.post("/api/readiness")
def readiness_report(sc: Scenario):
    return readiness.report(sc)


@app.post("/api/sensitivity")
def input_sensitivity(sc: Scenario):
    return readiness.sensitivity(sc)


@app.post("/api/fixes")
def suggested_fixes(sc: Scenario):
    return readiness.fixes(sc)


@app.post("/api/rocketpy")
def rocketpy_comparison(sc: Scenario):
    model, _ = service.prepare(sc)
    return rocketpy_check.compare(sc, model)


@app.post("/api/import/ork")
async def import_ork(request: Request):
    data = await request.body()
    if not data or len(data) > designs.LIMIT:
        raise ScenarioProblem([("file", "The file is empty or larger than 30 MB.")])
    return await run_in_threadpool(designs.read_ork, data)


# ---- places and weather ---------------------------------------------------------------------------

@app.exception_handler(gfs.ForecastUnavailable)
@app.exception_handler(orbits.OrbitsUnavailable)
@app.exception_handler(places.PlaceProblem)
async def source_error(_: Request, e: Exception):
    return JSONResponse(status_code=503, content={"error": str(e), "fields": []})


Lat = Annotated[float, Query(ge=-90, le=90)]
Lon = Annotated[float, Query(ge=-180, le=180)]


@app.get("/api/place/search")
def place_search(q: Annotated[str, Query(min_length=2, max_length=80)]):
    return places.search(q)


@app.get("/api/place")
def place(lat: Lat, lon: Lon):
    return places.describe(lat, lon)


@app.get("/api/drift")
def drift(lat: Lat, lon: Lon, time: datetime):
    return places.current(lat, lon, _utc(time))


def _utc(t: datetime):
    return (t if t.tzinfo else t.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)


@app.get("/api/weather/status")
def weather_status():
    """The newest complete cycle, with the first and last hour it can answer for."""
    c = gfs.latest_cycle()
    return dict(model="NOAA GFS, 1.0° grid", ensemble="NOAA GEFS, 0.5° grid thinned to 1.0°", cycle_utc=gfs._iso(c), first_utc=gfs._iso(c), last_utc=gfs._iso(c + timedelta(hours=gfs.MAX_LEAD_H)),
                step_h=gfs.STEP_H, resolution_deg=1.0, levels_hpa=gfs.LEVELS, layers=[dict(id=k, label=v[5], unit=v[4]) for k, v in gfs.SURFACE.items()])


@app.get("/api/weather/site")
def weather_site(lat: Lat, lon: Lon, time: datetime, storm_dbz: Annotated[float, Query(ge=10, le=70)] = 35):
    """Surface weather and the vertical profile at a place. Surface fields belong to the nearest forecast hour."""
    when = _utc(time)
    levels, _, spread = gfs.profile(lat, lon, when)
    near = gfs.nearest(when)
    return dict(info=near.info(), requested_utc=gfs._iso(when), surface=planner.surface(near, lat, lon, storm_dbz),
                profile={k: [float(x) for x in v] for k, v in levels.items()} | {"density_kg_m3": [float(p / (287.053 * T)) for p, T in zip(levels["pressure_pa"], levels["temperature_k"])]},
                spread=spread, standard=gfs.standard_levels(levels["altitude_m"]))


@app.get("/api/weather/layer")
def weather_layer(time: datetime, field: str, level: int | None = None):
    """One global field as 16-bit integers, row by row from 90° N and eastwards from 0°. Headers give the scale."""
    data, meta = gfs.packed(_utc(time), field, level)
    return Response(data, media_type="application/octet-stream", headers={"X-Field": json.dumps(meta), "Cache-Control": "private, max-age=1800"})


@app.post("/api/plan")
def plan(q: planner.PlanRequest):
    return {"id": planner.start(q)}


@app.post("/api/period")
def one_period(q: planner.PlanRequest):
    """The forecast hour nearest to the start time, compared with the limits."""
    return planner.period(q, gfs.nearest(_utc(q.start_utc)).valid)


@app.get("/api/plan/{key}")
def plan_state(key: str):
    p = planner.get(key)
    if not p:
        raise HTTPException(404, "This comparison is no longer available.")
    return p.json()


@app.delete("/api/plan/{key}")
def plan_stop(key: str):
    if p := planner.get(key):
        p.stop.set()
    return {"ok": True}


# ---- satellites -----------------------------------------------------------------------------------

@app.get("/api/orbits/group/{name}")
def orbit_group(name: str, supplemental: bool = False):
    if name not in orbits.GROUPS:
        raise HTTPException(404, "Unknown satellite group.")
    return orbits.group(name, supplemental)


@app.get("/api/orbits/find")
def orbit_find(q: Annotated[str, Query(min_length=3, max_length=40)]):
    return orbits.find(q)


@app.get("/api/orbits/catalogue/{number}")
def orbit_catalogue(number: Annotated[int, PathParam(ge=1, le=999_999_999)]):
    return orbits.catalogue(number)


@app.get("/api/orbits/status/{name}")
def orbit_status(name: str):
    if name not in orbits.GROUPS:
        raise HTTPException(404, "Unknown satellite group.")
    return orbits.status(name)


@app.get("/api/satnogs/{number}")
def satnogs(number: Annotated[int, PathParam(ge=1, le=999_999_999)]):
    return orbits.satnogs(number)


@app.get("/api/satnogs-frame")
def satnogs_frame(url: str):
    try:
        return orbits.frame(url)
    except KeyError:
        raise HTTPException(400, "Only frames stored by SatNOGS can be read.")


@app.get("/api/reference")
def reference():
    return {"sources": sources.SOURCES, "numerics": sources.NUMERICS, "accessed": sources.ACCESSED}


@app.get("/api/verify")
def verification():
    return verify.report()


@app.get("/api/launch-sites")
def launch_sites():
    return json.loads((DATA / "launch_sites.json").read_text("utf8"))


CASES = ("challenger", "columbia", "apollo9", "starship15")


@app.get("/api/historical")
def cases():
    return [{k: c[k] for k in ("id", "name", "date")} for c in map(_load, CASES)]


def _load(case: str):
    return json.loads((DATA / "historical" / f"{case}.json").read_text("utf8"))


@app.get("/api/historical/{case}")
def historical(case: str):
    if case not in CASES:
        raise HTTPException(404, "Unknown case")
    return _load(case)


@app.post("/api/practice")
async def practice_breakup(q: practice.Request):
    if q.case not in CASES:
        raise HTTPException(404, "Unknown case")
    try:
        return await run_in_threadpool(practice.run, q)
    except practice.Refused as e:
        raise HTTPException(422, str(e)) from e


if DIST.exists():
    # The extended-path prefix lifts Windows' 260-character path limit, which deep project folders can exceed.
    root = "\\\\?\\" + str(DIST.resolve()) if os.name == "nt" else str(DIST)
    app.mount("/", AppFiles(directory=root, html=True), name="app")
