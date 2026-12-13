## NOTE 
# There is a live link here: https://trylegion.onrender.com/
# However it is incredibly slow (I'm broke, got no money for a better server), so if you truly want to test the capabilities of one of the most sophisticated physics simulations I've made, I suggest running it on local host, it is really easy to do:

1. Click Code --> Download Zip --> Extract Zip
2. Make sure you have python 3.12 or newer here <https://www.python.org/downloads/windows/>
3. Make sure you have node.js 22 or newer here <https://nodejs.org/en/download>
4. Find your extracted zip, and right click press copy path
5. Open powershell type:
  cd
  then paste in your copied path, it should look something like this: cd "C:\Users\Sam\Downloads\ASLegion-main"
6. Then type this to start legion:
  *powershell -ExecutionPolicy Bypass -File .\start.ps1*
7. Open <http://localhost:8317> if it hasn't already opened (type or copy paste into browser)

# I suggest doing this because, this genuinely has a brand new sophisticated physics and math simulation that I built, but it wasn't really optimized for servers with 200mb of ram, so if you REALLY want to test every single aspect of my website, I highly suggest doing this.
# Thanks for your cooporation

# Legion

Build it. Simulate it. Follow every part. Estimate where it lands.

Legion runs in the browser around one shared 3D Earth, with three work areas:

- **Rocket Lab**: build a rocket in nine steps or import one, check whether it can fly, simulate it, follow every part, and see where the parts could land. It also replays Apollo 9, the Challenger and Columbia accidents and Starship Flight 15 from published records.
- **Weather Planning**: forecast wind, cloud and storms on the globe, and launch times compared with limits you set, with or without a saved rocket.
- **Satellite Explorer**: live predicted positions of satellites, including Starlink, with visibility coverage, radio and laser links, and SatNOGS records.

It needs a computer or a tablet. On a phone it only asks you to use a larger screen.

[docs/feature-checklist.md](docs/feature-checklist.md) lists what works, what is partial and what is still disabled. [docs/adding-features.md](docs/adding-features.md) shows how the parts fit together and how to add to them.

A simulation estimates where objects could land. It does not locate or identify any physical object. It is not for range safety.

## Start

