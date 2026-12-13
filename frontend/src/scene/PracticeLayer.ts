// Draws the pieces of a practice breakup. Positions come from the calculation service.
import { Cartesian2, Cartesian3, Color, HorizontalOrigin, type Label, LabelCollection, LabelStyle, Material, type PointPrimitive, PointPrimitiveCollection, type Polyline, PolylineCollection, PrimitiveCollection, type Scene } from "cesium";
import type { Practice } from "../types";
import type { PickId } from "./SimLayer";

export const FALLS = "#ffb02e", STAYS = "#6fd3ff";
const TRAIL_S = 900, INK = Color.fromCssColorString("#121212");

export class PracticeLayer {
  private root: PrimitiveCollection;
  private data: Practice | null = null;
  private rows: { dot: PointPrimitive; line: Polyline; mark: PointPrimitive | null; pts: Cartesian3[]; t: number[] }[] = [];
  private tag: Label | null = null;

  constructor(scene: Scene) { this.root = scene.primitives.add(new PrimitiveCollection()); }

  get active() { return this.data; }

  set(p: Practice | null) {
    this.data = p;
    this.root.removeAll();
    this.rows = [];
    this.tag = null;
    if (!p) return;
    const lines: PolylineCollection = this.root.add(new PolylineCollection()), dots: PointPrimitiveCollection = this.root.add(new PointPrimitiveCollection()), tags: LabelCollection = this.root.add(new LabelCollection());
    for (const q of p.pieces) {
      const css = Color.fromCssColorString(q.landed ? FALLS : STAYS), id: PickId = { kind: "piece", id: q.id };
      const pts = q.t.map((_, i) => new Cartesian3(q.p[i * 3], q.p[i * 3 + 1], q.p[i * 3 + 2]));
      this.rows.push({
        pts, t: q.t,
        dot: dots.add({ position: pts[0], pixelSize: q.id === 1 ? 10 : 6, color: css, outlineColor: INK, outlineWidth: 1.5, show: false, id }),
        line: lines.add({ positions: [], width: 1.6, material: Material.fromType("Color", { color: css.withAlpha(0.5) }), id }),
        mark: q.landed ? dots.add({ position: pts[pts.length - 1], pixelSize: 7, color: css.withAlpha(0.15), outlineColor: css, outlineWidth: 2, show: false, id }) : null,
      });
    }
    this.tag = tags.add({ position: this.rows[0].pts[0], text: "Practice breakup, not real", font: "17px 'Instrument Serif', serif", fillColor: Color.WHITE, outlineColor: INK, outlineWidth: 4,
      style: LabelStyle.FILL_AND_OUTLINE, pixelOffset: new Cartesian2(14, -12), horizontalOrigin: HorizontalOrigin.LEFT, show: false });
  }

  private at(r: { pts: Cartesian3[]; t: number[] }, t: number): [Cartesian3, number] {
    let a = 0, b = r.t.length - 1;
    if (t >= r.t[b]) return [r.pts[b], b];
    while (b - a > 1) { const m = (a + b) >> 1; if (r.t[m] <= t) a = m; else b = m; }
    const f = (t - r.t[a]) / (r.t[b] - r.t[a] || 1), p = Cartesian3.lerp(r.pts[a], r.pts[b], f, new Cartesian3());
    const radius = Cartesian3.magnitude(r.pts[a]) * (1 - f) + Cartesian3.magnitude(r.pts[b]) * f;
    return [Cartesian3.multiplyByScalar(p, radius / Cartesian3.magnitude(p), p), a];
  }

  /** The main piece, and how far the pieces still flying are from it. */
  spread(t: number) {
    const main = this.at(this.rows[0], t)[0];
    let far = 0;
    for (const r of this.rows) if (t < r.t[r.t.length - 1]) far = Math.max(far, Cartesian3.distance(main, this.at(r, t)[0]));
    return { main, far };
  }

  update(t: number) {
    const p = this.data;
    if (!p) return;
    const on = t >= p.t_s;
    for (const r of this.rows) {
      const end = r.t[r.t.length - 1], [here, i] = this.at(r, t);
      r.dot.show = on && t <= end;
      r.dot.position = here;
      if (r.mark) r.mark.show = on;
      if (r.mark) r.mark.color = r.mark.outlineColor.withAlpha(t >= end ? 0.95 : 0.15);
      let first = i;
      while (first > 0 && r.t[first] > Math.min(t, end) - TRAIL_S) first--;
      r.line.positions = on && t < end + 300 ? [...r.pts.slice(first, i + 1), here] : [];
    }
    if (this.tag) { this.tag.show = on; this.tag.position = this.at(this.rows[0], t)[0]; }
  }
}
