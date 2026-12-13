// The shared pieces of the interface: icons, switches, menus, the side panel, pop-ups and notices.
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, Compass, Crosshair, Flame, Globe, Info, Layers, LocateFixed, Map as MapIcon, Minus, Pause, Play, Plus, Search, Settings as SettingsIcon, SkipBack, TriangleAlert, X } from "lucide-react";
import { useShell } from "../shell";

const ICONS = {
  chevron: ChevronDown, close: X, target: LocateFixed, layers: Layers, open: ArrowUpRight, search: Search, plus: Plus, minus: Minus, back: ChevronLeft, next: ChevronRight, play: Play, pause: Pause, restart: SkipBack,
  gear: SettingsIcon, compass: Compass, map: MapIcon, globe: Globe, info: Info, warning: TriangleAlert, landing: Crosshair, flame: Flame,
};
export function Icon({ name }: { name: keyof typeof ICONS }) {
  const I = ICONS[name];
  return <I className={`ico ico-${name}`} strokeWidth={1.75} aria-hidden="true" fill={name === "play" || name === "pause" ? "currentColor" : "none"} />;
}

/** Background that is useful but not needed at once, behind a small button. */
export function Explain({ label = "About this", children }: { label?: string; children: ReactNode }) {
  return <details className="info"><summary><Icon name="info" />{label}</summary><div>{children}</div></details>;
}

/** An on and off switch with its name on the left. */
export function Toggle({ label, note, on, onChange, disabled }: { label: string; note?: ReactNode; on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="toggle-row">
      <label><span>{label}</span><input type="checkbox" role="switch" className="switch" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /></label>
      {note && <p className="hint">{note}</p>}
    </div>
  );
}

/** A small box above the globe that opens a list. Closes on a click elsewhere and with Escape. */
export function Drop({ label, count, className, children }: { label: string; count?: number; className?: string; children: (close: () => void) => ReactNode }) {
  const box = useRef<HTMLDetailsElement>(null), [open, setOpen] = useState(false);
  const close = () => { if (box.current) box.current.open = false; };
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { close(); box.current?.querySelector("summary")?.focus(); } };
    addEventListener("pointerdown", away); addEventListener("keydown", key);
    return () => { removeEventListener("pointerdown", away); removeEventListener("keydown", key); };
  }, [open]);
  return (
    <details className={`drop ${className ?? ""}`} ref={box} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{label}{!!count && <span className="count">{count}</span>}<Icon name="chevron" /></summary>
      <div className="glass">{open && children(close)}</div>
    </details>
  );
}
/** The same small box as a plain choice. */
export function DropSelect({ label, value, onChange, children }: { label: string; value: string | number; onChange: (v: string) => void; children: ReactNode }) {
  return <label className="drop pick" title={label}><span className="sr">{label}</span><select value={value} onChange={(e) => onChange(e.target.value)}>{children}</select><Icon name="chevron" /></label>;
}

/** The panel on the left, with its tabs on top and the current figures at the bottom. On a narrow screen it is a sheet that opens from below. */
export function SidePanel<T extends string>({ label, tabs, value, onTab, children, foot }: { label: string; tabs: { id: T; name: string; hint?: string }[]; value: T; onTab: (t: T) => void; children: ReactNode; foot?: ReactNode }) {
  const [open, setOpen] = useState(false), list = useRef<HTMLDivElement>(null);
  // A light pill slides to the open tab.
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const put = () => { const b = el.querySelector<HTMLElement>("[aria-selected='true']"); if (b?.offsetWidth) { el.style.setProperty("--x", `${b.offsetLeft}px`); el.style.setProperty("--w", `${b.offsetWidth}px`); } };
    put();
    const o = new ResizeObserver(put);
    o.observe(el);
    return () => o.disconnect();
  }, [value]);
  const step = (e: React.KeyboardEvent) => {
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!d) return;
    e.preventDefault();
    const i = (tabs.findIndex((t) => t.id === value) + d + tabs.length) % tabs.length;
    onTab(tabs[i].id);
    (list.current?.children[i] as HTMLElement | undefined)?.focus();
  };
  return (
    <aside className={open ? "panel glass open" : "panel glass"} aria-label={label}>
      <button type="button" className="panel-handle" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Close the panel" : tabs.find((t) => t.id === value)?.name}<Icon name="chevron" /></button>
      <div className="pill-tabs" role="tablist" aria-label={label} ref={list} onKeyDown={step}>
        {tabs.map((t) => <button key={t.id} type="button" role="tab" title={t.hint} aria-selected={t.id === value} tabIndex={t.id === value ? 0 : -1} onClick={() => { onTab(t.id); setOpen(true); }}>{t.name}</button>)}
      </div>
      {children}
      {foot && <footer className="panel-foot">{foot}</footer>}
    </aside>
  );
}
/** A heading in the side panel that opens and closes its content. */
export function Section({ title, note, open, onToggle, children }: { title: string; note?: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section className={open ? "part open" : "part"}>
      <h3><button type="button" aria-expanded={open} onClick={onToggle}>{title}<Icon name="chevron" />{note && <span>{note}</span>}</button></h3>
      {open && <div className="part-in">{children}</div>}
    </section>
  );
}

