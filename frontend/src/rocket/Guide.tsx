// Walks through the open builder step one box at a time. The highlighted box can be used while its card is open.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { store } from "../world";

/** What each box means, in plain words. A key is the end of the box's path in the scenario, or a `data-guide` name. */
const WORDS: Record<string, [title: string, text: string]> = {
  // 2, name
  name: ["Name it", "Call your rocket anything you like."],
  configuration: ["What kind of rocket?", "One stage is the simplest. Pick the closest match. It never changes the physics."],
  purpose: ["What is it for?", "Just trying ideas? Choose an exploratory design."],
  notes: ["Notes", "Anything you want to remember. You can leave this empty."],
  // 3, stages
  stages: ["How many stages?", "A stage is a section with its own motor that drops off when it is empty. Start with one if you are unsure."],
  "stage-box": ["Build the stack", "Press Add a part to add a nose cone, tank, motor or fins. Use the arrows to move parts up or down."],
  attach: ["Where does it sit?", "On top of the part below, strapped to its side, or inside it."],
  count: ["How many?", "The number of identical parts around the side."],
  "separation.trigger": ["When does it drop off?", "Stages usually leave when their motor burns out. Choose After another event, then Burnout."],
  // 4, properties
  parts: ["One part at a time", "Each part has its own values. Pick one here and fill it in, then come back for the next."],
  dry_mass_kg: ["Dry mass", "What this part weighs with no fuel in it. The flight needs this."],
  "motor.propellant_mass_kg": ["Propellant mass", "The weight of the fuel and oxidizer together. More burns for longer, but is heavier to lift."],
  length_m: ["Length", "From the bottom of this part to its top, in metres."],
  diameter_m: ["Diameter", "How wide it is. A wider rocket has more drag."],
  shape: ["Shape", "The outline of this part. Most bodies are cylinders. Noses are cones or ogives, which are curved cones."],
  nose: ["Top end", "What the top of this part looks like. Pointed ends have less drag than flat ones."],
  nose_length_m: ["Nose length", "How much of the length is the pointed end. Not sure? Press I don’t know."],
  top_diameter_m: ["Top diameter", "How wide the narrow end is. Not sure? Press I don’t know."],
  "parachute.drag_area_m2": ["Parachute size", "Canopy area times its drag coefficient. Bigger means a slower landing, and more drift in the wind."],
  "parachute.fill_time_s": ["Opening time", "How long the parachute takes to open fully. Not sure? Press I don’t know."],
  "parachute.trigger": ["When does it open?", "Usually at a set height on the way down."],
  "fins.count": ["Number of fins", "Fins keep the rocket pointing forwards. Three or four is common."],
  "fins.span_m": ["Fin span", "How far one fin sticks out from the body."],
  "fins.root_chord_m": ["Chord at the body", "How long the fin is where it joins the body."],
  "fins.tip_chord_m": ["Chord at the tip", "How long the fin is at its outer edge."],
  "fins.sweep_m": ["Fin sweep", "How far the front edge leans back."],
  "fins.position_m": ["Fin position", "How far the back of the fin is from the bottom of this part. Lower fins usually make a rocket steadier."],
  "more:Material": ["Material", "Optional. Open it if you know what the part is made of."],
  "more:Centre of mass": ["Centre of mass", "Optional. This is the balance point. Left alone, it is estimated from the shape."],
  "more:Drag and lift coefficients": ["Drag and lift", "Optional. Leave this closed unless you have measured values. The shape is used instead."],
  // 5, 3D model
  model: ["Add your own 3D model", "Optional. It only changes how the rocket looks, unless you also choose to use its sizes."],
  // 6, propulsion
  "motor-parts": ["Pick a motor", "Every part with a motor is listed here. Fill each one in."],
  "motor-file": ["Have a motor file?", "A .eng file from the motor maker fills in the thrust and propellant for you. No file? Press Next."],
  "motor.method": ["What do you know?", "Choose the option that matches your motor’s data. Specific impulse is the simplest to type in."],
  "motor.isp_s": ["Specific impulse", "How much push the motor gets from its fuel. Higher is more efficient. It is on the motor’s data sheet."],
  "motor.reference": ["Where was it measured?", "Motors push harder in space than at sea level. The data sheet says which one it is."],
  "motor.thrust_curve": ["Thrust curve", "One line for each moment: the seconds, then the push in newtons."],
  "motor.exhaust_velocity_mps": ["Exhaust velocity", "How fast the gas leaves the nozzle. Faster is more efficient."],
  "motor.exit_pressure_pa": ["Exit pressure", "The gas pressure at the end of the nozzle. Leave it empty if you do not know."],
  "motor.observed.duration_s": ["Burn duration", "How many seconds the motor fired."],
  "motor.observed.speed_after_mps": ["Speed at burnout", "How fast the rocket was going when the motor stopped."],
  "motor.observed.mass_before_kg": ["Mass before", "What the whole rocket weighed just before the motor fired."],
  "motor.observed.mass_after_kg": ["Mass after", "What it weighed when the motor stopped."],
  "motor.observed.speed_sigma_mps": ["How sure is that speed?", "The likely error in your measurement. Leave it empty if you do not know."],
  "motor.burn_duration_s": ["Burn duration", "How long the motor fires. The same fuel burned faster gives more thrust."],
  "motor.ignition": ["When does it light?", "The first motor lights at 0 seconds. Upper stages usually light after the stage below leaves."],
  "more:Propellant": ["Propellant details", "Optional. Good for your records. The name alone never sets the thrust."],
  "more:Nozzle and mass flow": ["Nozzle details", "Optional. The exit area lets thrust change as the air gets thinner."],
  // 7, flight
  "launch.mode": ["How does it start?", "Most rockets start on the pad. Choose In flight only if you know its speed and direction at that moment."],
  "launch.speed_mps": ["Starting speed", "How fast it is moving over the ground at T+0."],
  "launch.flight_path_deg": ["Climb angle", "How steeply it is climbing. 0 is level and 90 is straight up."],
  "launch.course_deg": ["Course", "The way it is moving. 0 is north and 90 is east."],
  "launch.azimuth_deg": ["Direction", "The compass direction it leans towards. 0 is north and 90 is east."],
  "launch.elevation_deg": ["Launch angle", "90 is straight up. A little less makes it lean over and land further away."],
  "launch.roll_deg": ["Roll", "How far the rocket is turned around its own length. You can leave this at 0."],
  "launch.rail_length_m": ["Rail length", "The rail that guides the rocket as it leaves. Leave it empty if there is none."],
  "more:Steering": ["Steering", "Optional. Open it if your rocket can turn its nozzle or has thrusters."],
  events: ["Check the order", "This lists when each motor lights and each part drops off. Make sure it reads the way you expect."],
  measurements: ["Flown it already?", "Optional. Load your flight log to compare it with the simulation."],
  // 8, site and weather
  site: ["Where is the launch?", "Pick a point on the globe, use the place shown, or choose a real launch site below."],
  when: ["When is the launch?", "The date and time decide which forecast is used."],
  weather: ["Which weather?", "NOAA GFS is a real forecast. Choose Standard atmosphere if you want no wind at all."],
  // 9, review
  review: ["Last check", "Anything still missing is listed here, with a link to fix it."],
  fly: ["Ready to launch", "When nothing is missing, press this to fly your rocket and see where it could land."],
};

