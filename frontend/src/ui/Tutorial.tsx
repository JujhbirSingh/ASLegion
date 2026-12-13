// The short introduction to each work area. It blurs everything except the part it talks about.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Area, useShell } from "../shell";
import { store } from "../world";

interface Step { at?: string; title: string; text: string; /** Opens the example rocket first, so there is something to point at. */ demo?: boolean; next?: string }
const STEPS: Record<Area, Step[]> = {
  home: [
    { title: "Welcome to Legion", text: "Build a rocket, fly it, and see where every part could land. No experience needed." },
    { at: ".welcome ul", title: "Start anywhere", text: "New here? Rocket Lab is the best place to begin." },
    { at: ".top nav", title: "Move between areas", text: "These links are always here. The logo brings you back to this page." },
  ],
  rocket: [
    { title: "Let’s fly a rocket", text: "We will open an example rocket and show you around. It takes about a minute.", demo: true, next: "Show me" },
    { at: ".timeline", title: "Press play", text: "This bar is the whole flight. Press play, or drag along it to any moment." },
    { at: ".map-key", title: "Where could it land?", text: "Legion flies the rocket many times, each a little different. Red squares show where parts came down. Deeper red means more landings." },
    { at: ".tools", title: "Look around", text: "Drag to turn and scroll to zoom. The target button locks the view on the rocket. Layers turns things on and off." },
    { at: ".panel .pill-tabs", title: "Four places to work", text: "Custom is your rocket. Historical replays real flights. Demos are ready to fly. Details has every number." },
    { at: ".panel .open-builder", title: "Make it yours", text: "The builder goes one step at a time. Change anything and fly again." },
  ],
  weather: [
    { title: "Pick a good time to launch", text: "See the real forecast for any place on Earth." },
    { at: ".place-menu", title: "Choose a place", text: "Pick a launch site here, or click anywhere on the globe." },
    { at: ".panel .pill-tabs", title: "Check the weather", text: "See the forecast, the air above, or let Legion compare launch times for you." },
    { at: ".timeline", title: "Move through time", text: "Drag to see how the weather changes." },
  ],
  satellites: [
    { title: "Follow a satellite", text: "Every dot is a real satellite, placed from public orbit data." },
    { at: ".panel", title: "Find one", text: "Search or pick a satellite here, then press Follow. You can also click a dot on the globe." },
    { at: ".timeline", title: "Move through time", text: "Speed up, go back, or return to now." },
  ],
};
const PAD = 8;
interface Box { x: number; y: number; w: number; h: number }

export const seen = (a: Area) => store.get<string[]>("tutorial", []).includes(a);
const remember = (a: Area) => store.set("tutorial", [...new Set([...store.get<string[]>("tutorial", []), a])]);

export function Tutorial({ area, onClose }: { area: Area; onClose: () => void }) {
  const s = useShell(), steps = STEPS[area], [i, setI] = useState(0), [box, setBox] = useState<Box | null>(null), [gone, setGone] = useState(false);
  const card = useRef<HTMLElement>(null), step = steps[i], last = i === steps.length - 1;
  const close = () => { remember(area); setGone(true); setTimeout(onClose, 200); };
  const next = () => {
    if (step.demo) s.openRocket({ demo: "demo" });
    if (last) close(); else setI(i + 1);
  };

  // The highlighted part can move or appear late, so it is measured while the step is open.
  useLayoutEffect(() => {
    const since = performance.now();
    let id = 0;
    const look = () => {
      const r = step.at ? document.querySelector(step.at)?.getBoundingClientRect() : undefined;
      if (step.at && !r?.width && performance.now() - since > 6000) { if (last) close(); else setI(i + 1); return; }
      const b = r?.width ? { x: Math.round(r.x - PAD), y: Math.round(r.y - PAD), w: Math.round(r.width + PAD * 2), h: Math.round(r.height + PAD * 2) } : null;
      setBox((o) => (o?.x === b?.x && o?.y === b?.y && o?.w === b?.w && o?.h === b?.h ? o : b));
      id = requestAnimationFrame(look);
    };
    look();
    return () => cancelAnimationFrame(id);
  }, [i, area]);
  useEffect(() => { card.current?.querySelector<HTMLElement>(".primary")?.focus(); }, [i]);
  const act = useRef(close);
  act.current = close;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); act.current(); }
      if (e.key !== "Tab") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const all = [...card.current!.querySelectorAll<HTMLElement>("button")], at = all.indexOf(document.activeElement as HTMLElement);
      all[(at + (e.shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
    };
    addEventListener("keydown", key, true);
    return () => removeEventListener("keydown", key, true);
  }, []);

  const W = innerWidth, H = innerHeight, b = box ?? { x: W / 2, y: H / 2, w: 0, h: 0 }, q = Math.min(24, b.w / 2, b.h / 2);
  const hole = `M${b.x + q} ${b.y}h${b.w - 2 * q}a${q} ${q} 0 0 1 ${q} ${q}v${b.h - 2 * q}a${q} ${q} 0 0 1 ${-q} ${q}h${2 * q - b.w}a${q} ${q} 0 0 1 ${-q} ${-q}v${2 * q - b.h}a${q} ${q} 0 0 1 ${q} ${-q}Z`;
  // Beside, above or below the part, wherever there is room.
  const cw = 340, ch = card.current?.offsetHeight ?? 200, fit = (v: number, size: number, max: number) => Math.min(Math.max(16, v), max - size - 16), narrow = b.w < W / 2;
  const place = !box ? { left: (W - 420) / 2, top: H / 2 - 130 }
    : narrow && box.x + box.w + cw + 32 < W ? { left: box.x + box.w + 16, top: fit(box.y, ch, H) }
    : narrow && box.x - cw - 32 > 0 ? { left: box.x - cw - 16, top: fit(box.y, ch, H) }
    : { left: fit(box.x + box.w / 2 - cw / 2, cw, W), top: box.y > ch + 40 ? box.y - ch - 16 : box.y + box.h + 16 };
  return (
    <div className={gone ? "tutorial gone" : "tutorial"}>
      <div className="tutorial-veil" style={{ clipPath: `path(evenodd, "M0 0H${W}V${H}H0Z${hole}")` }} />
      {box && <div className="tutorial-ring" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
      <section className={box ? "tutorial-card" : "tutorial-card middle"} role="dialog" aria-modal="true" aria-label={step.title} style={place} ref={card}>
        <div key={i} className="tutorial-text"><h2>{step.title}</h2><p>{step.text}</p></div>
        <footer>
          <span className="dots" role="img" aria-label={`Step ${i + 1} of ${steps.length}`}>{steps.map((x, k) => <i key={x.title} className={k === i ? "on" : undefined} />)}</span>
          {!last && <button type="button" className="skip" onClick={close}>Skip</button>}
          <button type="button" className="primary" onClick={next}>{last ? "Done" : step.next ?? "Next"}</button>
        </footer>
      </section>
    </div>
  );
}
