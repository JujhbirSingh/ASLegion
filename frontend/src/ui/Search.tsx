import { useEffect, useMemo, useRef, useState } from "react";
import { call, type FoundPlace, searchPlaces } from "../api";
import type { Omm } from "../orbit/math";
import { useOrbits } from "../orbit/store";
import { listSaved } from "../scenario";
import { useShell } from "../shell";
import type { CaseId } from "../types";
import { Icon } from "./Glass";

const CASES: [CaseId, string][] = [["apollo9", "Apollo 9, 1969"], ["challenger", "Challenger, 1986"], ["columbia", "Columbia, 2003"], ["starship15", "Starship Flight 15, 2026"]];

interface Hit { key: string; kind: string; name: string; detail: string; run: () => void }

/** One search box for everything that can be opened: places, satellites, launch sites, rockets, documented flights and commands. */
export function Search() {
  const s = useShell(), o = useOrbits(s.orbits), box = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(""), [open, setOpen] = useState(false), [at, setAt] = useState(0);
  const [places, setPlaces] = useState<FoundPlace[]>([]), [more, setMore] = useState<Omm[]>([]), [busy, setBusy] = useState(false);
  const q = text.trim();

  useEffect(() => {
    setPlaces([]); setMore([]); setAt(0);
    if (q.length < 3) return;
    const ctl = new AbortController();
    const id = setTimeout(() => {
      setBusy(true);
      void Promise.allSettled([
        searchPlaces(q, ctl.signal).then((p) => setPlaces(p.slice(0, 5))),
        call<{ records: Omm[] }>(`/api/orbits/find?q=${encodeURIComponent(q)}`, { signal: ctl.signal }).then((r) => setMore(r.records.slice(0, 40))),
      ]).then(() => { if (!ctl.signal.aborted) setBusy(false); });
    }, 450);
    return () => { clearTimeout(id); ctl.abort(); setBusy(false); };
  }, [q]);

  const hits = useMemo<Hit[]>(() => {
    if (!q) return [];
    const out: Hit[] = [], low = q.toLowerCase(), done = () => { setOpen(false); setText(""); };
    const pair = q.match(/^(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)$/);
    const toPlace = (lat: number, lon: number) => { if (s.area === "home") s.go("weather"); s.scene.current?.flyToPlace(lat, lon); };
    if (pair && Math.abs(+pair[1]) <= 89 && Math.abs(+pair[2]) <= 180) out.push({ key: "xy", kind: "Coordinates", name: q, detail: "Latitude, longitude", run: () => { s.placeAt(+pair[1], +pair[2]); toPlace(+pair[1], +pair[2]); done(); } });
    const add = (kind: string, name: string, detail: string, words: string, run: () => void) => { if (`${name} ${words}`.toLowerCase().includes(low)) out.push({ key: `${kind}${name}`, kind, name, detail, run: () => { run(); done(); } }); };
    if (low.length > 1) {
      add("Work area", "Rocket Lab", "Build and fly a rocket", "simulate builder", () => s.go("rocket"));
      add("Work area", "Weather Planning", "Forecast and launch times", "wind cloud storm launch planning", () => s.go("weather"));
      add("Work area", "Satellite Explorer", "Orbits, coverage and links", "coverage radio laser signals", () => s.go("satellites"));
      for (const [id, name] of CASES) add("Documented flight", name, "Opens the replay", "historical replay", () => s.openRocket({ case: id }));
      for (const x of s.start?.examples ?? []) add("Example rocket", x.scenario.name, "Opens in the builder", "demo", () => s.openRocket({ id: x.id }));
      for (const g of s.start?.orbit_groups ?? []) add("Satellite group", g.name, s.orbits.on.includes(g.id) ? "Hide it on the globe" : "Show it on the globe", "", () => { s.orbits.toggle(g.id); if (s.area !== "satellites") s.go("satellites"); });
      add("Command", "Build a rocket", "Opens the builder", "new customizer", () => s.openRocket({ view: "build" }));
      add("Command", "Example rockets", "Opens the demos", "demos", () => s.openRocket({ view: "demos" }));
      add("Command", "Go to the present", "Sets the clock to now", "time now", () => s.world.present());
      add("Command", "Reset the view", "North up, the whole Earth", "camera recenter", () => s.scene.current?.resetView());
      add("Command", s.flat ? "3D globe" : "2D map", "Changes the map", "flat", () => s.setFlat(!s.flat));
      add("Command", "Use my current location", "Asks the browser", "gps", () => navigator.geolocation?.getCurrentPosition((p) => { s.placeAt(p.coords.latitude, p.coords.longitude, "My location"); toPlace(p.coords.latitude, p.coords.longitude); }));
      for (const [k, name] of [["clouds", "Clouds"], ["weather", "Weather"], ["sats", "Satellites"], ["rocket", "Rocket flight"], ["sites", "Launch sites"]] as const) add("Map layer", name, s.layers[k] ? "Hide it" : "Show it", "layer toggle", () => s.setLayers({ [k]: !s.layers[k] }));
      add("Command", "Settings", "Camera, look and data", "preferences follow shadow", s.openSettings);
      add("Command", "Help", "How to use the globe, and sources", "guide about data", s.help);
      if (out.length > 7) out.length = 7;
    }
    for (const r of listSaved().filter((x) => x.name.toLowerCase().includes(low)).slice(0, 3)) out.push({ key: `r${r.name}`, kind: "Saved rocket", name: r.name, detail: "Opens in Rocket Lab", run: () => { s.openRocket({ saved: r.name }); done(); } });
    const show = (id: number) => { s.orbits.setFocus(id); if (s.area !== "satellites") s.go("satellites"); setTimeout(() => void s.scene.current?.follow(), 700); done(); };
    const ids = new Set<number>();
    for (const x of o.sats) { if (x.name.toLowerCase().includes(low) || String(x.id) === q) { ids.add(x.id); out.push({ key: `s${x.id}`, kind: "Satellite", name: x.name, detail: `No. ${x.id}`, run: () => show(x.id) }); } if (ids.size >= 5) break; }
    for (const x of more) { const id = Number(x.NORAD_CAT_ID); if (ids.has(id) || ids.size >= 8) continue; ids.add(id); out.push({ key: `s${id}`, kind: "Satellite", name: String(x.OBJECT_NAME), detail: `No. ${id}, from the full catalogue`, run: () => show(s.orbits.add(x)) }); }
    for (const x of s.sites.filter((v) => v.name.toLowerCase().includes(low)).slice(0, 4)) out.push({ key: `l${x.id}`, kind: x.kind === "centre" ? "Space centre" : "Launch site", name: x.name, detail: x.country, run: () => { s.setLayers({ sites: true }); s.openSite(x.id); s.scene.current?.flyToPlace(x.lat_deg, x.lon_deg, 5e6); done(); } });
    for (const p of places) out.push({ key: `p${p.latitude_deg}${p.longitude_deg}`, kind: "Place", name: p.name, detail: p.region, run: () => { s.setPlace({ lat: p.latitude_deg, lon: p.longitude_deg, name: p.name, altitude: p.elevation_m, zone: p.time_zone }); toPlace(p.latitude_deg, p.longitude_deg); done(); } });
    return out;
  }, [q, o.generation, places, more, s]);

  useEffect(() => { const f = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); }; addEventListener("pointerdown", f); return () => removeEventListener("pointerdown", f); }, []);
  return (
    <div className="search" ref={box}>
      <Icon name="search" />
      <input role="combobox" aria-expanded={open && !!q} aria-controls="search-hits" aria-activedescendant={open && hits[at] ? `hit-${at}` : undefined} aria-label="Search places, satellites, rockets and commands" placeholder="Search" value={text}
        onFocus={() => setOpen(true)} onChange={(e) => { setText(e.target.value); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
          if (e.key === "ArrowDown") { e.preventDefault(); setAt(Math.min(hits.length - 1, at + 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setAt(Math.max(0, at - 1)); }
          if (e.key === "Enter") hits[at]?.run();
        }} />
      {open && q && <ul id="search-hits" role="listbox" aria-label="Results" className="glass">
        {hits.map((h, i) => <li key={h.key} role="option" id={`hit-${i}`} aria-selected={i === at}><button type="button" tabIndex={-1} onClick={h.run}><strong>{h.name}</strong><span>{h.kind}. {h.detail}</span></button></li>)}
        {!hits.length && <li className="hint">{busy || q.length < 3 ? (q.length < 3 ? "Type at least three letters." : "Searching…") : "Nothing found."}</li>}
      </ul>}
    </div>
  );
}
