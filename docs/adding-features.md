# How Legion works, and how to add to it

## The idea in one minute

Legion has two halves:

- **Backend** (`backend/fallline/`, Python): calculates flights, downloads data, reads files.
- **Frontend** (`frontend/src/`, TypeScript and React): panels, buttons and the 3D Earth.

They talk through addresses that start with `/api/`. Almost every feature follows the same path:

```
data file or website
   -> a Python module       does the work              backend/fallline/orbits.py
   -> main.py               gives it an address        /api/orbits/group/stations
   -> api.ts                fetches it                 (types go in types.ts)
   -> a panel               shows it                   frontend/src/satellites/Browse.tsx
   -> a scene layer         draws it on the Earth      frontend/src/scene/SatLayer.ts
```

To add something, find a similar feature and follow it along this path. Satellite positions and links are the main exception: they are calculated in the browser, in `frontend/src/orbit/`.

## Where everything is

### Backend: `backend/fallline/`

| File | What it does |
| --- | --- |
| `main.py` | The list of every `/api/` address. Start here |
| `schema.py` | Every value a rocket can have, with its allowed range |
| `engine.py`, `kernel.py` | The flight calculation |
| `propulsion.py`, `shapes.py`, `atmosphere.py` | Motors, drag and mass, air |
| `readiness.py` | Ready to fly, and Fix this |
| `uncertainty.py` | The many runs behind the landing cells |
| `gfs.py`, `planner.py` | Forecast maps, launch time ratings |
| `air.py`, `places.py` | Weather for a flight, place names and currents |
| `orbits.py` | CelesTrak and SatNOGS |
| `designs.py`, `rocketpy_check.py` | OpenRocket files, RocketPy comparison |
| `sources.py` | The sources listed in the app, and the materials |
| `practice.py` | Practice breakups in a historical replay |
| `data/` | Example rockets, historical records and launch sites, as JSON |

### Frontend: `frontend/src/`

| Folder or file | What it does |
| --- | --- |
| `App.tsx` | The top bar and the three work areas |
| `areas/` | One file for each work area |
| `rocket/` | The nine setup steps and imports |
| `weather/` | Weather limits |
| `satellites/` | One file for each Satellite Explorer tab |
| `orbit/` | Satellite positions, passes, coverage and link calculations |
| `scene/` | Everything drawn on the Earth |
| `ui/` | Shared pieces: timeline, plots, fields, search, settings, the historical replay panel. `Glass.tsx` has the side panel, sections, dropdowns, pop-ups, notices and icons. `Tutorial.tsx` has the first-visit introductions |
| `styles/` | Colours, sizes and surfaces in `base.css`, the window in `shell.css`, the work areas in `areas.css` |
| `shell.ts` | What all areas share: globe, clock, chosen place, layers |
| `api.ts`, `types.ts` | Calls to the backend, and the shape of its answers |

## See your changes

Start the app, then run this in a second terminal:

```powershell
npm --prefix W:\Project1\frontend run dev
```

Open <http://localhost:5173>. Frontend changes appear at once. For Python changes, stop the app with Ctrl+C and start it again.

---

## Recipe 1: add a record to Challenger or Columbia

This changes **one file** and no code.

1. Open `backend/fallline/data/historical/challenger.json` (or `columbia.json`).
2. Add an entry to the `records` list:

```json
{
  "id": "c-my-record",
  "type": "recovery",
  "title": "Short name shown in the list",
  "t_s": null,
  "time_text": "Date or time as the source gives it",
  "lat_deg": null,
  "lon_deg": null,
  "alt_m": null,
  "position_basis": "none",
  "accuracy": null,
  "note": "One or two sentences about what it is.",
  "source": { "title": "Report name", "url": "https://...", "page": "p. 12" },
  "phase": "after"
}
```

3. Reload the page to see it. No restart is needed.

| Field | Meaning |
| --- | --- |
| `id` | Any name that no other record in the file uses |
| `type` | `path_point`, `event`, `recovery`, `impact_estimate` or `search_area` |
| `t_s` | Seconds after the file's `epoch_utc`. Use `null` if unknown |
| `lat_deg`, `lon_deg` | Degrees, with south and west negative. Use `null` if unknown: it is then listed as "not mapped" |
| `alt_m` | Height in metres. Use `0` for something on the ground |
| `position_basis` | `published`, `digitised` (read from a figure), `interpolated` or `none` |
| `phase` | `before`, `flight` or `after`. A `flight` record needs `t_s` to appear on the timeline |
| `circle_m` | Optional. Radius of a circle in metres |
| `polygon` | Optional. An outline as `[[lon, lat], ...]`, with longitude first |

