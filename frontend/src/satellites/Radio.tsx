import { Cartesian3 } from "cesium";
import { useEffect, useState } from "react";
import { metres, number } from "../format";
import { doppler, ecef, look, pathLoss, radioBudget, type RadioInputs, type Window } from "../orbit/math";
import type { OrbitStore, Sat } from "../orbit/store";
import { useShell, useWorld } from "../shell";
import { LineChart } from "../ui/LineChart";
import { zoned } from "../world";
import { Entry, NeedSatellite, siteOf, span, useKept, usePasses, useSatnogs, useTrack } from "./common";

const BANDS: [number, string][] = [[0.3e9, "VHF"], [1e9, "UHF"], [2e9, "L band"], [4e9, "S band"], [8e9, "C band"], [12e9, "X band"], [18e9, "Ku band"], [27e9, "K band"], [40e9, "Ka band"], [75e9, "V band"], [110e9, "W band"]];
const bandOf = (hz: number) => (hz < 30e6 ? "HF" : BANDS.find(([top]) => hz < top)?.[1] ?? "Above W band");
const db = (v: number | null) => (v === null ? "Needs more inputs" : `${v.toFixed(1)} dB`);

export const Row = ({ a, b, from }: { a: string; b: string; from: string }) => <tr><th scope="row">{a}</th><td>{b}</td><td className="hint">{from}</td></tr>;

export function PassPick({ list, at, onPick, zone, minEl }: { list: Window[] | null; at: number; onPick: (i: number) => void; zone: string | null; minEl: number }) {
  if (!list) return <p className="hint" role="status">Finding windows…</p>;
  if (!list.length) return <p className="hint">It does not rise above {minEl}° here in the next two days.</p>;
  return <div className="field"><label htmlFor="pass">Window</label><select id="pass" value={Math.min(at, list.length - 1)} onChange={(e) => onPick(+e.target.value)}>{list.map((p, i) => <option key={p.from} value={i}>{zoned(p.from, zone)}, {p.openEnd ? "stays in view" : span(p.to - p.from)}, up to {Math.round(p.peakEl)}°</option>)}</select></div>;
}

/** Elevation, distance and closing speed seen from the chosen place now. */
export function useLook(sat: Sat | null) {
  const s = useShell();
  useWorld(s.world, 500);
  const st = sat && s.scene.current?.sats.state(sat.id);
  if (!st) return null;
  const site = siteOf(s.place), l = look(site, st), g = ecef(site), rate = (st[3] * (st[0] - g[0]) + st[4] * (st[1] - g[1]) + st[5] * (st[2] - g[2])) / l.range;
  return { ...l, rate };
}

/** Draws the line of sight on the globe while the satellite is in view. */
export function useGroundLine(sat: Sat | null, up: boolean) {
  const { scene, place } = useShell();
  useEffect(() => {
    const l = scene.current?.sats;
    if (!l) return;
    l.edges = { pairs: [], ground: sat && up ? { site: Cartesian3.fromDegrees(place.lon, place.lat, place.altitude ?? 0), id: sat.id } : null };
    return () => { l.edges = { pairs: [], ground: null }; };
  }, [scene, sat, up, place]);
}

const NONE: RadioInputs & { minEl: number; hz: number | null } = { eirp_dbw: null, gt_dbk: null, losses_db: null, bandwidth_hz: null, rate_bps: null, ebn0_db: null, minEl: 10, hz: null };

