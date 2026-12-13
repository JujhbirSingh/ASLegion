// Owns the Cesium viewer: globe, camera modes, picking, and the two content layers.
import {
  Billboard, BillboardCollection, buildModuleUrl, CameraEventType, Cartesian2, Cartesian3, Cartographic, Color, DirectionalLight,
  DistanceDisplayCondition, HorizontalOrigin, ImageryLayer, LabelCollection, LabelStyle, Material, Math as CMath, Matrix4,
  PerspectiveFrustum, PolylineCollection, Primitive, PrimitiveCollection, SceneMode, ScreenSpaceEventHandler, ScreenSpaceEventType,
  TileMapServiceImageryProvider, Transforms, UrlTemplateImageryProvider, VerticalOrigin, Viewer, CircleGeometry, GeometryInstance,
  ColorGeometryInstanceAttribute, PerInstanceColorAppearance, BoundingSphere, Credit, JulianDate,
} from "cesium";
import type { PlaybackClock } from "../clock";
import { valueAt, carrier } from "../sampling";
import { dataUrl, LAUNCH_SYMBOL, PLACE_SYMBOL } from "../symbols";
import type { Ensemble, HistoryCase, Practice, Selection, SimResult } from "../types";
import { mix, ring, smooth } from "./geo";
import { HistoryLayer } from "./HistoryLayer";
import { PracticeLayer } from "./PracticeLayer";
import { CloudLayer, CoverageLayer, GroupCoverLayer, WeatherLayer } from "./MapLayers";
import { SatLayer } from "./SatLayer";
import { SiteLayer } from "./SiteLayer";
import type { OrbitStore } from "../orbit/store";
import { type LandingView, type PickId, SimLayer } from "./SimLayer";

/** Length of one round of the opening view, in seconds. */
const TOUR_S = 74;
export type CameraMode = "overview" | "follow" | "free";
/** What the camera follows and frames: a simulated flight, a satellite, or a place. */
export type Subject = "flight" | "satellite" | "place";
export interface SceneEvents {
  onGround(lat: number, lon: number): void;
  onPick(id: PickId | null): void;
  onLocation(lat: number, lon: number): void;
  onCameraMode(m: CameraMode): void;
  onHover(h: { x: number; y: number; id: PickId } | null): void;
}

interface Aim { target: Cartesian3; range: number; elevation: number; azimuth: number }
interface Ease { from: { range: number; az: number; el: number }; started: number; duration: number; done?: () => void }

const NASA_TILES = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg";
const EARTH_M = 6371000;
/**
 * Darkens the side of the Earth that faces away from the light over the viewer's shoulder. Only a look: it says nothing about day and night.
 * The direction comes from the position, because Cesium drops a globe material that asks for surface normals when the terrain has none.
 */
const SHADE = `czm_material czm_getMaterial(czm_materialInput m) {
  czm_material o = czm_getDefaultMaterial(m);
  vec3 up = normalize(-m.positionToEyeEC - (czm_view * vec4(0.0, 0.0, 0.0, 1.0)).xyz);
  float d = dot(up, czm_lightDirectionEC);
  o.diffuse = vec3(0.012);
  o.alpha = strength * (1.0 - smoothstep(-0.08, 0.46, d));
  return o;
}`;

export class EarthScene {
  readonly viewer: Viewer;
  readonly sim: SimLayer;
  readonly history: HistoryLayer;
  readonly practice: PracticeLayer;
  readonly sats: SatLayer;
  readonly sites: SiteLayer;
  readonly clouds: CloudLayer;
  readonly weather: WeatherLayer;
  readonly coverage: CoverageLayer;
  readonly groupCover: GroupCoverLayer;
  private cells: PolylineCollection;
  private placeMark: Billboard;
  private home = { lat: 28.6, lon: -80.6 };
  private subject: Subject = "place";
  private rocketShown = false;
  /** Keeps following while the mouse turns the camera around the object. */
  orbitWhileFollowing = true;
  /** The fixed soft shadow on the Earth. */
  shade = true;
  /** How much of the window height the whole Earth fills after a reset. */
  fill = 0.69;
  private shadow = new Material({ fabric: { uniforms: { strength: 0 }, source: SHADE } });
  private launchMarks: BillboardCollection;
  private launchMark: Billboard;
  private site: PrimitiveCollection;
  private ringLabels: LabelCollection | null = null;
  private handler: ScreenSpaceEventHandler;
  private result: SimResult | null = null;
  private case_: HistoryCase | null = null;
  private selection: Selection = { kind: "track", id: "vehicle" };
  private ensemble: Ensemble | null = null;
  private launch = { lat: 28.6, lon: -80.6, heading: 90 };
  private mode: CameraMode = "overview";
  private picking = false;
  private zoom = 1;                       // user's zoom relative to the automatic range
  private lastAim: Aim | null = null;
  private ease: Ease | null = null;
  private blend: { from: Cartesian3; started: number } | null = null;
  private shownTarget: Cartesian3 | null = null;
  private flat = { width: 0 };
  private lastFrame = performance.now();

