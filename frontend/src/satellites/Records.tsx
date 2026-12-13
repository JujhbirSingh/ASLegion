import { useState } from "react";
import { call } from "../api";
import { utc } from "../format";
import type { Sat } from "../orbit/store";
import { type Heard, NeedSatellite, type Transmitter, useSatnogs } from "./common";

const mhz = (hz: number | null) => (hz ? `${(hz / 1e6).toFixed(3)} MHz` : "Not given");

/** What volunteers have recorded. Kept apart from predicted positions. */
export function Records({ sat }: { sat: Sat | null }) {
  const d = useSatnogs(sat?.id ?? null);
  if (!sat) return <NeedSatellite text="Choose a satellite to see its public radio records." />;
  const tx = d?.data?.transmitters, all = d?.data?.observations, past = all?.items.filter((x) => Date.parse(x.end) < Date.now()) ?? [];
  const sorted = [...(tx?.items ?? [])].sort((x, y) => Number(y.status === "active") - Number(x.status === "active"));
  return (
    <>
      <section>
        <h2>Received signals</h2>
        <p>Real signals heard by SatNOGS volunteers. Positions elsewhere are predictions.</p>
        {/starlink/i.test(sat.name) && <p className="hint">SatNOGS has no internal Starlink engineering data.</p>}
        {!d && <p className="hint" role="status">Asking SatNOGS…</p>}{d?.error && <p className="error">{d.error}</p>}
      </section>
      {tx && <section>
        <h3>Known transmitters</h3>{tx.problem && <p className="warn">{tx.problem}</p>}
        {tx.items.length ? <><Transmitters list={sorted.slice(0, 8)} />{sorted.length > 8 && <details className="more"><summary>All others<span>{sorted.length - 8}</span></summary><Transmitters list={sorted.slice(8)} /></details>}</> : !tx.problem && <p className="hint">None is listed for this satellite.</p>}
        <p className="hint"><a href={`https://db.satnogs.org/satellite/${tx.items[0]?.sat_id ?? sat.id}`} target="_blank" rel="noreferrer">SatNOGS DB</a>{tx.fetched_at_utc && `, fetched ${utc(tx.fetched_at_utc)}`}</p>
      </section>}
      {all && <section>
        <h3>Recent observations</h3>{all.problem && <p className="warn">{all.problem}</p>}
        {past.length ? <ul className="heard">{past.slice(0, 15).map((x) => <Observation key={x.id} x={x} />)}</ul> : !all.problem && <p className="hint">No recent observation is marked good.</p>}
        <p className="hint"><a href={`https://network.satnogs.org/observations/?norad=${sat.id}`} target="_blank" rel="noreferrer">SatNOGS Network</a>{all.fetched_at_utc && `, fetched ${utc(all.fetched_at_utc)}`}</p>
      </section>}
    </>
  );
}

interface Frame { hex: string; text: string; bytes: number }
function Observation({ x }: { x: Heard }) {
  const [f, setF] = useState<Frame | string | null>(null);
  const load = () => { setF("Loading…"); call<Frame>(`/api/satnogs-frame?url=${encodeURIComponent(x.frame_urls[0])}`).then(setF).catch((e: Error) => setF(e.message)); };
  return (
    <li>
      <strong>{utc(x.start)}</strong>
      <span>{x.station_name ?? "Unnamed station"}{x.ground_station ? `, station ${x.ground_station}` : ""}</span>
      <span>{[x.transmitter_description, mhz(x.observation_frequency ?? x.transmitter_downlink_low), x.transmitter_mode, `marked ${x.status}`].filter(Boolean).join(", ")}</span>
      <span><a href={x.url} target="_blank" rel="noreferrer">Open the record</a>{x.frame_urls.length > 0 && <> <button type="button" className="link" onClick={load}>Show received data</button></>}</span>
      {typeof f === "string" ? <p className="hint">{f}</p> : f && <div className="frame"><p className="hint">First of {x.frames} frames, {f.bytes} bytes as received, not interpreted.</p><code>{f.hex}</code><code>{f.text}</code></div>}
    </li>
  );
}

function Transmitters({ list }: { list: Transmitter[] }) {
  return <div className="table-scroll"><table><thead><tr><th>Transmitter</th><th>Downlink</th><th>Mode</th><th>Status</th></tr></thead><tbody>{list.map((x) => <tr key={x.uuid}><th scope="row">{x.description}</th><td>{mhz(x.downlink_low)}</td><td>{[x.mode, x.baud ? `${x.baud} Bd` : ""].filter(Boolean).join(", ") || "Not given"}</td><td>{x.status}</td></tr>)}</tbody></table></div>;
}
