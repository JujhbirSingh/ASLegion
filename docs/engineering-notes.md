# Engineering notes

Facts gathered from documentation and source on 2026-12-13. Items marked **verify** were not confirmed.

## RocketPy 1.14.0 (Python >= 3.10)

- `Flight(rocket, environment, rail_length, inclination=80, heading=90, initial_solution=None, terminate_on_apogee=False, max_time=600, max_time_step=inf, rtol=1e-6, atol=None, time_overshoot=True, equations_of_motion='standard', ode_solver='LSODA', simulation_mode='6 DOF')`
- State: `[t, x, y, z, vx, vy, vz, e0, e1, e2, e3, w1, w2, w3]`. x east, y north, z up, metres. The source treats **z as above sea level** (initial z is `env.elevation`; impact when z < elevation), although the user guide says "above launch site".
- Quaternion is scalar first. Usage in the source indicates body to inertial. Body z is the rocket long axis.
- Staging: there is no stage API. Continue with a new `Flight(..., initial_solution=previous_flight)`. It takes the last state and its time; the rail is ignored.
- Burn times are compared with the absolute simulation time, with no offset for `t_initial`. An upper-stage thrust curve must therefore be defined in mission time.
- A Coriolis term appears to be included in `u_dot_generalized` (**verify** in the installed source before choosing the section force model).
- The local frame has no documented range or altitude limit. Check the curvature error before mapping long ranges through one tangent plane.
- `GenericMotor(thrust_source, burn_time, chamber_radius, chamber_height, chamber_position, propellant_initial_mass, nozzle_radius, dry_mass, center_of_dry_mass_position, dry_inertia, nozzle_position, ...)`

## Weather

- `env.set_atmospheric_model(type="open_meteo", file="<model>")`; the default model is `best_match`. Others: `gfs_seamless`, `ecmwf_ifs025`, `icon_seamless`, `meteofrance_seamless`, `gem_seamless`, `ukmo_seamless`.
- Past dates reach back to about March 2021. The forecast horizon is not documented. Failures raise `RuntimeError`.
- `type="custom_atmosphere"` takes pressure (Pa), temperature (K), `wind_u` (toward east) and `wind_v` (toward north) against height above sea level in metres.
- Attributes: `pressure`, `temperature`, `density`, `wind_velocity_x`, `wind_velocity_y`, `max_expected_height`.
- Pressure-level data tops out near 30 to 50 hPa, so flights above that need an explicit, disclosed continuation.

## SciPy and pyproj

- `solve_ivp(fun, t_span, y0, method, t_eval, dense_output, events, max_step, rtol, atol)`. Events use the attributes `terminal` and `direction`.
- `Transformer.from_crs(a, b, always_xy=True)` gives lon, lat order.

## CesiumJS 1.148.1 (Node >= 22)

- Serve `Workers`, `ThirdParty`, `Assets` and `Widgets` from `node_modules/cesium/Build/Cesium`, and set `window.CESIUM_BASE_URL` before importing Cesium.
- Offline base layer: `ImageryLayer.fromProviderAsync(TileMapServiceImageryProvider.fromUrl(buildModuleUrl("Assets/Textures/NaturalEarthII")))` with `baseLayerPicker: false` and `geocoder: false`.
- glTF is Y up and Z forward; Cesium corrects it to Z up and X forward.
- Default right-drag is zoom, so panning on the secondary button needs explicit remapping.
- In 2D, models may be placed inaccurately unless `projectTo2D` is set, and that option freezes the model matrix. Use point markers for sections in 2D.
- `rotationMatrixFromPositionVelocity`: column order **verify** in the installed source.

## Assets

- SLS Block 1: two ZIP files on https://science.nasa.gov/3d-resources/space-launch-system-block-1/ (64.53 MB and 76.76 MB). Contents not inspected.
- Shuttle Orbiter: no download found yet. The dataset page reset the connection and the GitHub API returned 403.

## Columbia sources still to read

- CAIB Volume III PDF returned HTTP 429. The KSC office page redirects to a page that returns 404. The ESA page returned navigation only.
- No Columbia record may be added until it is traceable to a source that has been read.