  constructor(container: HTMLElement, credits: HTMLElement, private clock: PlaybackClock, private world: { now(): number; rate(): number }, private store: OrbitStore, private events: SceneEvents) {
    const v = (this.viewer = new Viewer(container, {
      baseLayerPicker: false, geocoder: false, homeButton: false, sceneModePicker: false, navigationHelpButton: false, animation: false,
      timeline: false, fullscreenButton: false, infoBox: false, selectionIndicator: false, creditContainer: credits,
      skyBox: false, msaaSamples: 4, scene3DOnly: false, contextOptions: { webgl: { alpha: true } },
      baseLayer: ImageryLayer.fromProviderAsync(TileMapServiceImageryProvider.fromUrl(buildModuleUrl("Assets/Textures/NaturalEarthII"))),
    }));
    const scene = v.scene;
    scene.backgroundColor = Color.TRANSPARENT.clone();
    scene.globe.baseColor = Color.fromCssColorString("#1c4560");
    if (scene.sun) scene.sun.show = false;
    if (scene.moon) scene.moon.show = false;
    scene.globe.showGroundAtmosphere = true;
    scene.globe.material = this.shadow;
    // The glow of the air follows the same light, and the shading fades out on the way down to the ground.
    scene.globe.dynamicAtmosphereLighting = true;
    scene.globe.dynamicAtmosphereLightingFromSun = false;
    scene.globe.lightingFadeOutDistance = 8.2e6;
    scene.globe.lightingFadeInDistance = 1.3e7;
    v.screenSpaceEventHandler.removeInputAction(ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    v.screenSpaceEventHandler.removeInputAction(ScreenSpaceEventType.LEFT_CLICK);

    const c = scene.screenSpaceCameraController;
    c.zoomEventTypes = [CameraEventType.WHEEL, CameraEventType.PINCH];
    c.translateEventTypes = [CameraEventType.LEFT_DRAG, CameraEventType.RIGHT_DRAG];
    c.minimumZoomDistance = 40;
    c.maximumZoomDistance = 1.6e8;
    v.clock.shouldAnimate = false;

    this.site = scene.primitives.add(new PrimitiveCollection());
    this.sim = new SimLayer(scene);
    this.clouds = new CloudLayer(v);
    this.weather = new WeatherLayer(v);
    this.coverage = new CoverageLayer(v);
    this.groupCover = new GroupCoverLayer(v);
    this.sats = new SatLayer(v, this.store);
    this.cells = scene.primitives.add(new PolylineCollection());
    this.history = new HistoryLayer(scene);
    this.practice = new PracticeLayer(scene);
    this.launchMarks = scene.primitives.add(new BillboardCollection({ scene }));
    this.launchMark = this.launchMarks.add({
      position: Cartesian3.fromDegrees(this.launch.lon, this.launch.lat), image: dataUrl(LAUNCH_SYMBOL), verticalOrigin: VerticalOrigin.CENTER,
      distanceDisplayCondition: new DistanceDisplayCondition(4e4, 1e9),
    });

    this.placeMark = this.launchMarks.add({ position: Cartesian3.fromDegrees(this.home.lon, this.home.lat), image: dataUrl(PLACE_SYMBOL), verticalOrigin: VerticalOrigin.BOTTOM, show: false, id: { kind: "place" } satisfies PickId });
    this.launchMark.show = false;

    this.sites = new SiteLayer(v);
    this.handler = new ScreenSpaceEventHandler(scene.canvas);
    this.bindInput();
    scene.preUpdate.addEventListener(this.frame);
    scene.morphComplete.addEventListener(this.afterMorph);
    this.addOnlineImagery();
    this.resetView(false);
  }

  destroy() {
    this.handler.destroy();
    this.viewer.destroy();
  }

  /** Sharper public NASA imagery when online. The bundled map stays underneath. */
  private async addOnlineImagery() {
    try {
      const r = await fetch(NASA_TILES.replace("{z}", "0").replace("{y}", "0").replace("{x}", "0"), { signal: AbortSignal.timeout(6000) });
      if (!r.ok || this.viewer.isDestroyed()) return;
      const p = new UrlTemplateImageryProvider({ url: NASA_TILES, maximumLevel: 8, credit: new Credit("Imagery: NASA GIBS, Blue Marble") });
      p.errorEvent.addEventListener(() => undefined);
      const layer = this.viewer.imageryLayers.addImageryProvider(p);
      layer.brightness = 1.25;
      layer.gamma = 1.1;
    } catch { /* offline: the bundled imagery is already showing */ }
  }

  // ---------- content

  setSimulation(r: SimResult | null) {
    this.result = r;
    this.sim.setResult(r);
    this.setLanding(null);
    this.showRocket(this.rocketShown);
  }

  setHistory(c: HistoryCase | null) {
    this.case_ = c;
    this.history.setCase(c);
    this.practice.set(null);
    this.showRocket(this.rocketShown);
    this.lastAim = null;
  }

  /** Replaces the replayed vehicle with the pieces of a practice breakup, or brings the vehicle back. */
  setPractice(p: Practice | null) {
    this.practice.set(p);
    this.history.brokenAt = p ? p.t_s : null;
  }

  /** The launch site, paths and landings of the rocket. They stay loaded while another work area is open. */
  showRocket(on: boolean) {
    this.rocketShown = on;
    const own = on && !this.case_;
    this.site.show = this.launchMark.show = own;
    this.sim.setVisible(own && !!this.result);
  }
  setSubject(s: Subject) {
    if (s === this.subject) return;
    this.subject = s;
    this.lastAim = null;
    if (this.mode === "follow") this.free();
  }
  setPlace(lat: number, lon: number, shown: boolean) {
    this.home = { lat, lon };
    this.placeMark.position = Cartesian3.fromDegrees(lon, lat);
    this.placeMark.show = shown;
  }
  /** Outlines one cell of a latitude and longitude grid. */
  markCell(c: { south: number; west: number; step: number } | null) {
    this.cells.removeAll();
    if (!c) return;
    const { south: s, west: w, step } = c, n = 8, pts: Cartesian3[] = [];
    const corners = [[s, w], [s, w + step], [s + step, w + step], [s + step, w], [s, w]];
    for (let k = 0; k < 4; k++) for (let i = 0; i < n; i++) pts.push(Cartesian3.fromDegrees(mix(corners[k][1], corners[k + 1][1], i / n), CMath.clamp(mix(corners[k][0], corners[k + 1][0], i / n), -89.9, 89.9), 12000));
    this.cells.add({ positions: [...pts, pts[0]], width: 3, material: Material.fromType("Color", { color: Color.WHITE }) });
  }

  setSelection(s: Selection) {
    const was = this.selection;
    this.selection = s;
    if (this.ensemble && JSON.stringify(was) !== JSON.stringify(s)) this.setLanding(this.ensemble);
    if (this.mode === "follow" && this.shownTarget && JSON.stringify(was) !== JSON.stringify(s)) {
      this.blend = { from: Cartesian3.clone(this.shownTarget), started: performance.now() };
    }
  }

  setLanding(e: Ensemble | null) {
    this.ensemble = e;
    const id = this.selection.kind === "track" ? this.selection.id : "vehicle";
    this.sim.setLanding(this.result, e, id === "vehicle" ? null : id);
  }
  setLandingView(v: LandingView) { this.sim.setLandingView(v); }
  setWindShown(on: boolean) { this.sim.setWindShown(on); }

  setLaunch(lat: number, lon: number, heading: number) {
    if (this.site.length && this.launch.lat === lat && this.launch.lon === lon && this.launch.heading === heading) return;
    this.launch = { lat, lon, heading };
    this.launchMark.position = Cartesian3.fromDegrees(lon, lat);
    this.site.removeAll();
    const lines: PolylineCollection = this.site.add(new PolylineCollection());
    const labels: LabelCollection = (this.ringLabels = this.site.add(new LabelCollection()));
    const white = (a: number) => Material.fromType("Color", { color: Color.WHITE.withAlpha(a) });
    // Pad, then range rings like those on a range-safety chart.
    this.site.add(new Primitive({
      asynchronous: false,
      geometryInstances: ([[75, "#54656f"], [38, "#8b9aa1"]] as const).map(([radius, css], i) => new GeometryInstance({
        geometry: new CircleGeometry({ center: Cartesian3.fromDegrees(lon, lat), radius, height: i * 0.4, granularity: 0.02, vertexFormat: PerInstanceColorAppearance.FLAT_VERTEX_FORMAT }),
        attributes: {
          color: ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString(css)),
        },
      })),
      appearance: new PerInstanceColorAppearance({ flat: true, translucent: false }),
    }));
    for (const r of [250, 500, 1000]) lines.add({ positions: ring(lat, lon, r), width: 1, material: white(0.35), distanceDisplayCondition: new DistanceDisplayCondition(0, 3e4) });
    for (const km of [100, 200, 400]) {
      const pts = ring(lat, lon, km * 1000, 180);
      lines.add({ positions: pts, width: 1, material: white(0.42), distanceDisplayCondition: new DistanceDisplayCondition(2e4, 9e6) });
      labels.add({
        position: pts[0], text: `${km} km`, font: "17px 'Instrument Serif', serif", fillColor: Color.WHITE.withAlpha(0.85),
        outlineColor: Color.fromCssColorString("#121212"), outlineWidth: 3, style: LabelStyle.FILL_AND_OUTLINE, horizontalOrigin: HorizontalOrigin.CENTER,
        verticalOrigin: VerticalOrigin.BOTTOM, pixelOffset: new Cartesian2(0, -3), distanceDisplayCondition: new DistanceDisplayCondition(5e4, 4e6),
      });
    }
  }

