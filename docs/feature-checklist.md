# Feature checklist

State of each feature on 13 December 2026.

- **Working**: usable in the interface, and its calculation or data was checked.
- **New**: in the interface, but not yet checked in the browser.
- **Partial**: usable, with the stated gap.
- **Work in progress**: visible but disabled.

## Shared globe

| Feature | State | Notes |
| --- | --- | --- |
| Earth with moving satellites and orbit trails on opening | Working | Needs the internet or a stored copy for orbits |
| Three work areas with one shared place and time | Working | Rocket Lab keeps its own launch time |
| Search for areas, flights, examples, satellites, places, sites, layers and commands | Working | |
| Settings: following, flat map, shadow, zoom buttons | Working | Kept in this browser |
| View stays locked while you drag around the object | Working | On by default, with a setting |
| Zoom buttons, also while following | Working | Shown by default |
| First-visit tutorial for each work area | Working | Can be shown again from Settings |
| Walk-through of every box in the builder | Working | Starts with Build a rocket, the first time the builder opens, and from Guide me |
| Moving camera on the opening page, with the globe held | Working | Still if the system asks for less motion |
| Timed warnings above the timeline | Working | 15 seconds. Problems stay until closed. The limit of three at once is not yet checked |
| Clouds on the globe | Working | Forecast cloud cover of 40% or more, on a 1 degree grid. Not shown for documented flights or outside the forecast |
| 3D and 2D, follow, free camera, zoom, reset, layers | Working | |
| Launch sites as boxes, with details, a list and search | Working | 48 launch places and 9 space centres. Suborbital-only sites are not included. Boxes that would overlap show as dots |
| Satellites hidden in Rocket Lab, with a way to show them | Working | In the map layers |
| Tablet layout | Working | The panel opens from below |
| Phones | Not included | A page asks for a larger screen, and the app does not load |

## Rocket Lab

| Feature | State | Notes |
| --- | --- | --- |
| Nine reversible steps with a live 3D preview | Working | |
| Stages, parts, separation order and running totals | Working | |
| OpenRocket `.ork` import | Working | Tested with a small design file. Thrust curves are not in the format |
| 3D model import: GLB, STEP, IGES, BREP | Working | Gives shape and size only |
| 3D model import: glTF | Partial | Only a glTF saved as one file. Not tested with a sample |
| Thrust curve import (`.eng`) | Working | |
| Motor estimated from measurements around a burn | Working | Absorbs errors in drag and mass |
| Flight logs: CSV, GPX, NMEA | Working | Tested with generated logs, not with a real flight |
| Site on the globe, time zone, weather source | Working | Height is sea level height unless you enter a surveyed one |
| Readiness, targets, weather limits | Working | |
| Fix this, with before, after and undo | Working | Covers thrust to weight, stability and the altitude target |
| Comparison with RocketPy | Working | Up to the first separation |
| Save in the browser, export and open a file | Working | |
| Flight, separations, parachutes, entered breakups | Working | |
| Possible breakup points | Working | Only for load limits you enter |
| Heating | Partial | Nose only, one wall temperature |
| Aerodynamic analysis of the real surface | Work in progress | |
| Photo recognition | Work in progress | |
| Automatic mass estimation | Work in progress | |

## Historical replay

| Feature | State | Notes |
| --- | --- | --- |
| Challenger and Columbia | Working | Published records, with the source of each |
| Apollo 9, all ten days in orbit | Working | Place along each orbit is calculated |
| Starship Flight 15 | Partial | Climb and return are illustrative, and the booster's path is not published |
| Play, and buttons to the main moments | Working | Documented events only |
| Break up now | Working | A button for the practice breakup below, with its starting settings |
| Practice breakup with your settings | Working | Apollo 9 and Starship. No wind or melting. Pieces and push are your settings |
| Films with the accidents | Working | Needs the internet |
| Films running with the 3D replay | Partial | One for Challenger and two for Columbia. The other two have no confirmed timing and play on their own |

## Landing areas

| Feature | State | Notes |
| --- | --- | --- |
| Worked out by themselves after each flight | Working | Switched in the map layers and in Where could it land? |
| 50 early paths, then more runs until the areas settle | Working | Says whether they settled |
| Red landing cells, legend, object filters | Working | Cells hold real simulated landings only |
| Cell details and the paths that end there | Working | |
| Drift for 30 minutes on water | Working | Separate estimate, only where current data exists |

## Weather Planning

| Feature | State | Notes |
| --- | --- | --- |
| Forecast at a place, with height profiles | Working | NOAA GFS, 1 degree, up to 10 days |
| Globe layers and wind arrows at a chosen height | Working | |
| Launch times compared with your limits | Working | Names every condition behind a rating |
| A saved rocket flown in each forecast | Working | Starts at the chosen place |
| Past weather for planning | Partial | Forecast period only. Past flights can use Open-Meteo in Rocket Lab |

## Satellite Explorer

| Feature | State | Notes |
| --- | --- | --- |
| 25 CelesTrak groups, including Starlink | Working | About 11,000 Starlink satellites at 60 frames a second on the test computer |
| Supplemental Starlink data | Working | |
| Trails, ground tracks, footprints, follow, compare | Working | |
| Coverage by group, up to eight in different colours | Working | Groups of up to 200 satellites also get a circle for each one |
| Coverage by cell, angle, time and status | Working | Visibility, not service |
| Starlink service availability | Not included | No supported public source was found |
| Radio link windows and margin | Working | A margin needs your inputs |
| Laser link between satellites and to the ground | Working | Cloud only affects the ground link |
| Possible link network | Working | Predicted geometry, not the operator's routing |
| SatNOGS transmitters and observations | Working | Shown apart from predictions |

## Not checked

- No calculated flight has been compared with a real flight.
- Only one browser, on Windows, was used for testing.
