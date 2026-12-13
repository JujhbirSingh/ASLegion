import { type ReactNode, useEffect, useRef, useState } from "react";
import { useOrbits } from "../orbit/store";
import { type Layers, useShell } from "../shell";
import { Drop, Icon, Toggle } from "./Glass";
import { SiteBoxes } from "./Sites";

const NAMES: Record<keyof Layers, string> = { clouds: "Show clouds", weather: "Show weather", sats: "Show satellites", coverage: "Show satellite visibility", rocket: "Show rocket flight", landing: "Show possible landing areas", sites: "Show launch sites" };

/** The small boxes above the globe and the tool column on the right, the same in every work area. */
export function GlobeControls({ follow, onFollow, children }: { follow: string | null; onFollow?: () => void; /** Choices that belong to the open work area. */ children?: ReactNode }) {
  const s = useShell(), scene = s.scene, [layers, setLayers] = useState(false), button = useRef<HTMLButtonElement>(null);
  const following = s.camera === "follow" && !!follow;
  const centre = () => {
    if (following) scene.current?.free();
    else if (follow) { if (onFollow) onFollow(); else void scene.current?.follow(); }
    else scene.current?.flyToPlace(s.place.lat, s.place.lon);
  };
  const aim = following ? `Stop following` : follow ?? `Centre on ${s.place.name}`;
  return (
    <>
      <div className="drops">
        {children}
        <Drop label="Launch sites" className="site-menu">{(close) => <SiteBoxes onPick={(x) => { close(); s.setLayers({ sites: true }); s.openSite(x.id); scene.current?.flyToPlace(x.lat_deg, x.lon_deg, 5e6); }} />}</Drop>
      </div>
      <div className="tools">
        <div className="tool-set glass" role="group" aria-label="Globe">
          <button type="button" aria-label="Reset the view, north up" data-tip="Reset the view, north up" onClick={() => scene.current?.resetView()}><Icon name="compass" /></button>
          <button type="button" aria-label={s.flat ? "Show the 3D globe" : "Show the flat map"} data-tip={s.flat ? "Show the 3D globe" : "Show the flat map"} onClick={() => s.setFlat(!s.flat)}><Icon name={s.flat ? "globe" : "map"} /></button>
          <button type="button" aria-label={aim} aria-pressed={following} data-tip={aim} onClick={centre}><Icon name="target" /></button>
          <button type="button" ref={button} aria-label="Map layers" aria-expanded={layers} data-tip={layers ? undefined : "Map layers"} onClick={() => setLayers(!layers)}><Icon name="layers" /></button>
        </div>
        {s.settings.zoom && <div className="tool-set glass" role="group" aria-label="Zoom">
          <button type="button" aria-label="Zoom in" onClick={() => scene.current?.zoomBy(0.5)}><Icon name="plus" /></button>
          <button type="button" aria-label="Zoom out" onClick={() => scene.current?.zoomBy(2)}><Icon name="minus" /></button>
        </div>}
        <div className="tool-set glass"><button type="button" aria-label="Settings" data-tip="Settings" onClick={s.openSettings}><Icon name="gear" /></button></div>
      </div>
      {layers && <LayerList button={button.current} onClose={() => setLayers(false)} />}
    </>
  );
}

function LayerList({ button, onClose }: { button: HTMLButtonElement | null; onClose: () => void }) {
  const s = useShell(), o = useOrbits(s.orbits), box = useRef<HTMLElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { onClose(); button?.focus(); } };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [button, onClose]);
  const failed = [...o.groups.entries()].filter(([id, g]) => o.on.includes(id) && g.state === "failed"), loading = [...o.groups.values()].some((g) => g.state === "loading");
  const note = (k: keyof Layers) => {
    if (!s.layers[k]) return null;
    if (k === "sats" && failed.length) return <>{failed.length} {failed.length === 1 ? "group" : "groups"} could not be loaded. <button type="button" className="link" onClick={() => failed.forEach(([id]) => void o.load(id))}>Try again</button></>;
    if (k === "sats" && loading) return "Loading…";
    return s.trouble[k] ?? null;
  };
  return (
    <section className="layer-list glass" aria-label="Map layers" ref={box}>
      {(Object.keys(NAMES) as (keyof Layers)[]).filter((k) => (k !== "coverage" || s.area === "satellites") && (k !== "landing" || s.area === "rocket")).sort((a, b) => Number(b === "landing") - Number(a === "landing")).map((k) => <Toggle key={k} label={NAMES[k]} on={s.layers[k]} note={note(k)} onChange={(v) => s.setLayers({ [k]: v })} />)}
    </section>
  );
}
