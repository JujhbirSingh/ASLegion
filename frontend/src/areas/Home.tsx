import { useEffect } from "react";
import { useOrbits } from "../orbit/store";
import { type Area, useShell } from "../shell";
import { Icon } from "../ui/Glass";

const CARDS: { id: Area; name: string; text: string }[] = [
  { id: "rocket", name: "Rocket Lab", text: "Build a rocket, fly it and see where it could land" },
  { id: "weather", name: "Weather Planning", text: "Find a good launch day with the real forecast" },
  { id: "satellites", name: "Satellite Explorer", text: "Follow real satellites and plan laser links" },
];

/** The opening view: the Earth with satellites, and the way into the three work areas. */
export function Home() {
  const s = useShell(), o = useOrbits(s.orbits);
  useEffect(() => {
    s.handlers.current.home = { pick: (id) => { if (id?.kind === "sat") { s.orbits.setFocus(id.id); s.go("satellites"); } } };
  }, [s]);
  return (
    <section className="welcome">
      <h2><span>Build it.</span><br /><span>Simulate it.</span></h2>
      <p className="tagline">The all in one simulation engine for rocketry enthusiasts.</p>
      <ul>{CARDS.map((c) => <li key={c.id}><button type="button" className="glass" onClick={() => s.go(c.id)}><strong>{c.name}</strong><span>{c.text}</span><Icon name="open" /></button></li>)}</ul>
      <p className="hint" role="status">{o.sats.length ? `${o.sats.length} satellites are on the globe now. Click one to open it.` : [...o.groups.values()].some((g) => g.state === "failed") ? "Satellite data could not be loaded. The other work areas still work." : "Loading satellites…"}</p>
    </section>
  );
}
