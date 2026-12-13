// Colours the areas in view of whole groups of satellites, several groups at once.
import { useEffect, useRef, useState } from "react";
import { number } from "../format";
import { COVER_COLOURS, type OrbitStore } from "../orbit/store";
import { useShell, useStep } from "../shell";

export interface CoverShare { group: string; share: number; satellites: number }

/** Keeps the coloured picture up to date while it is wanted. One request at a time, and at most one new picture every 0.7 s. */
export function useGroupCover(o: OrbitStore, shown: boolean): CoverShare[] {
  const { scene, world } = useShell(), t = useStep(world, 10000), [shares, setShares] = useState<CoverShare[]>([]), [turn, again] = useState(0);
  const groups = o.covered(), on = shown && groups.length > 0, key = `${o.generation}|${groups.map((g) => `${g}${o.cover[g]}`)}|${o.minEl}`;
  const busy = useRef(false), wish = useRef(""), live = useRef(on);
  live.current = on;
  useEffect(() => {
    if (!on) { scene.current?.groupCover.set(null); setShares([]); return; }
    wish.current = `${key}|${t}`;
    if (busy.current) return;
    busy.current = true;
    const mine = wish.current, lists = groups.map((g) => o.ids(g));
    void o.ask("cover", { ms: t, minEl: o.minEl, step: 1, groups: lists }).then((r) => {
      if (!live.current) return;
      scene.current?.groupCover.set({ ...r, colours: groups.map((g) => COVER_COLOURS[o.cover[g]] ?? "#ffffff") });
      setShares(groups.map((group, i) => ({ group, share: r.shares[i], satellites: lists[i].length })));
    }).catch(() => undefined).then(() => new Promise((ok) => setTimeout(ok, 700))).then(() => { busy.current = false; if (wish.current !== mine) again((n) => n + 1); });
  }, [key, t, turn, on]);
  useEffect(() => () => { scene.current?.groupCover.set(null); }, [scene]);
  return shares;
}

/** Choice of groups, each with its own colour. */
export function CoverPicker({ o, onChange }: { o: OrbitStore; onChange?: () => void }) {
  const { start } = useShell(), full = o.covered().length >= COVER_COLOURS.length;
  return (
    <div className="cover-picker">
      <p className="hint">Tick up to {COVER_COLOURS.length} groups to colour them.</p>
      <ul>{(start?.orbit_groups ?? []).map((g) => {
        const k = o.cover[g.id], on = k !== undefined, l = o.groups.get(g.id);
        return (
          <li key={g.id}>
            <label className={!on && full ? "off" : ""}><input type="checkbox" checked={on} disabled={!on && full} onChange={() => { o.toggleCover(g.id); onChange?.(); }} /><i style={on ? { background: COVER_COLOURS[k] } : undefined} />{g.name}</label>
            {on && <span className="hint">{l?.state === "loading" ? "Loading…" : l?.state === "failed" && !l.info ? <button type="button" className="link" title={l.error ?? ""} onClick={() => void o.load(g.id)}>Failed, try again</button> : l?.info?.records.length.toLocaleString("en-GB")}</span>}
          </li>
        );
      })}</ul>
      <div className="field"><label htmlFor="cover-el">At least <output>{o.minEl}°</output> above the horizon</label><input id="cover-el" type="range" min={0} max={80} value={o.minEl} onChange={(e) => o.setMinEl(+e.target.value)} /></div>
      {o.covered().length > 0 && <button type="button" className="quiet" onClick={() => o.clearCover()}>Clear all colours</button>}
    </div>
  );
}

export function CoverKey({ o, shares }: { o: OrbitStore; shares: CoverShare[] }) {
  const { start } = useShell();
  if (!shares.length) return null;
  return (
    <section className="cover-key glass" aria-label="Areas in view by group">
      <h3>Sees a satellite at least {o.minEl}° up</h3>
      <ul>{shares.map((x) => <li key={x.group}><i style={{ background: COVER_COLOURS[o.cover[x.group]] }} /><span>{start?.orbit_groups.find((g) => g.id === x.group)?.name ?? x.group}</span><b>{x.satellites ? `${number(x.share * 100)} % of Earth` : "No data"}</b></li>)}</ul>
      <p>{shares.length > 1 ? "Striped where groups overlap. " : ""}In view does not mean there is service.</p>
    </section>
  );
}