Needs Python 3.12 or newer and Node 22 or newer. In PowerShell, from this folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\start.ps1
```

Then open <http://localhost:8317>. The first run installs packages. The interface is built again whenever its source is newer. The first flight after that takes about 20 seconds longer while the solver compiles. Use `-Port` for another port.

On other systems:

```sh
python -m venv backend/.venv && backend/.venv/bin/pip install -r backend/requirements.txt
npm --prefix frontend ci && npm --prefix frontend run build
cd backend && .venv/bin/python -m uvicorn fallline.main:app --port 8317
```

For development, run the backend on port 8317 and `npm --prefix frontend run dev`. Set `FALLLINE_API` if the backend is elsewhere.

If the project folder's path is long, `start.ps1` puts the Python environment in `~/.fallline/venv`, because Windows limits path lengths.

## Using it

- The three work areas are links along the top. **Search** finds areas, flights, examples, satellites, places, launch sites, map layers and commands.
- The panel on the left belongs to the work area. Its tabs are below. The chosen object and time are at its foot.
- On the first visit, a short tutorial explains each work area. **Settings** can show it again.
- **Build a rocket** starts a walk-through of the builder. It explains each box, and you can fill the box in as you go. **Guide me**, at the bottom of the builder, starts it again at the open step.
- The opening page holds the globe still for the mouse and moves the camera by itself: down to the surface, around the Earth and along with a satellite. It stays still if the system asks for less motion.
- The buttons on the right turn north up, switch between globe and flat map, lock the view on the rocket or satellite, choose the map layers, zoom, and open **Settings**.
- While the view is locked, dragging turns around the object and scrolling zooms. The target button releases it.
- **Settings** has automatic following, following while you turn the view, the flat map, the soft shadow on the Earth, zoom buttons and the tutorial.
- Warnings appear above the timeline and leave after 15 seconds, at most three at a time. Pointing at one stops its time. Problems stay until you close them.
- The clouds are the forecast for the time shown, drawn where at least 40% of the sky is covered. The shadow on the Earth is only a look, and does not show day and night.

Rocket Lab has four tabs. **Custom** is your own rocket: the builder, its values, launch, weather and breakup. **Historical** replays documented flights. **Demos** has example rockets. **Details** has results, measurements, plots and methods.

**Rocket Lab** goes from a start choice through name, stages, properties, 3D model, propulsion, flight, site and weather to a review. You can go back at any step. Fields are marked "Required", "Improves the result" or "Advanced", and most can stay unknown.

- The review gives thrust to weight with its numbers, stability, your targets, weather against your limits, where each value came from and which one matters most. "Fix this" shows each change with before and after values and applies nothing until you choose it.
- **Where could it land?** The landing areas are worked out by themselves after each flight. Switch them on or off in that card or in the map layers.
- After the simulation: **Results** (under Details) has landing points and cells, **Breakup** (under Custom) sets when the rocket comes apart, **Measurements** compares with logged data and fits inputs, **Plots** shows every value over time, and **Methods** shows assumptions, solver checks and sources.
- Rockets are stored in this browser only. Export one to keep a copy. Imported models are kept in the browser's file storage and are included in an export.

**Weather Planning** uses the place chosen at the top or by a click on the globe. Each launch time is rated against your limits, and names every condition behind the rating. The starting limits are examples. A rating is not a safety clearance.

**Satellite Explorer** keeps up to eight satellites selected. Coverage counts satellites above an angle you choose, which is not the same as service. Link margins appear only after you enter your own link values.

**Historical** (in Rocket Lab): pick a flight and press **Play the flight**. Buttons go straight to the main moments, such as **Go to the break-up** for Challenger and Columbia. Apollo 9 and Starship can also be broken apart at any moment with **Break up now**, which follows every piece until it lands or stays in orbit. **Break-up settings** changes the pieces. It is marked as practice, because nothing like it happened. Challenger and Columbia have films, and those with a confirmed timing run with the 3D replay.

**Launch sites** are boxes on the globe: 48 places that have launched to orbit and 9 space centres that have not. Click one for its history, or launch your own rocket from it.

**Coverage by group** (in Satellite Explorer) colours the satellites of up to eight groups and the areas that see them. Overlaps are striped.

## Data sources and network use

| Source | Used for | Kept |
| --- | --- | --- |
| NOAA GFS and GEFS, through Herbie | Weather maps, launch planning, flights, wind spread | On disk, one copy for each forecast hour |
| Open-Meteo | Other forecast models, past weather, place names, time zones, ground height, ocean current | Forecasts on disk, the rest for up to a day |
| CelesTrak | Orbits and the satellite catalogue | On disk, asked again after about two hours at the earliest |
| SatNOGS | Transmitters and observations | A day for transmitters, half an hour for observations |
| Wikimedia Commons | Films of the accidents | Not kept. Streamed only when you open one |
| NASA GIBS | Sharper imagery, drawn over a bundled map | By the browser |

- The services receive coordinates, dates, search text and catalogue numbers. Nothing about your rocket is sent.
- If a forecast is missing, the flight falls back and says so beside the weather setting and on the globe. Missing values are shown as missing and never pass a limit.
- If a satellite request fails, the stored copy stays in use with its age and the reason.
- No token or account is needed. The globe, the simulation, the replays without films and saved rockets work offline after the first start.

## How the flight is calculated

- **Motion**: position and velocity in inertial axes, attitude as a unit quaternion, and body rates. All are integrated with an adaptive Dormand-Prince 5(4) method. Events end a step exactly or are located on the step's interpolant.
- **Fidelity**: six degrees of freedom when shape, mass and air data allow it. Otherwise the object flies as a point, which is stated together with what is lost. Fragments always fly as points.
- **Earth**: WGS 84 ellipsoid, central gravity with J2, rotation. Heights are above the ellipsoid.
- **Air**: forecast levels at the launch site and near landing points, continued with the U.S. Standard Atmosphere 1976. Wind above the last level fades out.
- **Air forces**: entered coefficients or tables. Without them, estimates from the outline: NASA TR R-474 for bodies, Barrowman for fins, textbook fits for base drag and friction.
- **Propulsion**: thrust curve, specific impulse, engine data, or an inferred motor from measurements around a burn. Sea-level and vacuum values are kept apart. Changing mass, centre of mass and inertia act on the rotation.
- **Heating**: Sutton-Graves flux at the nose only, and one lumped wall temperature if the wall is described.
- **Uncertainty**: each run draws every input from its range and flies the whole scenario again. Up to 50 flights show first, and more are added until the landing areas stop changing or the limit you set is reached. Red cells count real simulated landings. The result is called a scenario range unless the inputs that matter were measured.

Not modelled: controllable fins, burn-up and melting, collisions, interference between parts, plume effects, sloshing, structural stress and terrain height. Drift on water is a separate 30 minute estimate and never moves the cells. Launch time is fixed within an uncertainty study.

## Checks

```powershell
cd backend; .\.venv\Scripts\python -m unittest discover -s tests
```

These cover mass, momentum and inertia across separations and breakups, triggers, parachutes, limits, wind direction, readiness, forecasts and launch planning. `npm --prefix frontend test` checks satellite positions and passes against Skyfield, coverage and link budgets. **Methods, Solver checks** runs eleven NASA check cases, nine problems with known answers, and a tolerance and switch study of your own flight.

NASA case 17, the two-stage rocket, is a weak test: NASA's own tools differ by 11 km in height. This solver is within 14 m of the nearest of them. The calculation has not been compared with a real flight.

## Historical data

`backend/fallline/data/historical/*.json` holds every record with its source link, page, time, coordinates, accuracy and evidence note.

- Sources are the Rogers Commission report (Vol. 1 ch. 3 and Vol. 3 App. O), the Columbia Accident Investigation Board report (Vols. I to III) and the Columbia Crew Survival Investigation Report.
- Apollo 9 uses NASA SP-4029, Apollo by the Numbers. Its place along each published orbit is calculated and tied to the published insertion and entry points.
- Starship Flight 15 uses Wikipedia, because the operator publishes no flight record. Its climb and return paths are illustrative, the orbit's direction is estimated from the Starlinks it released, and the booster's path is not published, so it is not drawn.
- The practice breakup uses your number of pieces, push and mass for size. It uses standard air without wind, and melting is not worked out.
- Some positions were read by hand from printed figures. They are marked "Read from a printed figure" with an error estimate.
- Positions between published points are interpolated and marked as such. Events without a published position appear on the timeline only.
- The Columbia Research and Preservation Office page and ESA's re-entry debris page returned no usable records when this was built, so nothing is taken from them.

## Layout

| Path | Contents |
| --- | --- |
| `backend/fallline/kernel.py` | Compiled equations of motion, air, forces and integrator |
| `backend/fallline/engine.py` | Staging, breakup, fragments and events |
| `backend/fallline/shapes.py`, `propulsion.py`, `air.py`, `atmosphere.py` | Aerodynamic estimates, motors, weather, standard air |
| `backend/fallline/uncertainty.py` | Landing runs, fits and observed burns |
| `backend/fallline/gfs.py`, `planner.py`, `places.py` | Forecast fields, launch time ratings, place names and currents |
| `backend/fallline/practice.py` | Practice breakups in a historical replay |
| `backend/fallline/orbits.py` | CelesTrak and SatNOGS, with stored copies |
| `backend/fallline/readiness.py`, `rocketpy_check.py`, `designs.py` | Review checks and fixes, RocketPy comparison, OpenRocket files |
| `backend/fallline/verify.py`, `backend/tests/` | Reference cases and flight checks |
| `backend/fallline/sources.py` | Source register shown in the app |
| `backend/fallline/data/` | Examples, sample weather, NASA case data, historical records, launch sites |
| `frontend/src/scene/` | Globe, models, paths, camera |
| `frontend/src/areas/`, `rocket/`, `weather/`, `satellites/` | The three work areas |
| `frontend/src/orbit/` | Satellite positions, passes, coverage and link budgets |
| `frontend/src/ui/` | Panels, pop-ups, notices, search, settings, plots, telemetry, timeline |
| `frontend/src/styles/` | Design values and shared parts (`base.css`), window (`shell.css`), work areas (`areas.css`) |
| `frontend/public/models/` | Exported GLB models |
| `assets-src/pipeline/` | Scripts that made the models, the two orbital replays and the launch site list |

API schema: <http://localhost:8317/api/docs>.

## Fonts

Instrument Serif and Space Mono, both under the SIL Open Font License 1.1, installed with the interface. Nothing is loaded from a font service.

## Icons

[Lucide](https://lucide.dev), under the ISC License, installed with the interface.

## Models

- `stage_1` to `stage_6` come from NASA's [SLS Block 1 model](https://science.nasa.gov/3d-resources/space-launch-system-block-1/). The published Blender file has no outer skin for the core stage, boosters and abort tower, so `prepare_sls.py` rebuilds those as simple shells at the model's dimensions.
- `side_booster.glb` is one booster cut from `stage_1` by `split_booster.py`.
- `shuttle.glb` is NASA's [Space Shuttle (D)](https://science.nasa.gov/3d-resources/space-shuttle-d/) orbiter, oriented and scaled by `prepare_shuttle.py`.
- `saturn_v*`, `apollo_*` come from NASA 3D Resources, cut into stages by `prepare_orbit_models.py`.
- `starship_stack` and `starship_ship` come from [SpaceX Starship Block 3](https://sketchfab.com/3d-models/spacex-starship-block-3-6f6c6f88a3eb4b4d822fdca66733fbb2) by Clarence365, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), split into stages and simplified. It is a fan-made model, not an official one.

Launch sites come from J. McDowell's [General Catalog of Artificial Space Objects](https://planet4589.org/space/gcat/), CC BY.

To rebuild the first three, download the originals and run the two `prepare_` scripts with Blender 5. Usage is at the top of each script.
