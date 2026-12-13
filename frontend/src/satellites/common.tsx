import { useEffect, useId, useState } from "react";
import { call } from "../api";
import { look, type Site, type Window } from "../orbit/math";
import type { OrbitStore } from "../orbit/store";
import { useShell, useStep } from "../shell";
import { NumberInput } from "../ui/fields";
import { type Place, store } from "../world";

export const HOUR = 3600000;
export const siteOf = (p: Place): Site => ({ lat: p.lat, lon: p.lon, alt: p.altitude ?? 0 });

/** Passes of one satellite over a place, from one hour before the shown time. */
export function usePasses(o: OrbitStore, id: number | null, place: Place, minEl: number, hours = 48) {
  const { world } = useShell(), t = useStep(world, HOUR), [out, setOut] = useState<{ id: number; list: Window[]; from: number; to: number } | null>(null);
  useEffect(() => {
    if (id === null) { setOut(null); return; }
    let on = true;
    const from = t - HOUR, to = t + hours * HOUR;
    void o.ask("passes", { id, site: siteOf(place), minEl, from, to }).then((list) => { if (on) setOut({ id, list, from, to }); }).catch(() => undefined);
    return () => { on = false; };
  }, [o, o.generation, id, place.lat, place.lon, place.altitude, minEl, hours, t]);
  return out && out.id === id ? out : null;
}

export interface Transmitter { uuid: string; description: string; alive: boolean; status: string; mode: string | null; baud: number | null; downlink_low: number | null; sat_id?: string }
export interface Heard {
  id: number; start: string; end: string; station_name: string | null; ground_station: number | null; status: string; transmitter_description: string | null; transmitter_mode: string | null;
  transmitter_downlink_low: number | null; observation_frequency: number | null; frames: number; frame_urls: string[]; url: string;
}
interface Part<T> { items: T[]; fetched_at_utc: string | null; problem: string | null }
export interface Satnogs { transmitters: Part<Transmitter>; observations: Part<Heard> }

/** Public transmitter records and observations of one satellite. */
export function useSatnogs(id: number | null) {
  const [d, set] = useState<{ id: number; data: Satnogs | null; error: string | null } | null>(null);
  useEffect(() => {
    if (id === null) return;
    const ctl = new AbortController();
    call<Satnogs>(`/api/satnogs/${id}`, { signal: ctl.signal }).then((data) => set({ id, data, error: null })).catch((e: Error) => { if (!ctl.signal.aborted) set({ id, data: null, error: e.message }); });
    return () => ctl.abort();
  }, [id]);
  return d && d.id === id ? d : null;
}

/** Entered values that stay in this browser. */
export function useKept<T extends object>(key: string, start: T) {
  const [v, set] = useState<T>(() => ({ ...start, ...store.get<Partial<T>>(key, {}) }));
  return [v, (p: Partial<T>) => set((old) => { const n = { ...old, ...p }; store.set(key, n); return n; })] as const;
}

export function Entry({ label, unit, value, onChange, scale, hint, empty = "Not entered" }: { label: string; unit?: string; value: number | null; onChange: (v: number | null) => void; scale?: number; hint?: string; empty?: string }) {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label} {unit && <span className="unit">{unit}</span>}</label><NumberInput id={id} value={value} scale={scale} placeholder={empty} onChange={onChange} />{hint && <p className="hint">{hint}</p>}</div>;
}

export function NeedSatellite({ text }: { text: string }) {
  const { orbits: o } = useShell();
  return <><p className="lead">{text} Click one on the globe or use the Satellites tab.</p>{o.selected.length > 0 && <div className="chips">{o.selected.map((id) => <button key={id} type="button" className="quiet" onClick={() => o.setFocus(id)}>{o.get(id)?.name ?? id}</button>)}</div>}</>;
}

/** Elevation and range through a window, from the propagated path. */
export function useTrack(o: OrbitStore, id: number | null, place: Place, w: Window | null) {
  const [d, set] = useState<{ t: number[]; el: number[]; range: number[] } | null>(null), key = w ? `${w.from},${w.to}` : "";
  useEffect(() => {
    set(null);
    if (id === null || !w) return;
    let on = true;
    const step = Math.max(1000, (w.to - w.from) / 60), site = siteOf(place);
    void o.ask("path", { id, from: w.from, to: w.to, step }).then(({ t, p }) => {
      if (!on) return;
      const l = t.map((_, i) => look(site, p, i * 3));
      set({ t, el: l.map((x) => x.el), range: l.map((x) => x.range) });
    }).catch(() => undefined);
    return () => { on = false; };
  }, [o, o.generation, id, key, place.lat, place.lon, place.altitude]);
  return d;
}

export const span = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s < 90 ? `${s} s` : s < 5400 ? `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}` : `${(s / 3600).toFixed(1)} h`;
};
