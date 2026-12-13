import { useEffect, useRef, useState } from "react";
import { lat, lon, metres } from "../format";
import { useShell } from "../shell";
import { NumberInput } from "./fields";
import { Icon, Explain } from "./Glass";

/** The place shared by weather, satellites and, when asked for, the rocket. */
export function PlaceMenu() {
  const s = useShell(), box = useRef<HTMLDetailsElement>(null);
  const [note, setNote] = useState<string | null>(null);
  const [la, setLa] = useState<number | null>(null), [lo, setLo] = useState<number | null>(null);
  const close = () => { if (box.current) box.current.open = false; };
  useEffect(() => { const f = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) close(); }; addEventListener("pointerdown", f); return () => removeEventListener("pointerdown", f); }, []);
  const good = la !== null && lo !== null && Math.abs(la) <= 89 && Math.abs(lo) <= 180;
  const here = () => {
    setNote("Asking the browser for your location…");
    navigator.geolocation.getCurrentPosition((p) => { setNote(null); s.placeAt(p.coords.latitude, p.coords.longitude, "My location"); s.scene.current?.flyToPlace(p.coords.latitude, p.coords.longitude); close(); },
      () => setNote("The browser did not give a location. Search for a place or pick one on the globe."), { timeout: 12000 });
  };
  return (
    <details className="place-menu" ref={box}>
      <summary aria-label={`Place: ${s.place.name}`}><strong>{s.place.name}</strong><Icon name="chevron" /></summary>
      <div className="glass">
        <p>{lat(s.place.lat)}, {lon(s.place.lon)}{s.place.altitude !== null ? `, ${metres(s.place.altitude)} above sea level` : ""}</p>
        <p className="hint">{s.place.zone ? `Time zone ${s.place.zone.replace(/_/g, " ")}` : "Time zone unknown, so times are in UTC."}</p>
        <button type="button" className="quiet" onClick={here}>Use my current location</button>
        <button type="button" className="quiet" onClick={() => { close(); s.setPicking({ text: "Click the globe to choose a place.", use: (a, b) => s.placeAt(a, b) }); }}>Pick on the globe</button>
        <button type="button" className="quiet" onClick={() => { close(); s.scene.current?.flyToPlace(s.place.lat, s.place.lon); }}>Show it on the globe</button>
        <details className="more"><summary>Enter coordinates</summary>
          <div className="grid2">
            <label className="field">Latitude, ° north<NumberInput value={la} placeholder="e.g. 52.5" onChange={setLa} /></label>
            <label className="field">Longitude, ° east<NumberInput value={lo} placeholder="e.g. 13.4" onChange={setLo} /></label>
          </div>
          <button type="button" className="quiet gap" disabled={!good} onClick={() => { s.placeAt(la!, lo!); s.scene.current?.flyToPlace(la!, lo!); close(); }}>Use these coordinates</button>
        </details>
        {note && <p className="hint" role="status">{note}</p>}
        <Explain>Your location stays in this browser. Coordinates go to Open-Meteo to look up height and time zone.</Explain>
      </div>
    </details>
  );
}
