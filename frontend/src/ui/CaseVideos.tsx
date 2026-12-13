import { useEffect, useRef, useState } from "react";
import type { PlaybackClock } from "../clock";
import { tplus } from "../format";
import type { CaseVideo, HistoryCase } from "../types";

/** Films of the event. A film whose timing is known runs with the replay: play, pause, seek and speed are shared. */
export function CaseVideos({ data, clock }: { data: HistoryCase; clock: PlaybackClock }) {
  const [open, setOpen] = useState<string | null>(null);
  const list = data.videos ?? [], v = list.find((x) => x.url === open) ?? null;
  return (
    <details className="group videos" open>
      <summary>Videos <span>{list.length}</span></summary>
      {v && <Player key={v.url} v={v} data={data} clock={clock} onClose={() => setOpen(null)} />}
      <ul>{list.map((x) => (
        <li key={x.url}><button type="button" className={x.url === open ? "rec on" : "rec"} onClick={() => setOpen(x.url === open ? null : x.url)}>
          <span>{x.title}</span><span className="when">{length(x.length_s)}, {x.zero_s === null ? "plays on its own" : "runs with the 3D replay"}</span>
        </button></li>
      ))}</ul>
      <p className="hint pad-s">Videos stream from Wikimedia Commons, so they need an internet connection. Opening one sends a request to that site.</p>
    </details>
  );
}
const length = (s: number) => `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, "0")} s`;

function Player({ v, data, clock, onClose }: { v: CaseVideo; data: HistoryCase; clock: PlaybackClock; onClose: () => void }) {
  const ref = useRef<HTMLVideoElement>(null), own = useRef(0);
  const [failed, setFailed] = useState(false), [joined, setJoined] = useState(v.zero_s !== null), [outside, setOutside] = useState(false);
  const zero = v.zero_s;

  // The replay clock leads. The film follows it and is put right when it drifts.
  useEffect(() => {
    const el = ref.current;
    if (!el || zero === null || !joined) return;
    const follow = () => {
      const want = clock.now() + zero, inside = want >= 0 && want <= v.length_s - 0.1;
      setOutside(!inside);
      const slow = clock.speed >= 0.25 && clock.speed <= 4;
      if (slow) el.playbackRate = clock.speed;
      const off = Math.abs(el.currentTime - want);
      if (inside && !el.seeking && off > (clock.playing && slow ? 0.25 : 0.04)) { own.current = performance.now(); el.currentTime = want; }
      if (clock.playing && inside && slow) { if (el.paused) void el.play().catch(() => undefined); } else if (!el.paused) el.pause();
    };
    const off = clock.subscribe(follow), id = setInterval(follow, 250);
    follow();
    return () => { off(); clearInterval(id); el.pause(); };
  }, [clock, zero, joined, v.length_s]);

  const start = () => { clock.setSpeed(1); const a = Math.max(clock.start, -(zero ?? 0)), b = Math.min(clock.end, v.length_s - (zero ?? 0)); const t = clock.now(); if (t < a || t > b - 1) clock.seek(a); clock.play(); };
  return (
    <div className="player">
      <video ref={ref} src={v.url} controls={!joined || zero === null} playsInline preload="metadata" crossOrigin={undefined} onError={() => setFailed(true)} aria-label={v.title} />
      {failed && <p className="error" role="alert">This video could not be loaded. Check the internet connection, or open its page.</p>}
      {zero !== null && joined && outside && <p className="hint">The film does not cover this moment. It covers {tplus(Math.max(-zero, data.start_s), 0)} to {tplus(Math.min(v.length_s - zero, data.end_s), 0)}.</p>}
      {zero !== null && <div className="row">
        <button type="button" className="primary" disabled={!joined} onClick={start}>Play both at normal speed</button>
        <label className="check"><input type="checkbox" checked={joined} onChange={(e) => setJoined(e.target.checked)} />Keep with the 3D replay</label>
      </div>}
      <p>{v.note}</p>
      <p className="hint">{v.credit} <a href={v.page} target="_blank" rel="noreferrer">Open the video page</a></p>
      <button type="button" className="link" onClick={onClose}>Close the video</button>
    </div>
  );
}