  setPicking(on: boolean) {
    this.picking = on;
    this.viewer.canvas.style.cursor = on ? "crosshair" : "";
  }

  get enlargement() { return this.case_ ? this.history.enlargement : this.sim.enlargement; }
  get cameraMode() { return this.mode; }
  get flatMap() { return this.viewer.scene.mode === SceneMode.SCENE2D; }

  // ---------- camera

  private setMode(m: CameraMode) {
    if (m === this.mode) return;
    this.mode = m;
    this.events.onCameraMode(m);
  }

  private release() {
    this.ease = this.blend = this.lastAim = null;
    if (this.viewer.scene.mode === SceneMode.SCENE3D) this.viewer.camera.lookAtTransform(Matrix4.IDENTITY);
  }

  free() {
    this.viewer.camera.cancelFlight();
    this.zoomLeft = 0;
    this.release();
    this.setMode("free");
  }

  /** Height of the camera above the Earth, in metres. */
  height() { return this.viewer.camera.positionCartographic.height; }

  /** Moves nearer (below 1) or further (above 1). The move is spread over the next frames, and a followed object stays followed. */
  zoomBy(k: number) {
    if (this.touring) return;
    if (this.ease) { this.ease.done?.(); this.ease = null; }
    if (this.mode === "overview") { this.viewer.camera.cancelFlight(); this.setMode("free"); }
    this.zoomLeft = CMath.clamp(this.zoomLeft + Math.log(k), -4, 4);
  }
  private zoomLeft = 0; // natural logarithm of the zoom still to be done
  /** The part of a button zoom that belongs to this frame. */
  private zoomStep(dt: number) {
    if (!this.zoomLeft) return 1;
    const part = Math.abs(this.zoomLeft) < 0.004 ? this.zoomLeft : this.zoomLeft * (1 - Math.exp(-dt * 9));
    this.zoomLeft -= part;
    return Math.exp(part);
  }
  private zoomFree(k: number) {
    const cam = this.viewer.camera, h = cam.positionCartographic.height;
    if (this.flatMap) { if (k < 1) cam.zoomIn(h * (1 - k)); else if (h < 1e8) cam.zoomOut(h * (k - 1)); return; }
    const look = this.centreOfView().range;
    if (k < 1) { if (h > 60) cam.moveForward(look * (1 - k)); } else if (h < 1e8) cam.moveBackward(look * (k - 1));
  }

