import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { describePlace, getForecastStatus, getLaunchSites, getStart } from "./api";
import { Home } from "./areas/Home";
import { RocketLab } from "./areas/RocketLab";
import { Satellites } from "./areas/Satellites";
import { Weather } from "./areas/Weather";
import { PlaybackClock } from "./clock";
import { lat as latText, lon as lonText } from "./format";
import { OrbitStore } from "./orbit/store";
import { type CameraMode, EarthScene } from "./scene/EarthScene";
import type { PickId } from "./scene/SimLayer";
import { type Area, type Handlers, type Layers, type Picking, type Settings as Preferences, SETTINGS, type Shell, ShellContext, useWorld } from "./shell";
import type { ForecastStatus, LaunchSite, Scenario, StartResponse } from "./types";
import { Notice } from "./ui/Glass";
import { Help } from "./ui/Help";
import { Mark } from "./ui/Logo";
import { PlaceMenu } from "./ui/PlaceMenu";
import { Search } from "./ui/Search";
import { Settings } from "./ui/Settings";
import { SiteCard } from "./ui/Sites";
import { seen, Tutorial } from "./ui/Tutorial";
import { iso, type Place, store, WorldClock } from "./world";

const AREAS: { id: Area; name: string }[] = [{ id: "rocket", name: "Rocket Lab" }, { id: "weather", name: "Weather Planning" }, { id: "satellites", name: "Satellite Explorer" }];
const LAYERS: Record<Area, Layers> = {
  home: { sats: true, rocket: false, weather: false, coverage: false, sites: false, clouds: true, landing: false }, rocket: { sats: false, rocket: true, weather: false, coverage: false, sites: true, clouds: true, landing: true },
  weather: { sats: false, rocket: false, weather: true, coverage: false, sites: true, clouds: false, landing: false }, satellites: { sats: true, rocket: false, weather: false, coverage: true, sites: false, clouds: true, landing: false },
};
const START_PLACE: Place = { lat: 28.6084, lon: -80.6043, name: "Kennedy Space Center", altitude: 3, zone: "America/New_York" };
const hashArea = (): Area => (AREAS.find((a) => `#${a.id}` === location.hash)?.id ?? "home");
/** Orbital elements say little about positions weeks away from their date. */
const ORBIT_DAYS = 14, STEP = 3 * 3600000;

