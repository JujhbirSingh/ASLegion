import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Explain } from "../ui/Glass";
import { call } from "../api";
import { compass, lat, lon, metres, number, speed, utc } from "../format";
import { look, motion, type Window } from "../orbit/math";
import { OLD_DAYS, OPS, type OrbitStore, orbitShape, type Sat, STALE_HOURS } from "../orbit/store";
import { useShell, useWorld } from "../shell";
import { ago, zoned } from "../world";
import { siteOf, span } from "./common";

const STATES = [["", "Any status"], ["+", "Operational"], ["-", "Not operational"], ["D", "Decayed"], ["?", "Unknown"]] as const;
const statusOf = (o: OrbitStore, s: Sat) => { for (const v of o.status.values()) { const x = v.status[String(s.id)]; if (x) return x; } return null; };

export function Groups({ o }: { o: OrbitStore }) {
  const { start } = useShell();
  return (
    <section>
      <h3>Groups on the globe</h3>
      <ul className="groups">{(start?.orbit_groups ?? []).map((g) => {
        const on = o.on.includes(g.id), l = o.groups.get(g.id), age = l?.info ? Date.now() - Date.parse(l.info.fetched_at_utc) : 0;
        return (
          <li key={g.id}><label><input type="checkbox" checked={on} onChange={() => o.toggle(g.id)} />{g.name}</label>
            {on && l && <span className="hint">{l.state === "loading" ? "Loading…" : l.state === "failed" ? <>{l.error} <button type="button" className="link" onClick={() => void o.load(g.id)}>Try again</button></> : `${l.info!.records.length}, fetched ${ago(age)} ago`}</span>}
            {on && l?.info && (age > STALE_HOURS * 3600000 || l.info.problem) && <p className="warn">Stale data. {l.info.problem} An earlier copy is shown.</p>}
          </li>
        );
      })}</ul>
      {o.on.includes("starlink") && <div className="check"><input type="checkbox" id="sup" checked={o.supplemental} onChange={(e) => o.setSupplemental(e.target.checked)} /><label htmlFor="sup">Use supplemental data for Starlink</label><p className="hint">Fitted by CelesTrak to positions the operator publishes.{o.groups.get("starlink")?.info?.supplemental ? " They are in use now." : ""}</p></div>}
      <p className="hint">Orbital data from <a href="https://celestrak.org" target="_blank" rel="noreferrer">CelesTrak</a>, kept for about two hours.</p>
    </section>
  );
}

export function Finder({ o, onFocus }: { o: OrbitStore; onFocus: (id: number) => void }) {
  const [q, setQ] = useState(""), [group, setGroup] = useState(""), [state, setState] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { if (!state) return; setProblem(null); for (const g of group ? [group] : o.on) void o.loadStatus(g).catch((e: Error) => setProblem(e.message)); }, [state, group, o, o.on]);
  const hits = useMemo(() => {
    const low = q.trim().toLowerCase(), inGroup = group ? new Set(o.ids(group)) : null;
    return o.sats.filter((s) => {
      if (inGroup && !inGroup.has(s.id)) return false;
      if (low && !s.name.toLowerCase().includes(low) && !String(s.id).startsWith(low)) return false;
      if (!state) return true;
      const c = statusOf(o, s)?.[0] ?? "";
      return state === "?" ? !c : c === state;
    });
  }, [q, group, state, o, o.version]);
  return (
    <section>
      <h3>Find a satellite</h3>
      <div className="field"><label htmlFor="sat-q">Name or catalogue number</label><input id="sat-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="grid2 gap">
        <div className="field"><label htmlFor="sat-g">Group</label><select id="sat-g" value={group} onChange={(e) => setGroup(e.target.value)}><option value="">All groups shown</option>{o.on.map((g) => <option key={g} value={g}>{o.groups.get(g)?.info?.label ?? g}</option>)}</select></div>
        <div className="field"><label htmlFor="sat-s">Status</label><select id="sat-s" value={state} onChange={(e) => setState(e.target.value)}>{STATES.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></div>
      </div>
      {problem && <p className="error">{problem}</p>}
      {state && <p className="hint">Status from CelesTrak. Decayed objects rarely have current data.</p>}
      <ul className="sat-list">{hits.slice(0, 40).map((s) => <li key={s.id} className={o.focus === s.id ? "on" : undefined}><button type="button" onClick={() => onFocus(s.id)}><strong>{s.name}</strong><span>{s.id}</span></button></li>)}</ul>
      <p className="hint">{hits.length > 40 ? `40 of ${hits.length} shown. Type more of the name.` : `${hits.length} found.`} The top search covers the whole catalogue.</p>
    </section>
  );
}