  // ---------- the moving view of the opening page

  private touring: { started: number; from: { pos: Cartesian3; look: Cartesian3; up: Cartesian3 } | null } | null = null;
  /** Holds the globe for the opening page. The camera moves by itself unless the system asks for less motion. */
  setTour(on: boolean) {
    const c = this.viewer.scene.screenSpaceCameraController;
    c.enableInputs = !on;
    this.sats.setNames(!on);
    if (!on) { this.touring = null; return; }
    this.zoomLeft = 0;
    this.viewer.camera.cancelFlight();
    this.release();
    this.setMode("overview");
    this.touring = { started: performance.now(), from: null };
  }
  private tour(now: number) {
    const t = this.touring!, cam = this.viewer.camera, still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const s = still ? 0 : (now - t.started) / 1000, at = s % TOUR_S, far = EARTH_M + this.overview(), lon = this.home.lon + s * 1.5;
    const dir = (lo: number, la: number) => Cartesian3.normalize(Cartesian3.fromDegrees(lo, la), new Cartesian3());
    const mul = (v: Cartesian3, k: number) => Cartesian3.multiplyByScalar(v, k, new Cartesian3()), add = (a: Cartesian3, b: Cartesian3) => Cartesian3.add(a, b, new Cartesian3());
    const whole = () => ({ pos: mul(dir(lon, 14), far), look: new Cartesian3(), up: Cartesian3.UNIT_Z.clone() });
    const low = () => { const p = dir(lon - 6, 20); return { pos: mul(p, EARTH_M + 2.9e6), look: mul(dir(lon + 7, 31), EARTH_M), up: add(p, mul(Cartesian3.UNIT_Z, 0.7)) }; };
    const beside = () => {
      const id = [25544, ...this.store.selected].find((x) => this.sats.state(x)), v = id === undefined ? null : this.sats.state(id);
      if (!v) return null;
      const p = new Cartesian3(v[0], v[1], v[2]), up = Cartesian3.normalize(p, new Cartesian3()), go = Cartesian3.normalize(new Cartesian3(v[3], v[4], v[5]), new Cartesian3()), side = Cartesian3.cross(go, up, new Cartesian3());
      return { pos: add(add(p, mul(go, -1.5e6)), add(mul(up, 8e5), mul(side, 5e5))), look: add(p, mul(go, 2e5)), up };
    };
    // Whole Earth, down to the surface, out again and around, then along with a satellite.
    const down = smooth((at - 6) / 8) * (1 - smooth((at - 22) / 8)), join = smooth((at - 40) / 9) * (1 - smooth((at - 62) / 9));
    let view = whole();
    const to = (b: { pos: Cartesian3; look: Cartesian3; up: Cartesian3 } | null, w: number) => {
      if (!b || w <= 0) return;
      const ra = Cartesian3.magnitude(view.pos), rb = Cartesian3.magnitude(b.pos), d = Cartesian3.lerp(mul(view.pos, 1 / ra), mul(b.pos, 1 / rb), w, new Cartesian3());
      // On the far side of the Earth the straight line would pass through it, so the direction is led around the pole.
      if (Cartesian3.magnitude(d) < 0.25) d.z += 0.35;
      view = { pos: mul(Cartesian3.normalize(d, d), Math.exp(mix(Math.log(ra), Math.log(rb), w))), look: Cartesian3.lerp(view.look, b.look, w, new Cartesian3()), up: Cartesian3.lerp(view.up, Cartesian3.normalize(b.up, b.up), w, new Cartesian3()) };
    };
    to(low(), down);
    to(beside(), join);
    // Whatever was on the screen before leads into the tour.
    if (!t.from) t.from = { pos: cam.positionWC.clone(), look: mul(cam.positionWC, 0.05), up: cam.upWC.clone() };
    if (s < 2.5 && !still) { const end = view; view = t.from = { ...t.from }; to(end, smooth(s / 2.5)); }
    const direction = Cartesian3.normalize(Cartesian3.subtract(view.look, view.pos, new Cartesian3()), new Cartesian3());
    const right = Cartesian3.normalize(Cartesian3.cross(direction, view.up, new Cartesian3()), new Cartesian3());
    cam.setView({ destination: view.pos, orientation: { direction, up: Cartesian3.cross(right, direction, new Cartesian3()) } });
  }

  /** The distance from which something of this radius fits between the panel, the top line and the timeline. */
  private room(radius: number) {
    const { clientWidth: w, clientHeight: h } = this.viewer.canvas, fov = (this.viewer.camera.frustum as PerspectiveFrustum).fov ?? CMath.PI_OVER_THREE;
    return (radius * Math.max(w, h, 1)) / 2 / Math.tan(fov / 2) / Math.max(120, Math.min(0.3 * innerHeight, 0.3 * innerWidth));
  }

  /** The height from which the whole Earth fills the wanted part of the window. */
  private overview() {
    const { clientWidth: w, clientHeight: h } = this.viewer.canvas, fov = (this.viewer.camera.frustum as PerspectiveFrustum).fov ?? CMath.PI_OVER_THREE;
    const px = Math.max(200, Math.min(this.fill * innerHeight, 0.86 * innerWidth)), f = Math.max(w, h, 1) / 2 / Math.tan(fov / 2);
    return EARTH_M / Math.sin(Math.atan(px / 2 / f)) - EARTH_M;
  }

