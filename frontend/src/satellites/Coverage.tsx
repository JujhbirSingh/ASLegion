import { useEffect, useRef, useState } from "react";
import { Explain } from "../ui/Glass";
import { lat, lon, metres, number } from "../format";
import type { OrbitStore } from "../orbit/store";
import { COUNT_COLOUR, countAlpha, countBands } from "../scene/MapLayers";
import { useShell, useStep } from "../shell";
import { zoned } from "../world";
import { useKept } from "./common";

type CountMap = { ms: number; step: number; rows: number; cols: number; counts: Uint16Array; max: number; share: number; satellites: number };
type Sky = { ms: number; to: number; now: { id: number; el: number; az: number; range: number; until: number | null }[]; changes: { t: number; id: number; rises: boolean; visible: number }[] };
const STEPS = [1.5, 3, 5];

/** How many satellites stand above a chosen elevation, counted cell by cell over the Earth. */
export function Coverage({ o, shown }: { o: OrbitStore; shown: boolean }) {
  const s = useShell(), { scene, world } = s, t = useStep(world, 30000);
  const [set, put] = useKept("coverage", { step: 3, who: "selected", working: false });
  const [map, setMap] = useState<CountMap | null>(null), [cell, setCell] = useState<{ south: number; west: number } | null>(null), [sky, setSky] = useState<Sky | null>(null), [problem, setProblem] = useState<string | null>(null);
  const who = set.who === "selected" || o.on.includes(set.who) ? set.who : "selected", minEl = o.minEl;
  useEffect(() => { if (set.working && who !== "selected") void o.loadStatus(who).catch((e: Error) => setProblem(e.message)); }, [set.working, who, o]);
  const ids = () => {
    if (who === "selected") return o.selected;
    const st = o.status.get(who)?.status;
    return o.ids(who).filter((id) => !set.working || !st || st[String(id)]?.[0] === "+");
  };
  const key = `${o.generation}|${who}|${who === "selected" ? o.selected.join() : ""}|${set.working && o.status.has(who)}|${minEl}|${set.step}`;

  // One request at a time. A newer time waits for the running one.
  const busy = useRef(false), wish = useRef(""), live = useRef(shown);
  live.current = shown;
  const [turn, again] = useState(0);
  useEffect(() => {
    if (!shown) { scene.current?.coverage.set(null); return; }
    wish.current = `${key}|${t}`;
    if (busy.current) return;
    busy.current = true;
    const mine = wish.current;
    void o.ask("coverage", { ms: t, minEl, step: set.step, only: ids() }).then((m) => { if (live.current) { setMap(m); scene.current?.coverage.set(m); } }).catch((e: Error) => setProblem(e.message))
      .finally(() => { busy.current = false; if (wish.current !== mine) again((n) => n + 1); });
  }, [key, t, turn, shown]);
  useEffect(() => { live.current = shown; return () => { live.current = false; scene.current?.coverage.set(null); scene.current?.markCell(null); }; }, [scene]);
  useEffect(() => { const x = scene.current; if (x) x.groundFirst = shown; return () => { if (x) x.groundFirst = false; }; }, [shown, scene]);

  // ---------- one cell
  s.handlers.current.satellites = { ...s.handlers.current.satellites, ground: (a, b) => setCell({ south: Math.min(90 - set.step, Math.floor((a + 90) / set.step) * set.step - 90), west: Math.min(180 - set.step, Math.floor((b + 180) / set.step) * set.step - 180) }) };
  useEffect(() => { setCell(null); }, [set.step]);
  useEffect(() => { scene.current?.markCell(cell ? { ...cell, step: set.step } : null); }, [cell, set.step, scene]);
  const slow = useStep(world, 5 * 60000), centre = cell && { lat: cell.south + set.step / 2, lon: cell.west + set.step / 2 };
  useEffect(() => {
    setSky(null);
    if (!centre) return;
    let on = true;
    void o.ask("sky", { site: { ...centre, alt: 0 }, minEl, ms: world.now(), minutes: 30, only: ids() }).then((x) => { if (on) setSky(x); }).catch((e: Error) => setProblem(e.message));
    return () => { on = false; };
  }, [cell, key, slow]);

  const bands = map ? countBands(map.max) : [], name = (id: number) => o.get(id)?.name ?? String(id), zone = s.place.zone;
  const bandText = (b: number, i: number) => { const top = i === bands.length - 1 ? map!.max : bands[i + 1] - 1; return top <= b ? `${b}` : `${b} to ${top}`; };
  const count = map && centre ? map.counts[Math.floor((90 - centre.lat) / map.step) * map.cols + Math.floor((centre.lon + 180) / map.step)] : null;
  return (
    <>
      <section>
        <h2>Visibility coverage</h2>
        <p>How many satellites each place can see, from public orbital data.</p>
        <div className="grid2">
          <div className="field"><label htmlFor="cov-who">Count</label><select id="cov-who" value={who} onChange={(e) => put({ who: e.target.value })}><option value="selected">My selected satellites</option>{o.on.map((g) => <option key={g} value={g}>{o.groups.get(g)?.info?.label ?? g}</option>)}</select></div>
          <div className="field"><label htmlFor="cov-step">Cell size</label><select id="cov-step" value={set.step} onChange={(e) => put({ step: +e.target.value })}>{STEPS.map((v) => <option key={v} value={v}>{v}°, about {Math.round((v * 111) / 10) * 10} km</option>)}</select></div>
        </div>
        <div className="field gap"><label htmlFor="cov-el">At least <output>{minEl}°</output> above the horizon</label><input id="cov-el" type="range" min={0} max={80} step={1} value={minEl} onChange={(e) => o.setMinEl(+e.target.value)} /></div>
        {who !== "selected" && <div className="check"><input type="checkbox" id="cov-op" checked={set.working} onChange={(e) => put({ working: e.target.checked })} /><label htmlFor="cov-op">Only satellites marked operational</label></div>}
        <div className="check"><input type="checkbox" id="cov-foot" checked={o.footprints} onChange={(e) => o.set({ footprints: e.target.checked })} /><label htmlFor="cov-foot">Outline each selected satellite’s area</label></div>
        {!o.on.includes("starlink") && <button type="button" className="primary full" onClick={() => { o.toggle("starlink"); put({ who: "starlink" }); }}>Count Starlink</button>}
        {who === "starlink" && o.groups.get("starlink")?.state === "loading" && <p className="hint" role="status">Loading Starlink…</p>}
        {problem && <p className="error">{problem}</p>}
        {!shown && <p className="warn">The coverage layer is off. <button type="button" className="link" onClick={() => s.setLayers({ coverage: true })}>Turn it on</button></p>}
      </section>
      {map && shown && <section>
        <h3>{zoned(map.ms, zone)}</h3>
        <p><strong>{number(map.share * 100)} %</strong> of the Earth sees at least one of {map.satellites} {map.satellites === 1 ? "satellite" : "satellites"}. The most in one cell is {map.max}.</p>
        {map.max > 0 && <div className="count-key">{bands.map((b, i) => <span key={b}><i style={{ background: COUNT_COLOUR, opacity: countAlpha(bands, b) }} />{bandText(b, i)}</span>)}</div>}
      </section>}
      <section>
        <h3>{centre ? `Cell at ${lat(centre.lat, 1)}, ${lon(centre.lon, 1)}` : "One place"}</h3>
        {!centre ? <p className="hint">Click the globe to choose a cell.</p> : <>
          {count !== null && <p>{count} in view at the centre of this cell.</p>}
          {!sky ? <p className="hint" role="status">Working it out…</p> : <>
            {sky.now.length ? <table><caption>In view at {zoned(sky.ms, zone)}</caption><thead><tr><th>Satellite</th><th>Elevation</th><th>Distance</th><th>Leaves in</th></tr></thead><tbody>{sky.now.slice(0, 25).map((x) => <tr key={x.id}><th scope="row"><button type="button" className="link" onClick={() => o.setFocus(x.id)}>{name(x.id)}</button></th><td>{Math.round(x.el)}°</td><td>{metres(x.range)}</td><td>{x.until ? `${Math.max(0, Math.round((x.until - sky.ms) / 60000))} min` : "Over 30 min"}</td></tr>)}</tbody></table> : <p className="hint">None is in view now.</p>}
            {sky.now.length > 25 && <p className="hint">The highest 25 of {sky.now.length}.</p>}
            <details className="more" open={sky.now.length < 6}><summary>Changes in the next 30 minutes<span>{sky.changes.length}</span></summary><table><tbody>{sky.changes.slice(0, 40).map((c, i) => <tr key={i}><td><button type="button" className="link" onClick={() => world.seek(c.t)}>{zoned(c.t, zone, true)}</button></td><th scope="row">{name(c.id)}</th><td>{c.rises ? "rises" : "sets"}</td><td>{c.visible} in view</td></tr>)}</tbody></table>{sky.changes.length > 40 && <p className="hint">The first 40 changes.</p>}</details>
          </>}
        </>}
      </section>
      <p className="hint">In view does not mean there is service.</p>
      <Explain>Capacity, ground stations, licences and the operator’s own choices are not in public orbital data. No public source of Starlink availability is connected, so none is shown.</Explain>
    </>
  );
}