Only add what a source says. Leave an unknown value as `null`, never a guess.

Edit the files in `backend/fallline/data/historical/`. The app does not read the copy in `data/historical/` at the top of the project.

## Recipe 2: add a whole new historical event

The example uses the id `apollo13`. Use the same id everywhere.

1. **Data.** Copy `columbia.json` to `backend/fallline/data/historical/apollo13.json`. Change `id` and everything else in it. It needs at least one path, and the first path must be the vehicle, with two or more points in time order.
2. **Backend.** In `main.py`, add the id to `CASES`:

   ```python
   CASES = ("challenger", "columbia", "apollo13")
   ```

3. **Type.** In `types.ts`, add `| "apollo13"` to `CaseId`.
4. **Button.** In `ui/HistoryPanel.tsx`, add to `CASES`:

   ```ts
   { value: "apollo13", label: "Apollo 13, 1970" }
   ```

   In the same file, add the id to `KEY_MOMENTS`, with the records that get their own button. Use `[]` for none, and `accident: true` for a red button:

   ```ts
   apollo13: [{ id: "my-record", label: "Go to the explosion", accident: true }],
   ```

5. **Timeline.** In `ui/Timeline.tsx`, add to `SCALES`. Each pair is a time in seconds and its position on the bar, from 0 to 1. Use your `start_s` and `end_s`:

   ```ts
   apollo13: [[0, 0], [1000, 1]],
   ```

6. Restart the backend and open **Historical** in Rocket Lab.

These parts of the data file are optional:

| Field | What it adds |
| --- | --- |
| `models` | Your own 3D models. Each has `until_s`, `url` (a GLB in `frontend/public/models/`), `length_m` and `label`. Without it, the Space Shuttle is drawn. The nose must point along +Y |
| `model_credit` | `text` and `url` of the model's author |
| `orbit` | Orbit segments, so the vehicle circles the Earth. `apollo9.json` shows the format, and `assets-src/pipeline/build_orbit_cases.py` makes it |
| `practice` | Turns on **Break up now** and its settings |
| `videos` | Films. `zero_s` is the second of the film that shows time zero of the replay, and can be negative. Use `null` unless you checked it |

## Recipe 3: add an example rocket

1. Build the rocket in the app and choose **Export**.
2. Save the file as `backend/fallline/data/my_rocket.json`. If it has an imported 3D model, the export wraps the rocket: keep only the part inside `"scenario"`, and set `appearance` to `null` on its parts.
3. In `main.py`, in `start()`, add `("mine", "my_rocket")` to the list of examples.
4. Restart the backend. It appears in step 1, Start.

## Recipe 4: add a satellite group

In `orbits.py`, add a line to `GROUPS`. The first part must be CelesTrak's own group name:

```python
"sarsat": "Search and rescue",
```

Restart the backend. The group appears in the Satellites tab and in **Coverage by group**.

## Recipe 5: add a material

In `sources.py`, copy an entry in `MATERIALS` and change its values. Include the source, and use `None` for anything you cannot find.

## Recipe 6: add a weather layer

1. In `gfs.py`, add the field to `SURFACE`, and its GRIB numbers to `KEYS`. Both use the same name.
2. In `scene/MapLayers.ts`, add the name to `FillId`, and its colours to `RAMPS`.
3. In `areas/Weather.tsx`, add the name to `FILLS`.

Forecasts already on disk do not have the new field. It appears as missing until a new forecast hour is downloaded.

## Recipe 7: add a weather limit

1. In `planner.py`, add the limit to `Limits`, a line to `CHECKS`, and its value to `values`. All three use the same name. In `CHECKS`, `1` means "at most" and `-1` means "at least".
2. In `types.ts`, add it to `Limits`.
3. In `weather/limits.ts`, add its starting value to `START_LIMITS`. Use `null` for "not checked".
4. In `weather/LimitFields.tsx`, add its label and unit to `FIELDS`.