  resetView(animate = true) {
    // A 2D/3D change in progress would overwrite the view, so let it finish with this reset.
    if (this.pendingMorph) { this.pendingMorph.wasOverview = true; this.setMode("overview"); return; }
    this.viewer.camera.cancelFlight();
    this.release();
    this.zoom = 1;
    const c = this.case_;
    const { lat, lon } = !c && this.subject !== "flight" ? this.home : c ? { lat: c.home.lat_deg, lon: c.home.lon_deg } : this.launch;
    const duration = animate && !matchMedia("(prefers-reduced-motion: reduce)").matches ? 1.4 : 0;
    let destination: Cartesian3;
    if (this.flatMap) destination = Cartesian3.fromDegrees(lon, lat, c ? c.home.range_m * 1.6 : 3.2e7);
    else if (c) destination = Cartesian3.fromDegrees(lon, lat, c.home.range_m);
    // Look from south (or north) of the site so the standing rocket is seen from the side.
    else destination = Cartesian3.fromDegrees(lon, this.subject === "flight" ? (lat > 0 ? lat - 34 : lat + 34) : CMath.clamp(lat * 0.6, -55, 55), this.overview());
    this.viewer.camera.flyTo({ destination, duration, orientation: this.flatMap ? undefined : { heading: 0, pitch: -CMath.PI_OVER_TWO, roll: 0 } });
    this.setMode("overview");
  }