interface Cat { record: Record<string, string | number | null>; problem: string | null }
const KINDS: Record<string, string> = { PAY: "Payload", "R/B": "Rocket body", DEB: "Debris", UNK: "Unknown" };

export function Card({ o, sat, passes, onFollow }: { o: OrbitStore; sat: Sat; passes: Window[] | null; onFollow: () => void }) {
  const s = useShell(), t = useWorld(s.world, 500), st = s.scene.current?.sats.state(sat.id), m = st && motion(st), k = orbitShape(sat), zone = s.place.zone;
  const [cat, setCat] = useState<Cat | string | null>(null);
  useEffect(() => {
    setCat(null);
    const c = new AbortController();
    call<Cat>(`/api/orbits/catalogue/${sat.id}`, { signal: c.signal }).then(setCat).catch((e: Error) => { if (!c.signal.aborted) setCat(e.message); });
    return () => c.abort();
  }, [sat.id]);
  const r = cat && typeof cat !== "string" ? cat.record : null, age = t - sat.epoch, old = Math.abs(age) > OLD_DAYS * 86400000, g = o.groups.get(sat.group)?.info, sky = st && look(siteOf(s.place), st);
  const ahead = passes?.filter((p) => p.to > t) ?? [], next = ahead[0], row = (a: string, b: ReactNode) => <div><dt>{a}</dt><dd>{b}</dd></div>;
  return (
    <section className="sat-card">
      <div className="head-row"><h2>{sat.name}</h2><button type="button" className="close" aria-label="Deselect" onClick={() => o.drop(sat.id)}>×</button></div>
      <div className="row"><button type="button" className="primary" aria-pressed={s.camera === "follow"} onClick={onFollow}>Follow</button><button type="button" className="quiet" onClick={() => s.scene.current?.free()}>Free camera</button></div>
      <h3>Predicted position</h3>
      {m ? <dl className="confirm">
        {row("Altitude", metres(m.alt))}{row("Over", `${lat(m.lat, 2)}, ${lon(m.lon, 2)}`)}{row("Speed", speed(m.orbitalSpeed))}{row("Heading", `${Math.round(m.course)}° ${compass(m.course)}`)}
        {row(`From ${s.place.name}`, sky!.el > 0 ? `${number(sky!.el)}° above the horizon, ${compass(sky!.az)}` : "Below the horizon")}
        {row("Next pass", !passes ? "Calculating…" : !next ? "None in the next 2 days" : next.from < t ? (next.openEnd ? "In view for at least 2 days" : `In view until ${zoned(next.to, zone)}`) : `${zoned(next.from, zone)}, up to ${Math.round(next.peakEl)}°`)}
      </dl> : <p className="hint">No position for this time.</p>}
      {old && <p className="warn">Old orbital data, so the position can be off by many kilometres.</p>}
      <Explain label={`Orbital data from ${ago(age)} ${age >= 0 ? "before" : "after"} this time`}>Calculated with SGP4 from elements of {utc(new Date(sat.epoch).toISOString())}. It is not a signal from the satellite.</Explain>
      <h3>Orbit and record</h3>
      <dl className="confirm">
        {row("Catalogue number", sat.id)}{row("Designator", String(sat.omm.OBJECT_ID ?? "Unknown"))}{row("Group", g?.label ?? "From the search")}
        {row("Type", r ? KINDS[String(r.OBJECT_TYPE)] ?? "Unknown" : typeof cat === "string" ? cat : "Loading…")}
        {r && row("Status", OPS[String(r.OPS_STATUS_CODE ?? "")] ?? "Unknown")}{r && row("Launched", r.LAUNCH_DATE ? `${r.LAUNCH_DATE}, site ${r.LAUNCH_SITE ?? "unknown"}` : "Unknown")}{r && row("Owner", r.OWNER ?? "Unknown")}
        {row("Inclination", `${number(Number(sat.omm.INCLINATION))}°`)}{row("Eccentricity", Number(sat.omm.ECCENTRICITY).toFixed(5))}{row("Period", `${number(k.period_s / 60)} min`)}{row("Apogee, perigee", `${metres(k.apogee_m)}, ${metres(k.perigee_m)}`)}
        {row("Source", g ? <a href={g.url} target="_blank" rel="noreferrer">{g.supplemental ? "CelesTrak supplemental" : "CelesTrak GP"}</a> : "CelesTrak GP")}
      </dl>
      {ahead.length > 0 && <details className="more"><summary>Passes over {s.place.name}<span>{ahead.length}</span></summary>
        <table><thead><tr><th>Starts</th><th>Lasts</th><th>Highest</th></tr></thead><tbody>{ahead.slice(0, 12).map((p) => <tr key={p.from}><th scope="row"><button type="button" className="link" onClick={() => s.world.seek(p.from)}>{zoned(p.from, zone)}</button></th><td>{p.openEnd ? "Beyond this list" : span(p.to - p.from)}</td><td>{Math.round(p.peakEl)}°</td></tr>)}</tbody></table>
        <Explain>At least 10° above the horizon. It may be too faint to see.</Explain></details>}
    </section>
  );
}

