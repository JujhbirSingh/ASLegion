import { useEffect, useRef, useState } from "react";
import { type CalcError, practiceBreakup } from "../api";
import { feet, lat, lon, metres } from "../format";
import { dataUrl, RECORD_NAMES, RECORD_SYMBOLS } from "../symbols";
import type { PlaybackClock } from "../clock";
import type { CaseId, HistoryCase, HistoryRecord, Practice, RecordType } from "../types";
import { CaseVideos } from "./CaseVideos";
import { Segmented } from "./fields";
import { Icon } from "./Glass";
import { PRACTICE_START, PracticePanel } from "./Practice";
import { useClock } from "./useClock";

const CASES: { value: CaseId; label: string }[] = [{ value: "apollo9", label: "Apollo 9, 1969" }, { value: "challenger", label: "Challenger, 1986" }, { value: "columbia", label: "Columbia, 2003" }, { value: "starship15", label: "Starship Flight 15, 2026" }];

/** Documented events worth jumping to, by the name of their record. */
const KEY_MOMENTS: Record<CaseId, { id: string; label: string; accident?: boolean }[]> = {
  challenger: [{ id: "c-break", label: "Go to the break-up", accident: true }, { id: "c-smoke", label: "First sign of trouble" }],
  columbia: [{ id: "o-main", label: "Go to the break-up", accident: true }, { id: "o-d1", label: "First debris seen" }],
  apollo9: [{ id: "a-dock", label: "Go to the docking" }, { id: "a-deorbit", label: "Coming home" }],
  starship15: [{ id: "s-boost", label: "Go to the booster loss", accident: true }, { id: "s-flip", label: "Ship lands" }],
};
const TYPES = Object.keys(RECORD_NAMES) as RecordType[];
const BASIS = {
  published: "Coordinates published in the source", digitised: "Read from a printed figure in the source",
  interpolated: "Interpolated along the path; not published", calculated: "Calculated from the published orbit; not published", none: "No position published",
};

function Details({ r, metric, onClose }: { r: HistoryRecord; metric: boolean; onClose: () => void }) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: "nearest" }); }, [r.id]);
  return (
    <article className="record" ref={box} aria-label="Source details">
      <header>
        <img src={dataUrl(RECORD_SYMBOLS[r.type])} alt="" />
        <div><p className="kind">{RECORD_NAMES[r.type]}</p><h3>{r.title}</h3></div>
        <button type="button" className="close" aria-label="Close details" onClick={onClose}>×</button>
      </header>
      <p>{r.note}{r.radius_note ? ` ${r.radius_note}` : ""}</p>
      <dl>
        <div><dt>Time</dt><dd>{r.time_text ?? "Not given"}</dd></div>
        {r.lat_deg !== null && r.lon_deg !== null && <div><dt>Position</dt><dd>{lat(r.lat_deg)}, {lon(r.lon_deg)}</dd></div>}
        {!!r.alt_m && <div><dt>Height</dt><dd>{metric ? metres(r.alt_m) : feet(r.alt_m)}</dd></div>}
        <div><dt>Basis</dt><dd>{BASIS[r.position_basis]}</dd></div>
        {r.accuracy && <div><dt>Accuracy</dt><dd>{r.accuracy}</dd></div>}
        <div><dt>Source</dt><dd>{r.source.title}, {r.source.page}</dd></div>
      </dl>
      <a className="source" href={r.source.url} target="_blank" rel="noreferrer">Open the source document</a>
    </article>
  );
}