const PAD = 8;
interface Spot { key: string; el: HTMLElement }
interface Box { x: number; y: number; w: number; h: number }

export const guided = () => store.get<boolean>("builder-guide", false);

/** The boxes on screen now, from top to bottom, each explained once. */
function spots(): Spot[] {
  const out: Spot[] = [], add = (key: string | undefined, el: HTMLElement) => { if (key && WORDS[key] && el.getClientRects().length && !out.some((x) => x.key === key)) out.push({ key, el }); };
  document.querySelectorAll<HTMLElement>(".setup [data-field], .setup [data-guide], .setup details.more, .setup-foot [data-guide]").forEach((el) => {
    if (el.dataset.guide) add(el.dataset.guide, el);
    else if (el.dataset.field) {
      const path = el.dataset.field.replace(/^vehicle\.components\.\d+\./, "");
      add(path, /(trigger|ignition)$/.test(path) ? el.closest<HTMLElement>(".trigger") ?? el : el);
    } else add(`more:${el.querySelector("summary")?.firstChild?.textContent}`, el);
  });
  return out;
}

export function Guide({ step, steps, onStep, onClose }: { step: number; steps: string[]; onStep: (s: number) => void; onClose: () => void }) {
  const [key, setKey] = useState<string | null>(null), [box, setBox] = useState<Box | null>(null), [place, setPlace] = useState({ n: 1, of: 1 });
  const card = useRef<HTMLElement>(null), target = useRef<HTMLElement | null>(null), at = useRef(0), end = useRef(false);

  const show = (list: Spot[], i: number) => {
    at.current = i;
    target.current = list[i].el;
    setKey(list[i].key);
    setPlace({ n: i + 1, of: list.length });
    const room = list[i].el.closest(".scroll")?.clientHeight ?? innerHeight;
    list[i].el.scrollIntoView({ block: list[i].el.offsetHeight > room - 40 ? "start" : "center" });
    // The first box takes the cursor, so a value can be typed at once.
    (list[i].el.querySelector<HTMLElement>("input:not([type=file]):not([type=radio]), select, textarea") ?? card.current?.querySelector<HTMLElement>(".primary"))?.focus({ preventScroll: true });
  };
  // A new builder step starts at its first box, or at its last when going back.
  useLayoutEffect(() => {
    setKey(null);
    const id = setTimeout(() => { const list = spots(); if (list.length) show(list, end.current ? list.length - 1 : 0); end.current = false; }, 60);
    return () => clearTimeout(id);
  }, [step]);

  // Answers can add, move or remove boxes, so the open one is found again on every frame.
  useLayoutEffect(() => {
    if (!key) return;
    let id = 0;
    const look = () => {
      const list = spots(), i = list.findIndex((x) => x.key === key);
      if (i < 0) { if (list.length) show(list, Math.min(at.current, list.length - 1)); return; }
      at.current = i;
      target.current = list[i].el;
      setPlace((o) => (o.n === i + 1 && o.of === list.length ? o : { n: i + 1, of: list.length }));
      // A tall box is cut to the part of the list that shows.
      const r = list[i].el.getBoundingClientRect(), v = list[i].el.closest(".scroll")?.getBoundingClientRect(), y = Math.max(r.y, v ? v.y + PAD : 0);
      const b = { x: Math.round(r.x - PAD), y: Math.round(y - PAD), w: Math.round(r.width + PAD * 2), h: Math.round(Math.max(20, Math.min(r.bottom, v ? v.bottom - PAD : innerHeight) - y) + PAD * 2) };
      setBox((o) => (o?.x === b.x && o.y === b.y && o.w === b.w && o.h === b.h ? o : b));
      id = requestAnimationFrame(look);
    };
    look();
    return () => cancelAnimationFrame(id);
  }, [key]);

  const close = () => { store.set("builder-guide", true); onClose(); };
  const move = (d: 1 | -1) => {
    const list = spots(), i = at.current + d;
    if (list[i]) show(list, i);
    else if (d < 0 && step > 2) { end.current = true; onStep(step - 1); }
    else if (d > 0 && step < steps.length) onStep(step + 1);
    else if (d > 0) close();
  };
  const act = useRef({ close, move });
  act.current = { close, move };
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); act.current.close(); }
      else if (e.key === "Enter" && el instanceof HTMLInputElement && el.type === "text") { e.preventDefault(); act.current.move(1); }
      else if (e.key === "Tab") {
        // Tab stays between the highlighted box and the card.
        e.preventDefault();
        e.stopImmediatePropagation();
        const all = [target.current, card.current].flatMap((x) => [...(x?.querySelectorAll<HTMLElement>("button, input, select, textarea, summary") ?? []), ...(x?.matches("button") ? [x] : [])]).filter((x) => !x.matches(":disabled") && x.getClientRects().length);
        all[(all.indexOf(document.activeElement as HTMLElement) + (e.shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
      }
    };
    addEventListener("keydown", press, true);
    return () => removeEventListener("keydown", press, true);
  }, []);

  if (!key || !box) return null;
  const [title, text] = WORDS[key], last = step === steps.length && place.n === place.of;
  const W = innerWidth, H = innerHeight, q = Math.min(20, box.w / 2, box.h / 2), cw = 340, ch = card.current?.offsetHeight ?? 220;
  const hole = `M${box.x + q} ${box.y}h${box.w - 2 * q}a${q} ${q} 0 0 1 ${q} ${q}v${box.h - 2 * q}a${q} ${q} 0 0 1 ${-q} ${q}h${2 * q - box.w}a${q} ${q} 0 0 1 ${-q} ${-q}v${2 * q - box.h}a${q} ${q} 0 0 1 ${q} ${-q}Z`;
  const fit = (v: number, size: number, max: number) => Math.min(Math.max(16, v), max - size - 16);
  // Beside the box when there is room, otherwise below or above it.
  const spot = box.x + box.w + cw + 32 < W ? { left: box.x + box.w + 16, top: fit(box.y, ch, H) }
    : { left: fit(box.x + box.w - cw, cw, W), top: box.y + box.h + ch + 32 < H ? box.y + box.h + 16 : Math.max(16, box.y - ch - 16) };
  return createPortal(
    <div className="tutorial guide">
      <div className="tutorial-veil" style={{ clipPath: `path(evenodd, "M0 0H${W}V${H}H0Z${hole}")` }} />
      <div className="tutorial-ring" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />
      <section className="tutorial-card" role="dialog" aria-label={title} style={spot} ref={card}>
        <p className="guide-step">{steps[step - 1]}, {place.n} of {place.of}</p>
        <div key={key} className="tutorial-text" aria-live="polite"><h2>{title}</h2><p>{text}</p></div>
        <footer>
          <button type="button" className="skip" onClick={close}>{last ? "Close" : "Skip"}</button>
          <span className="push" />
          <button type="button" className="skip" disabled={step === 2 && place.n === 1} onClick={() => move(-1)}>Back</button>
          <button type="button" className="primary" onClick={() => move(1)}>{last ? "Done" : "Next"}</button>
        </footer>
      </section>
    </div>, document.body);
}