export default function App() {
  const keep = useRef<{ world: WorldClock; orbits: OrbitStore; flight: PlaybackClock }>(null!);
  keep.current ??= { world: new WorldClock(), orbits: new OrbitStore(), flight: new PlaybackClock() };
  const { world, orbits, flight } = keep.current;
  const scene = useRef<EarthScene | null>(null);
  const globe = useRef<HTMLDivElement>(null), credits = useRef<HTMLDivElement>(null);
  const handlers = useRef<Partial<Record<Area, Handlers>>>({});
  const flightTime = useRef<{ now: () => number; rate: () => number } | null>(null);
  const rocket = useRef<{ scenario: Scenario | null }>({ scenario: null });

  const [start, setStart] = useState<StartResponse | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [area, setArea] = useState<Area>(hashArea);
  const [visited, setVisited] = useState<Set<Area>>(() => new Set([hashArea()]));
  const [layerSets, setLayerSets] = useState(LAYERS);
  const [place, setPlaceState] = useState<Place>(() => store.get("place", START_PLACE));
  const [picking, setPicking] = useState<Picking | null>(null);
  const [camera, setCamera] = useState<CameraMode>("overview");
  const [flat, setFlatState] = useState(false);
  const [hover, setHover] = useState<{ x: number; y: number; id: PickId } | null>(null);
  const [wanted, setWanted] = useState<Shell["wanted"]>(null);
  const [lesson, setLesson] = useState<Area | null>(null);
  const [help, setHelp] = useState(false), [preferences, setPreferences] = useState(false);
  const [settings, setSettingsState] = useState<Preferences>(() => {
    const old = store.get<Partial<Preferences>>("settings", {});
    return { ...SETTINGS, ...old, ...(old.version === SETTINGS.version ? {} : { orbit: SETTINGS.orbit, zoom: SETTINGS.zoom, version: SETTINGS.version }) };
  });
  const [notes, setNotes] = useState<HTMLElement | null>(null), [trouble, setTroubles] = useState<Shell["trouble"]>({}), [replaying, setReplaying] = useState(false);
  const [forecast, setForecast] = useState<ForecastStatus | null>(null);
  const [sites, setSites] = useState<LaunchSite[]>([]);
  const [siteId, openSite] = useState<string | null>(null);
  const layers = layerSets[area];

  useEffect(() => { getStart().then(setStart).catch((e: Error) => setProblem(e.message)); getLaunchSites().then((r) => setSites(r.sites)).catch(() => undefined); }, []);

  const go = useCallback((a: Area) => {
    setArea(a);
    setPicking(null);
    setHover(null);
    setHelp(false);
    setPreferences(false);
    openSite(null);
    setVisited((v) => new Set(v).add(a));
    history.replaceState(null, "", a === "home" ? location.pathname : `#${a}`);
  }, []);
  useEffect(() => { const f = () => go(hashArea()); addEventListener("hashchange", f); return () => removeEventListener("hashchange", f); }, [go]);

  const setPlace = useCallback((p: Place, fly = false) => {
    setPlaceState(p);
    store.set("place", p);
    if (fly) scene.current?.flyToPlace(p.lat, p.lon);
  }, []);
  const asked = useRef(0);
  const placeAt = useCallback((lat: number, lon: number, name?: string) => {
    const n = ++asked.current, p: Place = { lat: +lat.toFixed(4), lon: +lon.toFixed(4), name: name ?? `${latText(lat, 2)}, ${lonText(lon, 2)}`, altitude: null, zone: null };
    setPlace(p);
    void describePlace(lat, lon).then((d) => { if (n === asked.current) setPlace({ ...p, altitude: d.elevation_m, zone: d.time_zone }); }).catch(() => undefined);
  }, [setPlace]);
  const setLayers = useCallback((p: Partial<Layers>) => setLayerSets((x) => ({ ...x, [area]: { ...x[area], ...p } })), [area]);
  const setSettings = useCallback((p: Partial<Preferences>) => setSettingsState((x) => { const n = { ...x, ...p }; store.set("settings", n); return n; }), []);
  const setTrouble = useCallback<Shell["setTrouble"]>((k, why) => setTroubles((x) => (x[k] === why ? x : { ...x, [k]: why })), []);
  const setFlat = (v: boolean) => { setFlatState(v); scene.current?.setFlat(v); };

  // ---------- globe
  const live = useRef({ area, picking });
  live.current = { area, picking };
  useEffect(() => {
    const s = new EarthScene(globe.current!, credits.current!, flight, { now: () => flightTime.current?.now() ?? world.now(), rate: () => (flightTime.current ? flightTime.current.rate() : world.playing ? world.rate : 0) }, orbits, {
      onPick: (id) => id?.kind === "site" ? openSite(id.id) : handlers.current[live.current.area]?.pick?.(id), onGround: (a, b) => handlers.current[live.current.area]?.ground?.(a, b),
      onLocation: (a, b) => { const p = live.current.picking; setPicking(null); p?.use(a, b); }, onCameraMode: setCamera, onHover: setHover,
    });
    scene.current = s;
    if (import.meta.env.DEV) Object.assign(window, { scene: s, clock: flight, world, orbits });
    return () => { scene.current = null; s.destroy(); };
  }, [world, orbits, flight]);
  const t = useWorld(world, 1000);
  const shown = flightTime.current?.now() ?? t;
  const far = Math.abs(shown - Date.now()) > ORBIT_DAYS * 86400000;
  useEffect(() => { scene.current?.sats.setVisible(layers.sats && !far); }, [layers.sats, far]);
  useEffect(() => { scene.current?.showRocket(layers.rocket); }, [layers.rocket, area]);
  useEffect(() => { scene.current?.sites.set(sites); }, [sites]);
  useEffect(() => { scene.current?.sites.show(layers.sites); }, [layers.sites, sites]);
  useEffect(() => { scene.current?.sites.choose(siteId); }, [siteId, sites]);
  useEffect(() => { scene.current?.setPicking(!!picking); }, [picking]);
  useEffect(() => { scene.current?.setPlace(place.lat, place.lon, area !== "rocket"); }, [place, area]);
  useEffect(() => { const s = scene.current; if (s) { s.shade = settings.shade; s.orbitWhileFollowing = settings.orbit; } }, [settings]);
  useEffect(() => {
    const f = (e: KeyboardEvent) => { if (!e.ctrlKey && !e.metaKey && !(e.target as HTMLElement).closest?.("input, select, textarea, .modal")) { if (e.key === "+" || e.key === "=") scene.current?.zoomBy(0.8); if (e.key === "-") scene.current?.zoomBy(1.25); } };
    addEventListener("keydown", f);
    return () => removeEventListener("keydown", f);
  }, []);

  // Clouds are the forecast for the time on the clock. Without a forecast for that time there are none.
  useEffect(() => { const load = () => void getForecastStatus().then(setForecast).catch((e: Error) => setTrouble("clouds", e.message)); load(); const id = setInterval(load, 20 * 60000); return () => clearInterval(id); }, [setTrouble]);
  const stepped = Math.round(shown / STEP) * STEP, covered = !!forecast && stepped >= Date.parse(forecast.first_utc) && stepped <= Date.parse(forecast.last_utc);
  useEffect(() => {
    const why = replaying ? "Not shown for documented flights." : forecast && !covered ? "No forecast for this time." : null, on = layers.clouds && covered && !replaying;
    if (forecast) setTrouble("clouds", why);
    void scene.current?.clouds.set(on ? iso(stepped) : null).catch((e: Error) => setTrouble("clouds", e.message));
  }, [layers.clouds, covered, replaying, stepped, forecast, setTrouble]);
  const first = useRef(true), left = useRef<Area>(area);
  useEffect(() => {
    const s = scene.current;
    if (!s) return;
    s.setSubject(area === "rocket" ? "flight" : area === "weather" ? "place" : "satellite");
    s.fill = area === "home" ? 0.8 : 0.62;
    // After a close view of a flight, weather and satellites start with the whole Earth again.
    // The globe has another size on the opening view, so it is framed after the layout has changed.
    const still = first.current;
    s.setTour(area === "home");
    if (area !== "home" && (still || left.current === "home" || (area !== "rocket" && s.height() < 3e6))) requestAnimationFrame(() => requestAnimationFrame(() => s.resetView(!still)));
    if (!seen(area)) setLesson(area);
    left.current = area;
    first.current = false;
  }, [area]);

  const shell = useMemo<Shell>(() => ({
    scene, world, orbits, start, area, go, place, setPlace, placeAt, layers, setLayers, picking, setPicking, camera, flat, setFlat, handlers, flightTime, rocket, wanted, sites, openSite,
    openRocket: (what) => { setWanted((w) => ({ ...what, n: (w?.n ?? 0) + 1 })); go("rocket"); }, help: () => setHelp(true), openSettings: () => setPreferences(true), teach: () => setLesson(area),
    settings, setSettings, notes, trouble, setTrouble, setReplaying,
  }), [settings, setSettings, notes, trouble, setTrouble, world, orbits, start, area, go, place, setPlace, placeAt, layers, setLayers, picking, camera, flat, wanted, sites]);
  const site = sites.find((x) => x.id === siteId);

  const tip = hover && (hover.id.kind === "sat" ? orbits.get(hover.id.id)?.name : hover.id.kind === "place" ? place.name : hover.id.kind === "site" ? siteTip(sites, hover.id.id) : handlers.current[area]?.describe?.(hover.id));
  return (
    <ShellContext.Provider value={shell}>
      <div className="app" data-area={area}>
        <main className="stage-view">
          <div className="globe" ref={globe} />
          <div className="credits" ref={credits} />
          {tip && area !== "home" && <div className="tip" style={{ left: hover!.x, top: hover!.y }}>{tip}</div>}
        </main>
        <header className="top">
          <h1><button type="button" className="brand" aria-label="Legion, opening view" onClick={() => go("home")} aria-current={area === "home" ? "page" : undefined}><Mark /><span>Legion</span></button></h1>
          <nav aria-label="Work areas">{AREAS.map((a) => <button key={a.id} type="button" aria-current={area === a.id ? "page" : undefined} onClick={() => go(a.id)}>{a.name}</button>)}</nav>
          <Search />
          {area !== "home" && <PlaceMenu />}
          <button type="button" className="help" onClick={() => setHelp(true)}>Help</button>
        </header>
        <div className="notes" ref={setNotes} />
        {problem && <Notice tone="error" title="The service did not answer" id={problem}>{problem}</Notice>}
        {picking && <p className="pick-bar glass" role="status">{picking.text} <button type="button" className="link" onClick={() => setPicking(null)}>Cancel</button></p>}
        {layers.sats && far && <Notice id="far" title="Satellites are not drawn">Their orbits are only good for about {ORBIT_DAYS} days around today.</Notice>}
        {area === "home" && <Home />}
        <RocketLab active={area === "rocket"} clock={flight} />
        {(visited.has("weather") || layers.weather) && <Weather active={area === "weather"} />}
        {(visited.has("satellites") || (layers.coverage && area === "satellites")) && <Satellites active={area === "satellites"} />}
        {site && <SiteCard key={site.id} site={site} onClose={() => openSite(null)} />}
        {help && <Help onClose={() => setHelp(false)} />}
        {lesson === area && <Tutorial key={area} area={area} onClose={() => setLesson(null)} />}
        {preferences && <Settings onClose={() => setPreferences(false)} />}
      </div>
    </ShellContext.Provider>
  );
}

const siteTip = (sites: LaunchSite[], id: string) => { const x = sites.find((q) => q.id === id); return x && `${x.name}, ${x.country}. Click for details.`; };
