import { partColour } from "../format";
import type { Part } from "../types";

/** Side view at one scale in both directions. Parts without dimensions are left out. */
export function VehicleDrawing({ parts, open, onOpen }: { parts: Part[]; open: string | null; onOpen: (id: string) => void }) {
  let x = 0, host = { x: 0, d: 0 };
  const boxes = parts.map((c, i) => {
    const L = c.length_m ?? 0, d = c.diameter_m ?? 0;
    let x0 = x, off = 0;
    if (c.attach === "inline") { host = { x, d }; x += L; } else {
      x0 = host.x + c.base_offset_m;
      off = c.attach === "strapped" ? c.radial_offset_m ?? (host.d + d) / 2 : 0;
    }
    return { c, i, x0, L, d, off };
  }).filter((b) => b.L > 0 && b.d > 0);
  const missing = parts.length - boxes.length;
  if (!boxes.length) return <div className="drawing empty"><p>Enter a length and diameter to draw the rocket.</p></div>;
  const end = Math.max(...boxes.map((b) => b.x0 + b.L));
  const half = Math.max(...boxes.map((b) => b.off + b.d / 2 + (b.c.fins?.span_m ?? 0)));
  const h = Math.max(half * 2, end * 0.16), pad = end * 0.02;
  const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100].find((s) => end / s <= 7) ?? 200;
  const order = [...boxes].sort((a, b) => a.off - b.off);
  return (
    <figure className="drawing">
      <svg viewBox={`${-pad} ${-h / 2 - pad} ${end + 2 * pad} ${h + pad * 2 + end * 0.07}`} role="group" aria-label="Side view of the rocket, nose to the right">
        {order.flatMap((b) => (b.off ? (b.c.count > 1 ? [b.off, -b.off] : [b.off]) : [0]).map((y) => (
          <g key={`${b.c.id}${y}`} transform={`translate(${b.x0} ${y})`} className={open === b.c.id ? "on" : undefined} role="button" tabIndex={y >= 0 ? 0 : -1}
            aria-label={b.c.name} onClick={() => onOpen(b.c.id)} onKeyDown={(e) => { if (e.key === "Enter") onOpen(b.c.id); }}>
            <title>{b.c.name}</title>
            {b.c.fins && [1, -1].map((s) => {
              const n = b.c.fins!, r = (s * b.d) / 2, le = n.position_m + n.root_chord_m;
              return <path key={s} d={`M${n.position_m} ${r}H${le}L${le - n.sweep_m} ${r + s * n.span_m}H${le - n.sweep_m - n.tip_chord_m}Z`} fill={partColour(b.i)} />;
            })}
            <path d={outline(b.c, b.L, b.d)} fill={partColour(b.i)} strokeDasharray={b.c.attach === "enclosing" ? "4 3" : undefined} fillOpacity={b.c.attach === "enclosing" ? 0.5 : 1} />
          </g>
        )))}
        <g className="ruler" transform={`translate(0 ${h / 2 + pad})`}>
          <path d={`M0 0H${end}`} />
          {Array.from({ length: Math.floor(end / step + 1e-9) + 1 }, (_, i) => +(i * step).toPrecision(6)).map((v) => (
            <g key={v} transform={`translate(${v} 0)`}><path d={`M0 0V${end * 0.012}`} /><text y={end * 0.052} fontSize={end * 0.036} textAnchor={v === 0 ? "start" : "middle"}>{v}{v === 0 ? " m" : ""}</text></g>
          ))}
        </g>
      </svg>
      {missing > 0 && <figcaption className="hint">{missing === 1 ? "One part is" : `${missing} parts are`} not drawn because the length or diameter is unknown.</figcaption>}
    </figure>
  );
}

function outline(c: Part, L: number, d: number) {
  const r = d / 2;
  if (c.shape === "cone") return `M0 ${-r}L${L} 0L0 ${r}Z`;
  if (c.shape === "ogive") return `M0 ${-r}Q${L * 0.55} ${-r} ${L} 0Q${L * 0.55} ${r} 0 ${r}Z`;
  if (c.shape === "frustum") { const t = (c.top_diameter_m ?? d / 2) / 2; return `M0 ${-r}L${L} ${-t}V${t}L0 ${r}Z`; }
  if (c.nose === "flat") return `M0 ${-r}H${L}V${r}H0Z`;
  const n = Math.min(c.nose_length_m ?? (c.nose === "hemisphere" ? r : 3 * r), L), b = L - n;
  if (c.nose === "cone") return `M0 ${-r}H${b}L${L} 0L${b} ${r}H0Z`;
  if (c.nose === "ogive") return `M0 ${-r}H${b}Q${b + n * 0.55} ${-r} ${L} 0Q${b + n * 0.55} ${r} ${b} ${r}H0Z`;
  return `M0 ${-r}H${b}A${n} ${r} 0 0 1 ${b} ${r}H0Z`;
}