export function Radio({ o, sat }: { o: OrbitStore; sat: Sat | null }) {
  const s = useShell(), [i, set] = useKept("radio", NONE), records = useSatnogs(sat?.id ?? null), [tx, setTx] = useState("");
  const passes = usePasses(o, sat?.id ?? null, s.place, i.minEl), now = useLook(sat), list = passes?.list.filter((p) => p.to > s.world.now()) ?? null;
  const [n, setN] = useState(0), w = list?.[Math.min(n, list.length - 1)] ?? null, track = useTrack(o, sat?.id ?? null, s.place, w);
  useEffect(() => { setN(0); setTx(""); }, [sat?.id]);
  const options = (records?.data?.transmitters.items ?? []).filter((x) => x.downlink_low), chosen = options.find((x) => x.uuid === tx), hz = chosen ? chosen.downlink_low! : i.hz;
  const seen = !!now && now.el >= i.minEl;
  useGroundLine(sat, seen);
  if (!sat) return <NeedSatellite text="Choose a satellite to study its radio link to the ground." />;
  const b = w ? radioBudget(i, hz, w.range) : null, minutes = track && w ? track.t.map((t) => (t - w.from) / 60000) : [];
  const missing = ([["transmitted power", i.eirp_dbw], ["receiver quality", i.gt_dbk], ["other losses", i.losses_db], ["frequency", hz], ["data rate", i.rate_bps], ["needed Eb/N0", i.ebn0_db]] as const).filter(([, v]) => v === null).map(([k]) => k);
  return (
    <>
      <section>
        <h2>Radio link</h2>
        <p>{sat.name} to {s.place.name}</p><button type="button" className="primary full" onClick={() => s.setPicking({ text: "Click the globe to choose the ground station.", use: s.placeAt })}>Move the ground station</button>
        <p className={seen ? "result-note" : "result-note caution"}>{!now ? "No position for this time." : seen ? `In view now, ${number(now.el)}° above the horizon and ${metres(now.range)} away.` : now.el < 0 ? "Below the horizon now." : `Too low now, ${number(now.el)}° above the horizon.`}</p>
        <Entry label="Lowest usable elevation" unit="°" value={i.minEl} onChange={(v) => set({ minEl: Math.min(89, Math.max(0, v ?? 0)) })} empty="0" />
        <PassPick list={list} at={n} onPick={setN} zone={s.place.zone} minEl={i.minEl} />
      </section>
      <section>
        <h3>Frequency</h3>
        <div className="field"><label htmlFor="tx">Transmitter</label><select id="tx" value={tx} onChange={(e) => setTx(e.target.value)}><option value="">Enter a frequency below</option>{options.map((x) => <option key={x.uuid} value={x.uuid}>{x.description}, {(x.downlink_low! / 1e6).toFixed(3)} MHz{x.status !== "active" ? `, ${x.status}` : ""}</option>)}</select>
          <p className="hint">{!records ? "Looking in SatNOGS DB…" : records.error ?? records.data?.transmitters.problem ?? (options.length ? "Public records from SatNOGS DB" : "SatNOGS DB lists no downlink for it")}</p></div>
        {!chosen && <Entry label="Downlink frequency" unit="MHz" scale={1e6} value={i.hz} onChange={(v) => set({ hz: v })} />}
        {hz !== null && <p>{bandOf(hz)}.{now && seen ? ` Doppler shift now ${number(doppler(hz, now.rate) / 1000)} kHz.` : ""}</p>}
      </section>
      <section>
        <h3>Your link assumptions</h3>
        <p className="hint">Enter your own. These are not known for any satellite.</p>
        <div className="grid2">
          <Entry label="Transmitted power, EIRP" unit="dBW" value={i.eirp_dbw} onChange={(v) => set({ eirp_dbw: v })} hint="Transmitter power and antenna gain together" />
          <Entry label="Receiver quality, G/T" unit="dB/K" value={i.gt_dbk} onChange={(v) => set({ gt_dbk: v })} hint="Antenna gain against noise" />
          <Entry label="Other losses" unit="dB" value={i.losses_db} onChange={(v) => set({ losses_db: v })} hint="Air, rain, pointing, polarisation" />
          <Entry label="Bandwidth" unit="kHz" scale={1000} value={i.bandwidth_hz} onChange={(v) => set({ bandwidth_hz: v })} />
          <Entry label="Data rate" unit="kbit/s" scale={1000} value={i.rate_bps} onChange={(v) => set({ rate_bps: v })} />
          <Entry label="Needed Eb/N0" unit="dB" value={i.ebn0_db} onChange={(v) => set({ ebn0_db: v })} hint="For your modulation and coding" />
        </div>
      </section>
      {w && b && <section>
        <h3>At the highest point of the window</h3>
        <table><thead><tr><th /><th>Value</th><th>From</th></tr></thead><tbody>
          <Row a="Elevation" b={`${number(w.peakEl)}°`} from="Orbital data" /><Row a="Distance" b={metres(w.range)} from="Orbital data" />
          <Row a="Frequency" b={hz === null ? "Not entered" : `${(hz / 1e6).toFixed(3)} MHz`} from={chosen ? "SatNOGS DB" : "You"} /><Row a="Path loss" b={db(b.fspl)} from="Distance and frequency" />
          <Row a="Signal to noise" b={db(b.snr)} from="Your inputs" /><Row a="Link margin" b={b.margin === null ? "Needs more inputs" : `${b.margin.toFixed(1)} dB, ${b.margin >= 0 ? "closes" : "does not close"}`} from="Your inputs" />
        </tbody></table>
        {missing.length > 0 && <p className="hint">For a margin, enter: {missing.join(", ")}.</p>}
        {b.limit_bps !== null && <p className="hint">At most {number(b.limit_bps / 1000)} kbit/s (Shannon limit). A real link carries less.</p>}
        {track && <LineChart title="Elevation during the window" unit="°" xLabel="minutes after it starts" x={minutes} zero series={[{ name: "Elevation", colour: "#b89a00", y: track.el }]} />}
        {track && (b.margin !== null ? <LineChart title="Link margin during the window" unit="dB" xLabel="minutes after it starts" x={minutes} zero series={[{ name: "Margin", colour: "#4f93e6", y: track.range.map((r) => radioBudget(i, hz, r).margin) }]} />
          : hz !== null && <LineChart title="Path loss during the window" unit="dB" xLabel="minutes after it starts" x={minutes} series={[{ name: "Path loss", colour: "#4f93e6", y: track.range.map((r) => pathLoss(r, hz)) }]} />)}
      </section>}
    </>
  );
}