export function HistoryPanel({ data, caseId, selected, clock, practice, onPractice, onSeek, onCase, onOpen, onClose, onJump, onPlay, onPause }: {
  data: HistoryCase | null; caseId: CaseId; selected: string | null; clock: PlaybackClock; practice: Practice | null; onPractice: (p: Practice | null) => void; onSeek: (t: number) => void;
  onCase: (c: CaseId) => void; onOpen: (r: HistoryRecord) => void; onClose: () => void; onJump: (t: number) => void; onPlay: () => void; onPause: () => void;
}) {
  const moments = KEY_MOMENTS[caseId].flatMap((m) => { const r = data?.records.find((x) => x.id === m.id); return !r || r.t_s === null ? [] : [{ ...m, t: r.t_s, title: r.title, time: r.time_text }]; });
  useClock(clock, 4);
  const [breaking, setBreaking] = useState(false), [problem, setProblem] = useState<string | null>(null);
  useEffect(() => setProblem(null), [caseId, practice]);
  const breakNow = async () => {
    setBreaking(true); setProblem(null);
    try { onPractice(await practiceBreakup({ case: caseId, t_s: clock.now(), seed: 1, ...PRACTICE_START })); }
    catch (e) { setProblem((e as CalcError).fields?.[0]?.message ?? (e as Error).message); }
    finally { setBreaking(false); }
  };
  const rec = data?.records.find((r) => r.id === selected);
  return (
    <div className="scroll">
      <Segmented label="Historical case" className="cases" value={caseId} onChange={onCase}
        options={CASES} />
      {!data ? <p className="lead">Loading records…</p> : (
        <>
          <h2>{data.name}</h2>
          <p className="badge real">Real flight, {data.date}</p>
          <div className="moments">
            <button type="button" className="moment play" onClick={clock.playing ? onPause : onPlay}><Icon name={clock.playing ? "pause" : "play"} /><strong>{clock.playing ? "Pause" : "Play the flight"}</strong></button>
            {data.practice && (practice
              ? <button type="button" className="moment accident" onClick={() => onPractice(null)}><Icon name="close" /><strong>Undo the break-up</strong><span>Back to the real flight</span></button>
              : <button type="button" className="moment accident" disabled={breaking} onClick={() => void breakNow()}><Icon name="flame" /><strong>{breaking ? "Breaking up…" : "Break up now"}</strong><span>Practice only, at this moment of the flight</span></button>)}
            {moments.map((m) => <button key={m.id} type="button" className={m.accident ? "moment accident" : "moment"} onClick={() => onJump(m.t)}><Icon name={m.accident ? "flame" : "next"} /><strong>{m.label}</strong><span>{m.title}{m.time ? `, ${m.time}` : ""}</span></button>)}
          </div>
          {problem && <p className="error" role="alert">{problem}</p>}
          {rec && <Details r={rec} metric={!!data.orbit} onClose={onClose} />}
          {!!data.videos?.length && <CaseVideos key={data.id} data={data} clock={clock} />}
          {data.practice && <PracticePanel key={`p-${data.id}`} data={data} now={() => clock.now()} result={practice} onResult={onPractice} onSeek={onSeek} />}
          <details className="group"><summary>What the symbols mean</summary><ul className="legend" aria-label="Legend">
            {TYPES.filter((k) => data.records.some((r) => r.type === k)).map((k) => <li key={k}><img src={dataUrl(RECORD_SYMBOLS[k])} alt="" />{RECORD_NAMES[k]}</li>)}
          </ul></details>
          {TYPES.slice().sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)).map((k) => {
            const rows = data.records.filter((r) => r.type === k);
            return rows.length > 0 && (
              <details key={k} className="group" open={rows.some((r) => r.id === selected)}>
                <summary>{RECORD_NAMES[k]} <span>{rows.length}</span></summary>
                <ul>{rows.map((r) => (
                  <li key={r.id}>
                    <button type="button" className={r.id === selected ? "rec on" : "rec"} onClick={() => onOpen(r)}>
                      <span>{r.title}</span><span className="when">{r.time_text}{r.lat_deg === null ? ", not mapped" : ""}</span>
                    </button>
                  </li>
                ))}</ul>
              </details>
            );
          })}
          <details className="group about">
            <summary>About this replay</summary>
            <p>{data.summary}</p>
            <h4>What is and is not shown</h4>
            <p>{data.coverage}</p>
            {data.paths.map((p) => <p key={p.id}><strong>{p.label}.</strong> {p.note} <a href={p.source.url} target="_blank" rel="noreferrer">{p.source.page}</a></p>)}
            {data.orbit && <p><strong>Time in orbit.</strong> {data.orbit.note} <a href={data.orbit.source.url} target="_blank" rel="noreferrer">{data.orbit.source.page}</a></p>}
            <p>{data.model_note}{data.model_credit && <> <a href={data.model_credit.url} target="_blank" rel="noreferrer">{data.model_credit.text}</a></>}</p>
          </details>
        </>
      )}
    </div>
  );
}
const ORDER: RecordType[] = ["event", "recovery", "search_area", "impact_estimate", "path_point"];