  /** Starts following; resolves once the camera has arrived. */
  follow(duration = 1.6): Promise<void> {
    this.viewer.camera.cancelFlight();
    this.zoom = 1;
    this.lastAim = null;
    this.blend = null;
    this.setMode("follow");
    if (this.viewer.scene.mode !== SceneMode.SCENE3D) return Promise.resolve();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) duration = 0.01;
    const aim = this.aim(this.clock.now());
    if (!aim) return Promise.resolve();
    const local = Matrix4.multiplyByPoint(Matrix4.inverse(Transforms.eastNorthUpToFixedFrame(aim.target), new Matrix4()), this.viewer.camera.positionWC, new Cartesian3());
    return new Promise((done) => { this.ease = { from: spherical(local), started: performance.now(), duration: duration * 1000, done }; });
  }

  /** Looks straight down on every landing point and area. */
  showLandings() {
    const r = this.result;
    if (!r) return;
    const pts = r.tracks.filter((x) => x.impact).map((x) => Cartesian3.fromDegrees(x.impact!.longitude_deg, x.impact!.latitude_deg));
    for (const g of this.ensemble?.groups ?? []) for (const c of g.grid?.cells ?? []) for (const [la, lo] of c.ring) pts.push(Cartesian3.fromDegrees(lo, la));
    pts.push(Cartesian3.fromDegrees(this.launch.lon, this.launch.lat));
    this.free();
    const s = BoundingSphere.fromPoints(pts);
    if (this.flatMap) { const c = Cartographic.fromCartesian(s.center); this.viewer.camera.flyTo({ destination: Cartesian3.fromRadians(c.longitude, c.latitude, Math.max(s.radius * 3, 5000)), duration: 1 }); }
    else this.viewer.camera.flyToBoundingSphere(s, { duration: 1.2, offset: { heading: 0, pitch: CMath.toRadians(-70), range: Math.max(this.room(s.radius), 3000) } as never });
  }

  flyToPlace(lat: number, lon: number, height?: number) {
    this.free();
    const h = height ?? CMath.clamp(this.viewer.camera.positionCartographic.height, 2e5, 6e6);
    this.viewer.camera.flyTo({ destination: Cartesian3.fromDegrees(lon, lat, h), duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 1.2 });
  }
  /** Shows the whole of one landing cell with some room around it. */
  flyToRing(points: [number, number][]) {
    const s = BoundingSphere.fromPoints(points.map(([la, lo]) => Cartesian3.fromDegrees(lo, la))), c = Cartographic.fromCartesian(s.center);
    this.flyToRecord(CMath.toDegrees(c.latitude), CMath.toDegrees(c.longitude), Math.max(s.radius * 12, 900));
  }

  /** Looks at whole flight paths from the side, so their heights can be seen. */
  flyToPaths(paths: { points: number[][] }[]) {
    const s = BoundingSphere.fromPoints(paths.flatMap((p) => p.points.map(([la, lo, h]) => Cartesian3.fromDegrees(lo, la, h)))), c = Cartographic.fromCartesian(s.center);
    if (this.flatMap || this.pendingMorph) { this.flyToRecord(CMath.toDegrees(c.latitude), CMath.toDegrees(c.longitude), s.radius * 3); return; }
    this.free();
    this.viewer.camera.flyToBoundingSphere(s, { duration: 1.2, offset: { heading: 0, pitch: CMath.toRadians(-25), range: Math.max(this.room(s.radius), 2000) } as never });
  }

  flyToRecord(lat: number, lon: number, range: number) {
    if (this.pendingMorph) {
      this.pendingMorph = { wasOverview: false, look: { carto: Cartographic.fromDegrees(lon, lat), range } };
      this.setMode("free");
      return;
    }
    this.free();
    const flat = this.flatMap;
    const at = Cartesian3.fromDegrees(lon, lat, flat ? range * 1.6 : 0);
    if (flat) this.viewer.camera.flyTo({ destination: at, duration: 1 });
    else this.viewer.camera.flyToBoundingSphere(new BoundingSphere(at, 1), {
      duration: 1.2, offset: { heading: 0, pitch: CMath.toRadians(-60), range } as never,
    });
  }

  setFlat(flat: boolean) {
    const scene = this.viewer.scene;
    if (flat === (scene.mode === SceneMode.SCENE2D)) return;
    const wasOverview = this.mode === "overview";
    const keep = this.mode;
    this.viewer.camera.cancelFlight();
    const look = this.centreOfView();
    this.release();
    this.mode = keep;
    this.pendingMorph = { wasOverview, look };
    if (flat) scene.morphTo2D(1); else scene.morphTo3D(1);
  }
  private pendingMorph: { wasOverview: boolean; look: { carto: Cartographic; range: number } } | null = null;

  private centreOfView() {
    const cam = this.viewer.camera;
    if (this.flatMap) {
      const f = cam.frustum as unknown as { left: number; right: number };
      return { carto: cam.positionCartographic.clone(), range: (f.right - f.left) / 1.6 };
    }
    const canvas = this.viewer.canvas;
    const hit = cam.pickEllipsoid(new Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2));
    const carto = hit ? Cartographic.fromCartesian(hit) : cam.positionCartographic.clone();
    return { carto, range: hit ? Cartesian3.distance(hit, cam.positionWC) : cam.positionCartographic.height };
  }

  private afterMorph = () => {
    const p = this.pendingMorph;
    this.pendingMorph = null;
    if (!p) return;
    this.lastAim = null;
    this.flat.width = 0;
    this.zoom = 1;
    if (this.mode === "follow") { if (!this.flatMap) void this.follow(0.8); return; }
    if (p.wasOverview) { this.mode = "free"; this.resetView(false); return; }
    const { longitude, latitude } = p.look.carto;
    const height = Math.min(4e7, Math.max(500, p.look.range * (this.flatMap ? 1.6 : 1)));
    this.viewer.camera.setView({ destination: Cartesian3.fromRadians(longitude, latitude, height) });
  };

  /** Automatic framing as a pure function of flight time, so it scrubs and pauses with playback. */
  private aim(t: number): Aim | null {
    if (!this.case_ && this.subject === "satellite") {
      const id = this.store.focus, p = id === null ? null : this.sats.position(id);
      if (!p || !p.x) return null;
      const alt = Cartographic.fromCartesian(p).height;
      return { target: p.clone(), range: 900000 + alt * 2.2, elevation: CMath.toRadians(38), azimuth: Math.PI };
    }
    if (!this.case_ && this.subject !== "flight") return null;
    if (this.case_) {
      const c = this.case_, broken = this.practice.active;
      if (broken && t > broken.t_s) {
        const { main, far } = this.practice.spread(t);
        return { target: main, range: CMath.clamp(far * 3, 2.5e5, 1.6e7), elevation: CMath.toRadians(35), azimuth: Math.PI };
      }
      const alt = Cartographic.fromCartesian(this.history.focus(t)).height;
      const v = c.paths[0].points, o = c.paths[1]?.points;
      const endT = (o ?? v)[(o ?? v).length - 1].t_s;
      const wide = smooth((t - endT) / 60);
      const home = Cartesian3.fromDegrees(c.home.lon_deg, c.home.lat_deg);
      const near = this.history.focus(t);
      return {
        target: o ? Cartesian3.lerp(near, home, wide, new Cartesian3()) : near,
        range: o ? mix(9000 + alt * 1.5, c.home.range_m, wide) : c.orbit ? 60000 + alt * 2.2 : 420000, elevation: CMath.toRadians(mix(24, 60, o ? wide : 0.2)), azimuth: Math.PI,
      };
    }
    const r = this.result;
    if (!r) return null;
    const side = CMath.toRadians(this.launch.heading + 90);
    const id = this.selection.kind === "track" ? this.selection.id : "vehicle";
    const solo = (time: number): Aim => {
      const tr = carrier(r, id, time);
      const alt = valueAt(tr, "alt_m", time) ?? 0;
      return { target: this.sim.position(id, time), range: 3.6 * r.vehicle_length_m + 350 * smooth((time - r.tracks[0].start_s) / 40) + alt * 0.1, elevation: CMath.toRadians(14), azimuth: side };
    };
    const end = r.tracks[0].end_s;
    if (id !== "vehicle" || r.tracks[0].end !== "breakup" || t <= end) return solo(t);
    // Frame every piece released by the breakup, widening as they spread.
    const s = BoundingSphere.fromPoints(this.sim.spread(t));
    const near = solo(end);
    const w = smooth((t - end) / 8);
    return {
      target: Cartesian3.lerp(near.target, s.center, w, new Cartesian3()),
      range: Math.exp(mix(Math.log(near.range), Math.log(Math.max(near.range * 1.6, s.radius * 2.7)), w)),
      elevation: mix(near.elevation, CMath.toRadians(30), smooth((t - end) / 40)), azimuth: near.azimuth,
    };
  }

  private metresPerPixel = (p: Cartesian3) => {
    const { camera, canvas, scene } = this.viewer;
    const f = camera.frustum as PerspectiveFrustum & { left?: number; right?: number };
    if (scene.mode === SceneMode.SCENE2D) return ((f.right ?? 1) - (f.left ?? 0)) / canvas.clientWidth;
    return (2 * Cartesian3.distance(camera.positionWC, p) * Math.tan((f.fovy ?? 1) / 2)) / canvas.clientHeight;
  };

  private frame = () => {
    const scene = this.viewer.scene;
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    const t = this.clock.now(), ms = this.world.now();
    this.viewer.clock.currentTime = JulianDate.fromDate(new Date(ms));
    this.sats.update(ms, this.world.rate());
    this.weather.update(dt);
    this.clouds.update();
    this.sites.update(now);
    const k = this.zoomStep(dt);
    if (this.touring && scene.mode === SceneMode.SCENE3D && !this.pendingMorph) this.tour(now);
    else if (k !== 1 && this.mode !== "follow" && scene.mode !== SceneMode.MORPHING) this.zoomFree(k);
    if (scene.mode !== SceneMode.MORPHING && !this.pendingMorph && this.mode === "follow") {
      const aim = this.aim(t);
      if (aim) {
        if (this.blend) {
          const w = smooth((now - this.blend.started) / 900);
          if (w >= 1) this.blend = null;
          else aim.target = Cartesian3.lerp(this.blend.from, aim.target, w, new Cartesian3());
        }
        this.shownTarget = aim.target;
        if (scene.mode === SceneMode.SCENE2D) { this.zoom *= k; this.follow2D(aim, dt); } else this.follow3D(aim, now, k);
      }
    }
    // Seen from near the ground the rings collapse onto the horizon, so drop their labels there.
    if (this.ringLabels) this.ringLabels.show = this.rocketShown && this.viewer.camera.positionCartographic.height > 9000;
    // Light from over the viewer's shoulder keeps both day and night launches readable.
    const cam = this.viewer.camera;
    if (scene.mode === SceneMode.SCENE3D) {
      const d = Cartesian3.add(cam.directionWC, Cartesian3.multiplyByScalar(cam.rightWC, 0.62, new Cartesian3()), new Cartesian3());
      Cartesian3.add(d, Cartesian3.multiplyByScalar(cam.upWC, -0.46, new Cartesian3()), d);
      scene.light = new DirectionalLight({ direction: Cartesian3.normalize(d, d), intensity: 3.2 });
    }
    const height = cam.positionCartographic.height, round = scene.mode === SceneMode.SCENE3D;
    scene.globe.enableLighting = this.shade && round;
    (this.shadow.uniforms as { strength: number }).strength = this.shade && round ? CMath.clamp((height - 2e6) / 6e6, 0, 1) * 0.94 : 0;
    // From far away the sky would only draw a dark ring around the Earth.
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = round && height < 3e6 && !this.touring;
    this.sim.setNear(round && this.mode === "follow" && !!this.shownTarget && Cartesian3.distance(cam.positionWC, this.shownTarget) < 60000);
    if (this.case_) this.practice.update(t);
    if (this.case_) this.history.update(t, false, this.selection.kind === "record" ? this.selection.id : null, this.metresPerPixel);
    else if (this.result) this.sim.update(t, this.selection.kind === "track" ? this.selection.id : null, this.metresPerPixel);
  };

  private follow3D(aim: Aim, now: number, k: number) {
    const cam = this.viewer.camera;
    const frame = Transforms.eastNorthUpToFixedFrame(aim.target);
    let range: number, az: number, el: number;
    if (this.ease) {
      const f = Math.min(1, (now - this.ease.started) / this.ease.duration);
      const { from, done } = this.ease;
      const w = smooth(f);
      range = Math.exp(mix(Math.log(from.range), Math.log(aim.range), w));
      el = mix(from.el, aim.elevation, smooth(f * 1.15));
      let turn = aim.azimuth - from.az;
      turn = Math.atan2(Math.sin(turn), Math.cos(turn));
      az = from.az + turn * w;
      if (f >= 1) { this.ease = null; done?.(); }
    } else if (this.lastAim) {
      // Keep whatever the user did with the mouse, then apply the change in automatic framing.
      const s = spherical(cam.position);
      this.zoom = CMath.clamp((s.range / this.lastAim.range) * k, 0.02, 400);
      range = aim.range * this.zoom;
      az = s.az + (aim.azimuth - this.lastAim.azimuth);
      el = CMath.clamp(s.el + (aim.elevation - this.lastAim.elevation), -0.2, 1.5);
    } else { range = aim.range; az = aim.azimuth; el = aim.elevation; }
    this.lastAim = aim;
    cam.lookAtTransform(frame, new Cartesian3(
      range * Math.cos(el) * Math.sin(az), range * Math.cos(el) * Math.cos(az), range * Math.sin(el)));
  }

  private follow2D(aim: Aim, dt: number) {
    const cam = this.viewer.camera;
    const f = cam.frustum as unknown as { left: number; right: number };
    const width = f.right - f.left;
    const auto = aim.range * 2 + 60000;
    if (this.flat.width && Math.abs(width / this.flat.width - 1) > 1e-3) this.zoom *= width / this.flat.width;
    const k = 1 - Math.exp(-dt * 5);
    const next = Math.exp(mix(Math.log(width), Math.log(auto * this.zoom), k));
    const want = Cartographic.fromCartesian(aim.target);
    const here = cam.positionCartographic;
    const pull = Math.abs(want.longitude - here.longitude) < next * 2e-9 ? 1 : k;
    cam.setView({ destination: Cartesian3.fromRadians(mix(here.longitude, want.longitude, pull), mix(here.latitude, want.latitude, pull), next) });
    this.flat.width = f.right - f.left;
    const g = cam.frustum as unknown as { left: number; right: number };
    this.flat.width = g.right - g.left;
  }

  // ---------- input

  /** Markers win over the lines drawn through them, and the marker nearest the pointer wins over its neighbours. */
  private pickAt(p: Cartesian2): PickId | null {
    const scene = this.viewer.scene;
    const idOf = (hit: { id?: unknown } | undefined) => (hit?.id && typeof hit.id === "object" && "kind" in hit.id ? (hit.id as PickId) : null);
    const first = idOf(scene.pick(p, 9, 9));
    if (!first || first.kind === "site" || (first.kind === "track" && first.part === "model")) return first;
    let best: PickId | null = null, least = Infinity;
    for (const hit of scene.drillPick(p, 8, 9, 9)) {
      const id = idOf(hit);
      if (!id || !(hit.primitive instanceof Billboard)) continue;
      const at = hit.primitive.computeScreenSpacePosition(scene);
      const d = at ? Cartesian2.distance(at, p) : 1e6;
      if (d < least) { least = d; best = id; }
    }
    return best ?? first;
  }

  /** While cells are being chosen, a click on the Earth means the place and not a satellite in front of it. */
  groundFirst = false;

  private bindInput() {
    const scene = this.viewer.scene;
    const ground = (p: Cartesian2) => {
      const c = scene.camera.pickEllipsoid(p);
      return c ? Cartographic.fromCartesian(c) : null;
    };
    this.handler.setInputAction((e: { position: Cartesian2 }) => {
      if (this.picking) {
        // A launch site box gives the exact position of the site.
        const box = this.pickAt(e.position), site = box?.kind === "site" ? this.sites.find(box.id) : null;
        if (site) { this.events.onLocation(site.lat_deg, site.lon_deg); return; }
        const g = ground(e.position);
        if (g) this.events.onLocation(CMath.toDegrees(g.latitude), CMath.toDegrees(g.longitude));
        return;
      }
      const hit = this.pickAt(e.position), first = this.groundFirst && hit?.kind !== "site" ? ground(e.position) : null, id = first ? null : hit, g = first ?? (id ? null : ground(e.position));
      this.events.onPick(id);
      if (g) this.events.onGround(CMath.toDegrees(g.latitude), CMath.toDegrees(g.longitude));
    }, ScreenSpaceEventType.LEFT_CLICK);

    let last = 0;
    this.handler.setInputAction((e: { endPosition: Cartesian2 }) => {
      if (this.panning) return;
      const now = performance.now();
      if (now - last < 60 || this.picking) return;
      last = now;
      const id = this.pickAt(e.endPosition);
      this.viewer.canvas.style.cursor = id ? "pointer" : "";
      this.events.onHover(id ? { x: e.endPosition.x, y: e.endPosition.y, id } : null);
    }, ScreenSpaceEventType.MOUSE_MOVE);

    // Secondary-button drag pans across the ground at constant height.
    const canvas = this.viewer.canvas;
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("pointerdown", (e) => {
      if (this.touring) return;
      if (this.mode === "overview") { this.viewer.camera.cancelFlight(); this.setMode("free"); }
      this.pressed = { x: e.clientX, y: e.clientY };
      if (e.button !== 2 || this.flatMap) return;
      // Panning would leave the followed object, so the lock wins.
      if (this.mode === "follow") { if (this.orbitWhileFollowing) return; this.free(); }
      this.panning = { x: e.clientX, y: e.clientY };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      // Moving the camera by hand ends following, unless turning around the object was asked for.
      if (this.pressed && !this.panning && this.mode === "follow" && Math.hypot(e.clientX - this.pressed.x, e.clientY - this.pressed.y) > 4) {
        this.pressed = null;
        if (this.ease) { this.ease.done?.(); this.ease = null; }
        if (this.flatMap || !this.orbitWhileFollowing) this.free();
      }
      if (!this.panning) return;
      this.pan(e.clientX - this.panning.x, e.clientY - this.panning.y);
      this.panning = { x: e.clientX, y: e.clientY };
    });
    const stop = () => { this.panning = this.pressed = null; };
    canvas.addEventListener("pointerup", stop);
    canvas.addEventListener("pointercancel", stop);
    canvas.addEventListener("pointerleave", () => this.events.onHover(null));
    canvas.addEventListener("wheel", () => { if (this.touring) return; this.zoomLeft = 0; if (this.ease) { this.ease.done?.(); this.ease = null; } if (this.mode === "overview") this.setMode("free"); else if (this.mode === "follow" && !this.orbitWhileFollowing) this.free(); }, { passive: true, capture: true });
  }
  private panning: { x: number; y: number } | null = null;
  private pressed: { x: number; y: number } | null = null;

  private pan(dx: number, dy: number) {
    const cam = this.viewer.camera;
    const height = cam.positionCartographic.height;
    const look = this.centreOfView();
    const mpp = this.metresPerPixel(Cartesian3.fromRadians(look.carto.longitude, look.carto.latitude));
    const up = Cartesian3.normalize(cam.positionWC, new Cartesian3());
    // Screen "up" laid flat on the ground.
    const ahead = Cartesian3.cross(up, cam.rightWC, new Cartesian3());
    Cartesian3.normalize(ahead, ahead);
    const scale = Math.min(mpp, (height + 6.4e6) / 600);
    const arc = 1 + height / 6.4e6;
    cam.move(cam.rightWC, -dx * scale * Math.min(arc, 2));
    cam.move(ahead, dy * scale * Math.min(arc, 2));
    const at = cam.positionCartographic;
    const { heading, pitch } = cam;
    cam.setView({ destination: Cartesian3.fromRadians(at.longitude, at.latitude, height), orientation: { heading, pitch, roll: 0 } });
  }
}

function spherical(v: Cartesian3) {
  const range = Cartesian3.magnitude(v);
  return { range, az: Math.atan2(v.x, v.y), el: Math.asin(CMath.clamp(v.z / range, -1, 1)) };
}