## Recipe 8: add a tab

**Satellite Explorer**

1. Create `satellites/MyTab.tsx`. `Records.tsx` is a short one to copy.
2. In `areas/Satellites.tsx`, add `{ id: "mine", name: "My tab", hint: "What it shows" }` to `TABS`, `"mine"` to `type Tab`, and this beside the others:

   ```tsx
   {tab === "mine" && <MyTab sat={sat} />}
   ```

**Rocket Lab** has sections that open inside its four tabs. In `areas/RocketLab.tsx`, add the name to `type Tab`, and a `{part("mine", "My section", undefined, <MySection />)}` beside the others. If it belongs under **Details**, also add the name to `DETAILS`.

## Recipe 9: add something completely new

1. **Calculate.** Create `backend/fallline/my_feature.py` with a function that returns a dictionary.
2. **Address.** In `main.py`, import it and add this above the `if DIST.exists():` line near the end:

   ```python
   @app.get("/api/my-feature")
   def my_feature_result(lat: Lat, lon: Lon):
       return my_feature.calculate(lat, lon)
   ```

3. **Fetch.** Describe the answer in `types.ts`, and add a call in `api.ts`:

   ```ts
   export const getMyFeature = (lat: number, lon: number) => call<MyFeature>(`/api/my-feature?lat=${lat}&lon=${lon}`);
   ```

4. **Show.** Make a panel, and add it as a tab (recipe 8). `useShell()` gives it the chosen place, the clock and the globe.
5. **Draw**, if needed. Add a layer in `scene/`, and create it in `scene/EarthScene.ts` beside the others.
6. **Source.** If it uses outside data, add an entry to `SOURCES` in `sources.py`.

## Recipe 10: add a launch site

Add an entry to `sites` in `backend/fallline/data/launch_sites.json`, copied from a similar one, and reload the page. `kind` is `ground`, `sea`, `air` or `centre` (a space centre without launches). Give its source in `url`. Running `build_launch_sites.py` again replaces the file, so a permanent addition belongs in that script.

---

## Shared pieces for the interface

All are in `ui/Glass.tsx` unless another file is named.

| Piece | Use |
| --- | --- |
| `<Icon name="layers" />` | Icons come from Lucide (`lucide-react`). To add one, import it and give it a name in `ICONS`. Do not draw your own |
| `<Explain>…</Explain>` | Puts a long explanation behind a small button, so panels stay short. `label` changes its name. Do not hide a warning or a missing value in it |
| `<Notice id="…" tone="caution">` | A card above the timeline. `caution` and `info` leave after 15 seconds, at most three at a time. `error` stays until it is closed. A closed card returns only when its `id` changes, so also show lasting facts in the panel |
| `STEPS` in `ui/Tutorial.tsx` | The introduction to each work area. A step has a `title` and `text`, and `at` is the CSS selector of the part it points at. A step is skipped if its part does not appear |
| `WORDS` in `rocket/Guide.tsx` | The walk-through of the builder. A new `Num`, `Choice`, `Rows` or `TriggerField` joins it once its path has an entry here. Other boxes need a `data-guide` name |
| `Layers` in `shell.ts` | A map layer. Also add its start value to `LAYERS` in `App.tsx` and its name to `NAMES` in `ui/GlobeControls.tsx` |

---

## Before you finish

Run these from `W:\Project1`. The first two check the interface, the third checks the calculations.

```powershell
npm --prefix frontend run build
```

```powershell
npm --prefix frontend test
```

```powershell
cd backend; .venv\Scripts\python.exe -m unittest discover -s tests
```

Then try the feature in the app, and update `docs/feature-checklist.md`.

## Rules the app follows

- Never invent a value. Show missing data as missing.
- Say where data came from and how old it is.
- Call an estimate an estimate.
- Keep a stored copy of downloaded data. Do not ask a website again on every refresh.

## When something goes wrong

| What you see | Likely cause |
| --- | --- |
| The change does not appear | Python: restart the app. Frontend: use port 5173, or build again |
| "The calculation service is not responding" | The backend is not running. Look at its window for an error |
| "Unknown case" | The id is missing from `CASES` in `main.py` |
| An error about JSON | A missing or extra comma in a data file |
| The build names a file and line | A name was added in one place but not in the others |
