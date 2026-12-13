import { useState } from "react";
import { describePlace } from "../api";
import { lat, lon } from "../format";
import { SITE_COLOURS, SITE_KINDS } from "../scene/SiteLayer";
import { useShell } from "../shell";
import type { LaunchSite } from "../types";

const KINDS = Object.keys(SITE_KINDS) as LaunchSite["kind"][];
const count = (s: LaunchSite) => (s.kind === "centre" ? "No launches" : `${s.launches.toLocaleString("en-GB")} ${s.launches === 1 ? "launch" : "launches"}`);

/** Every launch site as a box to click. */
export function SiteBoxes({ onPick, centres = true, chosen }: { onPick: (s: LaunchSite) => void; centres?: boolean; chosen?: string | null }) {
  const s = useShell(), [q, setQ] = useState("");
  const low = q.trim().toLowerCase(), list = s.sites.filter((x) => (centres || x.kind !== "centre") && `${x.name} ${x.country} ${x.codes.join(" ")}`.toLowerCase().includes(low));
  return (
    <div className="site-boxes">
      <input type="search" aria-label="Filter launch sites" placeholder="Filter by name or country" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul>{list.map((x) => (
        <li key={x.id}><button type="button" aria-pressed={x.id === chosen} style={{ borderLeftColor: SITE_COLOURS[x.kind] }} title={SITE_KINDS[x.kind]} onClick={() => onPick(x)}><strong>{x.name}</strong><span>{x.country}. {count(x)}</span></button></li>
      ))}</ul>
      {!list.length && <p className="hint">No launch site matches.</p>}
      <p className="hint">{KINDS.filter((k) => centres || k !== "centre").map((k) => <span key={k} className="site-key"><i style={{ background: SITE_COLOURS[k] }} />{SITE_KINDS[k]}</span>)}</p>
    </div>
  );
}

/** What is known about one site, and what to do with it. */
export function SiteCard({ site, onClose }: { site: LaunchSite; onClose: () => void }) {
  const s = useShell(), [busy, setBusy] = useState(false);
  const launch = async () => {
    setBusy(true);
    const d = await describePlace(site.lat_deg, site.lon_deg).catch(() => ({ elevation_m: null, time_zone: null }));
    setBusy(false);
    s.openRocket({ site: { place: { lat: site.lat_deg, lon: site.lon_deg, name: site.name, altitude: d.elevation_m, zone: d.time_zone }, time: null } });
    onClose();
  };
  return (
    <section className="site-card glass" aria-label={site.name}>
      <header><div><p className="kind">{SITE_KINDS[site.kind]}</p><h3>{site.name}</h3></div><button type="button" className="close" aria-label="Close" onClick={onClose}>×</button></header>
      {site.note && <p>{site.note}</p>}
      <dl>
        <div><dt>Country or area</dt><dd>{site.country}</dd></div>
        <div><dt>Position</dt><dd>{lat(site.lat_deg, 2)}, {lon(site.lon_deg, 2)}</dd></div>
        {site.kind !== "centre" && <>
          <div><dt>Launches to orbit</dt><dd>{site.launches.toLocaleString("en-GB")}, including failures</dd></div>
          <div><dt>First and last</dt><dd>{site.first === site.last ? site.first : `${site.first} to ${site.last}`}</dd></div>
          <div><dt>Rockets, recent</dt><dd>{site.rockets.join(", ")}</dd></div>
        </>}
      </dl>
      <div className="row">
        {site.kind !== "centre" && <button type="button" className="primary" disabled={busy} onClick={() => void launch()}>Launch my rocket from here</button>}
        <button type="button" className="quiet" onClick={() => s.placeAt(site.lat_deg, site.lon_deg, site.name)}>{s.place.name === site.name ? "This is your place" : "Use as my place"}</button>
        <button type="button" className="quiet" onClick={() => s.scene.current?.flyToPlace(site.lat_deg, site.lon_deg, 4e5)}>Zoom in</button>
      </div>
      <p className="hint">{site.kind === "centre" ? <a href={site.url} target="_blank" rel="noreferrer">Position from Wikipedia</a> : <><a href={site.url} target="_blank" rel="noreferrer">Data from GCAT, J. McDowell</a>, up to 11 December 2026. Position good to about {site.error_deg >= 0.1 ? `${Math.round(site.error_deg * 111)} km` : `${Math.max(0.1, site.error_deg * 111).toFixed(1)} km`}.</>}</p>
    </section>
  );
}
