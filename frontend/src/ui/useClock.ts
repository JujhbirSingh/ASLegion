import { useEffect, useState } from "react";
import type { PlaybackClock } from "../clock";

/** Re-renders at most `hz` times a second while playing, and at once on any change. */
export function useClock(clock: PlaybackClock, hz = 15) {
  const [, bump] = useState(0);
  useEffect(() => {
    const redraw = () => bump((n) => n + 1);
    const timer = setInterval(() => { if (clock.playing) redraw(); }, 1000 / hz);
    const off = clock.subscribe(redraw);
    return () => { clearInterval(timer); off(); };
  }, [clock, hz]);
  return clock.now();
}