/** What the colours on the globe mean, under the small boxes. */
export function MapKey({ title = "Map key", children }: { title?: string; children: ReactNode }) {
  const [open] = useState(() => innerWidth > 900);
  return <details className="map-key glass" open={open}><summary>{title}<Icon name="chevron" /></summary><div>{children}</div></details>;
}

/** A large glass pop-up over the blurred globe. Keeps the keyboard inside and gives the focus back when it closes. */
export function Modal({ label, onClose, className, hidden, children }: { label: string; onClose: () => void; className?: string; /** Keeps its content but steps aside, for example to pick a point on the globe. */ hidden?: boolean; children: ReactNode }) {
  const { scene } = useShell(), box = useRef<HTMLElement>(null), leave = useRef(onClose);
  leave.current = onClose;
  useLayoutEffect(() => {
    if (hidden) return;
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const key = (e: KeyboardEvent) => {
      const stack = document.querySelectorAll(".scrim:not([hidden]) > .modal");
      if (stack[stack.length - 1] !== box.current) return;
      if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); leave.current(); }
      if (e.key !== "Tab") return;
      const all = [...box.current!.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, summary, [tabindex='0']")].filter((x) => !x.matches(":disabled") && x.getClientRects().length);
      const first = all[0], last = all[all.length - 1], at = document.activeElement;
      if (e.shiftKey && (at === first || at === box.current)) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && at === last) { e.preventDefault(); first?.focus(); }
    };
    addEventListener("keydown", key);
    // The globe is blurred now, so it does not need every frame.
    const v = scene.current?.viewer, rate = v?.targetFrameRate;
    if (v) v.targetFrameRate = 20;
    return () => { removeEventListener("keydown", key); if (v && !v.isDestroyed()) v.targetFrameRate = rate as number; if (before?.isConnected) before.focus(); };
  }, [hidden, scene]);
  return createPortal(
    <div className="scrim" hidden={hidden}>
      <section className={`modal glass ${className ?? ""}`} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} ref={box}>
        <button type="button" className="modal-close" aria-label={`Close ${label}`} onClick={onClose}><Icon name="close" /></button>
        {children}
      </section>
    </div>, document.body);
}

export type Tone = "error" | "caution" | "info";
const TITLES: Record<Tone, string> = { error: "Problem", caution: "Warning", info: "Note" };
/** At most this many timed cards at once. A further one removes the oldest. */
const MOST = 3, timed: (() => void)[] = [];
/** A small card above the timeline. Warnings and notes leave by themselves after 15 seconds, shown by the bar at their foot. Pointing at a card stops its time. Problems stay until they are closed. */
export function Notice({ tone = "info", title, id, children, onDismiss }: { tone?: Tone; title?: string; /** Names the notice when its text keeps changing. */ id: string; children: ReactNode; onDismiss?: () => void }) {
  const { notes } = useShell(), [gone, setGone] = useState<string | null>(null), [leaving, setLeaving] = useState(false);
  const shown = !!notes && gone !== id, ends = tone !== "error", leave = useRef(() => {});
  leave.current = () => { setLeaving(true); setTimeout(() => { setGone(id); setLeaving(false); onDismiss?.(); }, 220); };
  useEffect(() => {
    if (!shown || !ends) return;
    const f = () => leave.current();
    timed.push(f);
    while (timed.length > MOST) timed.shift()!();
    return () => { const i = timed.indexOf(f); if (i >= 0) timed.splice(i, 1); };
  }, [shown, ends, id]);
  if (!shown) return null;
  return createPortal(
    <div className={`notice ${tone}${leaving ? " leaving" : ""}`} role={tone === "error" ? "alert" : "status"}>
      <Icon name={tone === "info" ? "info" : "warning"} />
      <div><strong>{title ?? TITLES[tone]}</strong><p>{children}</p></div>
      <button type="button" aria-label="Dismiss" onClick={() => leave.current()}><Icon name="close" /></button>
      {ends && <i key={id} className="life" onAnimationEnd={() => leave.current()} />}
    </div>, notes);
}

/** Tells the layout how tall the timeline is, so notices and drawers can sit on top of it. */
export function useTall(box: React.RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = box.current, root = document.documentElement;
    if (!el) return;
    const set = () => root.style.setProperty("--tl", `${el.offsetHeight}px`);
    set();
    const o = new ResizeObserver(set);
    o.observe(el);
    return () => { o.disconnect(); root.style.setProperty("--tl", "0px"); };
  }, [box]);
}
