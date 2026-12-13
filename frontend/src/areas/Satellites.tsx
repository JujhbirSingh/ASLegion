import { useEffect, useMemo, useState } from "react";
import { useOrbits } from "../orbit/store";
import { Card, Compare, Finder, Groups, SatFoot } from "../satellites/Browse";
import { usePasses } from "../satellites/common";
import { Coverage } from "../satellites/Coverage";
import { CoverKey, CoverPicker, useGroupCover } from "../satellites/GroupCover";
import { Laser } from "../satellites/Laser";
import { Radio } from "../satellites/Radio";
import { Records } from "../satellites/Records";
import { useShell } from "../shell";
import { Drop, SidePanel, Toggle, Explain } from "../ui/Glass";
import { GlobeControls } from "../ui/GlobeControls";
import { type TimeMark, WorldTimeline } from "../ui/WorldTimeline";

type Tab = "sats" | "coverage" | "radio" | "laser" | "records";
const TABS: { id: Tab; name: string; hint: string }[] = [{ id: "sats", name: "Satellites", hint: "Find and compare satellites" }, { id: "coverage", name: "Coverage", hint: "Where satellites are in view" }, { id: "radio", name: "Radio", hint: "Radio link" }, { id: "laser", name: "Laser", hint: "Laser link" }, { id: "records", name: "Signals", hint: "Public transmitter records" }];

export function Satellites({ active }: { active: boolean }) {
  const s = useShell(), o = useOrbits(s.orbits), [tab, setTab] = useState<Tab>("sats"), sat = o.get(o.focus), passes = usePasses(o, active ? o.focus : null, s.place, 10);
  const [view, setView] = useState<"count" | "groups">("count"), counting = tab === "coverage" && view === "count";
  const colours = active && s.layers.coverage && !counting, shares = useGroupCover(o, colours);
  useEffect(() => { s.scene.current?.sats.setCover(colours); }, [colours, s.scene]);
  const picked = () => { setView("groups"); s.setLayers({ coverage: true }); };
  const focus = (id: number) => { o.setFocus(id); void s.scene.current?.follow(); };
  // Coverage adds its own handler for clicks on the ground while it is open.
  s.handlers.current.satellites = { pick: (id) => { if (id?.kind === "sat") focus(id.id); } };
  const marks = useMemo<TimeMark[]>(() => (passes?.list ?? []).map((p) => ({ t: p.from, to: p.to, kind: "pass", label: `${sat?.name ?? "Satellite"} passes, up to ${Math.round(p.peakEl)}°` })), [passes, sat?.name]);
  if (!active) return null;
  const box = (k: "icons" | "trails" | "ground" | "footprints", name: string) => <Toggle label={name} on={o[k]} onChange={(v) => o.set({ [k]: v })} />;
  return (
    <>
      <SidePanel label="Satellite Explorer" tabs={TABS} value={tab} onTab={setTab} foot={sat ? <SatFoot o={o} sat={sat} /> : <><p className="t-name">No satellite chosen</p><p className="t-sub">Click one on the globe or in the list.</p></>}>
        <div className="scroll" key={tab}>
          {tab === "sats" && <>{sat && <Card o={o} sat={sat} passes={passes?.list ?? null} onFollow={() => void s.scene.current?.follow()} />}<Compare o={o} onFocus={focus} /><Finder o={o} onFocus={focus} /><Groups o={o} /></>}
          {tab === "coverage" && <>
            <div className="segmented" role="group" aria-label="What the map shows"><button type="button" aria-pressed={view === "count"} onClick={() => setView("count")}>Count satellites</button><button type="button" aria-pressed={view === "groups"} onClick={() => setView("groups")}>Colour by group</button></div>
            {view === "count" ? <Coverage o={o} shown={s.layers.coverage} /> : <section><h2>Coverage by group</h2><CoverPicker o={o} onChange={picked} /><p className="hint">In view does not mean there is service.</p><Explain>Worked out from public orbital data. Groups of up to 200 satellites also get a circle for each one.</Explain></section>}
          </>}
          {tab === "radio" && <Radio o={o} sat={sat} />}
          {tab === "laser" && <Laser o={o} sat={sat} />}
          {tab === "records" && <Records sat={sat} />}
        </div>
      </SidePanel>
      <GlobeControls follow={sat ? `Follow ${sat.name}` : null}>
        <Drop label="Satellite display">{() => <>{box("icons", "Satellites")}{box("trails", "Orbits")}{box("ground", "Tracks on the ground")}{box("footprints", "Areas that see them")}</>}</Drop>
        <Drop label="Coverage by group" count={o.covered().length}>{() => <CoverPicker o={o} onChange={picked} />}</Drop>
      </GlobeControls>
      {colours && <CoverKey o={o} shares={shares} />}
      <WorldTimeline marks={marks} span={12} note={sat && marks.length ? `Bars show passes of ${sat.name} over ${s.place.name}` : undefined} />
    </>
  );
}