/** The chosen satellite in a few lines, at the bottom of the panel. */
export function SatFoot({ o, sat }: { o: OrbitStore; sat: Sat }) {
  const s = useShell();
  useWorld(s.world, 500);
  const st = s.scene.current?.sats.state(sat.id), m = st && motion(st);
  return <><p className="t-clock">{sat.name}</p>{m ? <dl><div><dt>Altitude</dt><dd>{metres(m.alt)}</dd></div><div><dt>Speed</dt><dd>{speed(m.orbitalSpeed)}</dd></div><div><dt>Over</dt><dd>{lat(m.lat, 2)}, {lon(m.lon, 2)}</dd></div></dl> : <p className="t-sub">No position for this time.</p>}
    <p className="t-sub">Predicted from public data.{o.selected.length > 1 ? ` ${o.selected.length} satellites selected.` : ""}</p></>;
}

export function Compare({ o, onFocus }: { o: OrbitStore; onFocus: (id: number) => void }) {
  const s = useShell();
  useWorld(s.world, 1000);
  const list = o.selected.map((id) => o.get(id)).filter((x): x is Sat => !!x);
  if (list.length < 2) return null;
  return (
    <section>
      <h3>Selected satellites</h3>
      <div className="table-scroll"><table>
        <thead><tr><th>Name</th><th>Altitude</th><th>Speed</th><th>Inclination</th><th>Period</th><th>Elevation here</th><th /></tr></thead>
        <tbody>{list.map((x) => {
          const st = s.scene.current?.sats.state(x.id), m = st && motion(st), l = st && look(siteOf(s.place), st);
          return <tr key={x.id} className={o.focus === x.id ? "on" : undefined}><th scope="row"><button type="button" className="link" onClick={() => onFocus(x.id)}>{x.name}</button></th><td>{m ? metres(m.alt) : "?"}</td><td>{m ? speed(m.orbitalSpeed) : "?"}</td><td>{number(Number(x.omm.INCLINATION))}°</td><td>{number(orbitShape(x).period_s / 60)} min</td><td>{l ? `${Math.round(l.el)}°` : "?"}</td><td><button type="button" className="link" aria-label={`Remove ${x.name}`} onClick={() => o.drop(x.id)}>×</button></td></tr>;
        })}</tbody>
      </table></div>
      <p className="hint">Up to eight at once.</p>
    </section>
  );
}
