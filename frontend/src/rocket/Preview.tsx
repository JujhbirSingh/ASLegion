import { useEffect, useRef, useState } from "react";
import { mass, number } from "../format";
import type { Part } from "../types";
import { stageCount, totals } from "./assembly";
import { PreviewScene, type PreviewLabel } from "./PreviewScene";

/** The live 3D rocket beside the setup steps. */
export function Preview({ parts, selected, onSelect }: { parts: Part[]; selected: string | null; onSelect: (id: string | null) => void }) {
  const box = useRef<HTMLDivElement>(null), tags = useRef(new Map<string, HTMLElement>());
  const scene = useRef<PreviewScene | null>(null);
  const pick = useRef(onSelect);
  pick.current = onSelect;
  const [explode, setExplode] = useState(0);
  const [hidden, setHidden] = useState<number[]>([]);
  const [names, setNames] = useState(true);
  const [inside, setInside] = useState(false);
  const [labels, setLabels] = useState<PreviewLabel[]>([]);
  const [failed, setFailed] = useState(false);
  const n = stageCount(parts), t = totals(parts);

  useEffect(() => {
    try {
      const s = new PreviewScene(box.current!, (id) => pick.current(id));
      s.onFrame = (project) => {
        // Part names are pushed apart when they would overlap.
        const rows: { el: HTMLElement; x: number; y: number }[] = [];
        for (const l of s.labels) {
          const el = tags.current.get(l.key);
          if (!el) continue;
          const p = project(l.at);
          el.style.visibility = p.on ? "visible" : "hidden";
          if (l.kind === "tick") el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-100%, -50%)`;
          else rows.push({ el, x: p.x, y: p.y });
        }
        rows.sort((a, b) => a.y - b.y);
        let last = -99;
        for (const r of rows) { const y = Math.max(r.y, last + 26); last = y; r.el.style.transform = `translate(${r.x + 64}px, ${y}px) translateY(-50%)`; }
      };
      scene.current = s;
    } catch { setFailed(true); }
    return () => { scene.current?.destroy(); scene.current = null; };
  }, []);
  useEffect(() => {
    scene.current?.set(parts, { explode, hidden, labels: names, inside, selected });
    setLabels(scene.current?.labels ?? []);
  }, [parts, explode, hidden, names, inside, selected]);

  return (
    <section className="preview" aria-label="3D preview of the rocket">
      <div className="preview-canvas" ref={box} />
      {failed && <p className="alert">This browser cannot draw 3D graphics, so there is no preview. Everything else works.</p>}
      <div className="preview-labels" aria-hidden="true">
        {labels.map((l) => (
          <span key={l.key} className={`pl ${l.kind}${l.key === selected ? " on" : ""}`} ref={(el) => { if (el) tags.current.set(l.key, el); else tags.current.delete(l.key); }}>
            {l.number !== undefined && <i style={{ background: l.colour }}>{l.number}</i>}{l.text}{l.note && <small>{l.note}</small>}
          </span>
        ))}
      </div>
      <div className="preview-bar">
        <button type="button" className="chip" onClick={() => scene.current?.fit()}>Fit to view</button>
        {selected && <button type="button" className="chip" onClick={() => scene.current?.focus(selected)}>Zoom to part</button>}
        <label className="chip">Explode<input type="range" min="0" max="1" step="0.05" value={explode} onChange={(e) => setExplode(+e.target.value)} /></label>
        <button type="button" className="chip" aria-pressed={inside} onClick={() => setInside(!inside)}>See inside</button>
        <button type="button" className="chip" aria-pressed={names} onClick={() => setNames(!names)}>Names</button>
        {n > 1 && <div className="segmented" role="group" aria-label="Stages shown">{Array.from({ length: n }, (_, i) => i + 1).map((s) => <button key={s} type="button" aria-pressed={!hidden.includes(s)} onClick={() => setHidden(hidden.includes(s) ? hidden.filter((x) => x !== s) : [...hidden, s])}>Stage {s}</button>)}</div>}
      </div>
      <dl className="preview-size">
        <div><dt>Length</dt><dd>{t.length ? `${number(t.length)} m` : "Unknown"}</dd></div>
        <div><dt>Width</dt><dd>{t.diameter ? `${number(t.diameter)} m` : "Unknown"}</dd></div>
        <div><dt>Mass at launch</dt><dd>{t.launch ? `${mass(t.launch)}${t.noDry.length || t.noPropellant.length ? " so far" : ""}` : "Unknown"}</dd></div>
      </dl>
      {t.noSize.length > 0 && <p className="preview-note">See-through parts have no size yet. Their shape is a stand-in.</p>}
    </section>
  );
}
