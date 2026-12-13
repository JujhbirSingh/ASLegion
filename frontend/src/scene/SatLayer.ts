// Satellites as points, with orbit trails, ground tracks, footprints and possible links for the selected ones.
import {
  ArcType, BillboardCollection, Cartesian2, Cartesian3, Cartographic, Color, Entity, HorizontalOrigin, JulianDate, Label, LabelCollection, LabelStyle, LagrangePolynomialApproximation, Material, NearFarScalar, PathGraphics,
  PointPrimitive, PointPrimitiveCollection, PolylineCollection, PolylineDashMaterialProperty, ReferenceFrame, SampledPositionProperty, VerticalOrigin, type Viewer,
} from "cesium";
import { COVER_COLOURS, type OrbitStore } from "../orbit/store";
import { footprintAngle, shape } from "../orbit/math";
import type { PickId } from "./SimLayer";

const FONT = "17px 'Instrument Serif', serif";
const NAVY = Color.fromCssColorString("#121212");
const DOT = Color.fromCssColorString("#dfeaf0"), LINK = Color.fromCssColorString("#19e0c0");
/** Colours of selected satellites, in the order they were chosen. */
export const SAT_COLOURS = ["#ffd60a", "#3d8bff", "#ff3b30", "#1fd655", "#ffffff", "#ffd60a", "#3d8bff", "#ff3b30"];
/** Groups up to this size also get a circle for every satellite. Larger groups show only their joined area. */
const CIRCLES = 200;
interface Trail { property: SampledPositionProperty; entities: Entity[]; from: number; to: number; period: number; track: Cartesian3[]; times: number[] }

export class SatLayer {
  private dots: PointPrimitiveCollection;
  private lines: PolylineCollection;
  private labels: LabelCollection;
  private marks: BillboardCollection;
  private points: PointPrimitive[] = [];
  private tags = new Map<number, Label>();
  private trails = new Map<number, Trail>();
  private generation = -1;
  private version = -1;
  private span: { from: number; to: number; a: Float64Array; b: Float64Array; generation: number } | null = null;
  private asking = false;
  private visible = true;
  private lastTrack = 0;
  private linksKey = "";
  private links: PolylineCollection;
  private lastNow = 0;
  private circles: { id: number; colour: Color }[] = [];
  /** Set while the coverage by group is drawn. */
  showCover = false;
  /** Possible links to draw, as pairs of catalogue numbers, with the one under study first. */
  edges: { pairs: [number, number][]; ground: { site: Cartesian3; id: number } | null } = { pairs: [], ground: null };
  positions: Cartesian3[] = [];

  constructor(private viewer: Viewer, private store: OrbitStore) {
    const p = viewer.scene.primitives;
    this.lines = p.add(new PolylineCollection());
    this.links = p.add(new PolylineCollection());
    this.dots = p.add(new PointPrimitiveCollection());
    this.marks = p.add(new BillboardCollection({ scene: viewer.scene }));
    this.labels = p.add(new LabelCollection({ scene: viewer.scene }));
  }
  setVisible(v: boolean) {
    this.visible = v;
    for (const c of [this.dots, this.lines, this.labels, this.links, this.marks]) c.show = v;
    this.labels.show = v && this.names;
    for (const t of this.trails.values()) for (const e of t.entities) e.show = v && this.store.trails;
  }
  setCover(on: boolean) { if (this.showCover !== on) { this.showCover = on; this.version = -1; } }
  /** Names next to the chosen satellites. The opening page has none. */
  setNames(on: boolean) { this.names = on; this.labels.show = on && this.visible; }
  private names = true;
  get shown() { return this.visible; }

  position(id: number): Cartesian3 | null { const i = this.store.index.get(id); return i === undefined ? null : this.positions[i] ?? null; }
  /** Earth-fixed position and velocity now, interpolated from the last two propagated times. */
  state(id: number): number[] | null {
    const i = this.store.index.get(id), s = this.span;
    if (i === undefined || !s || s.generation !== this.store.generation || !Number.isFinite(s.a[i * 6])) return null;
    const out: number[] = [];
    hermite(s, i, this.lastNow, out);
    return out;
  }

  private rebuild() {
    const s = this.store;
    this.generation = s.generation;
    this.dots.removeAll();
    this.span = null;
    this.positions = s.sats.map(() => new Cartesian3());
    this.points = s.sats.map((x) => this.dots.add({ position: Cartesian3.ZERO, pixelSize: 3, color: DOT, show: false, id: { kind: "sat", id: x.id } satisfies PickId, scaleByDistance: new NearFarScalar(2e6, 1.8, 4e7, 0.9) }));
    for (const id of [...this.trails.keys()]) this.dropTrail(id);
  }
  private dropTrail(id: number) { const t = this.trails.get(id); if (t) for (const e of t.entities) this.viewer.entities.remove(e); this.trails.delete(id); }

  private style() {
    const s = this.store;
    this.version = s.version;
    this.labels.removeAll();
    this.tags.clear();
    const many = s.sats.length > 1500, groups = this.showCover ? s.covered() : [], tint = new Map<number, Color>();
    this.circles = [];
    for (const g of groups) {
      const colour = Color.fromCssColorString(COVER_COLOURS[s.cover[g]]), ids = s.ids(g);
      for (const id of ids) { if (!tint.has(id)) tint.set(id, colour); if (ids.length <= CIRCLES) this.circles.push({ id, colour }); }
    }
    s.sats.forEach((x, i) => {
      const k = s.selected.indexOf(x.id), p = this.points[i];
      p.pixelSize = k >= 0 ? 9 : many ? (tint.has(x.id) ? 3 : 2.4) : 4.5;
      p.color = k >= 0 ? Color.fromCssColorString(SAT_COLOURS[k]) : tint.get(x.id) ?? DOT.withAlpha(tint.size ? 0.4 : many ? 0.75 : 0.95);
      p.outlineColor = x.id === s.focus ? Color.WHITE : NAVY;
      p.outlineWidth = k >= 0 ? (x.id === s.focus ? 2.5 : 1.5) : 0;
    });
    s.selected.forEach((id, k) => {
      const x = s.get(id);
      if (x) this.tags.set(id, this.labels.add({
        position: Cartesian3.ZERO, text: x.name, font: FONT, fillColor: Color.fromCssColorString(SAT_COLOURS[k]), outlineColor: NAVY, outlineWidth: 4, style: LabelStyle.FILL_AND_OUTLINE, show: false,
        pixelOffset: new Cartesian2(12, 0), horizontalOrigin: HorizontalOrigin.LEFT, verticalOrigin: VerticalOrigin.CENTER, id: { kind: "sat", id } satisfies PickId,
      }));
    });
    for (const id of [...this.trails.keys()]) if (!s.selected.includes(id)) this.dropTrail(id);
    this.trails.forEach((t, id) => { const c = Color.fromCssColorString(SAT_COLOURS[s.selected.indexOf(id)]); t.entities.forEach((e, i) => { e.show = this.visible && s.trails; e.path!.material = (i ? new PolylineDashMaterialProperty({ color: c.withAlpha(0.8), dashLength: 12 }) : c) as never; e.path!.width = (id === s.focus ? 3 : 2) as never; }); });
    this.lastTrack = 0;
  }

  /** Samples one orbit before and after now. The two paths read them through Cesium's own clock. */
  private async trail(id: number, now: number) {
    const x = this.store.get(id);
    if (!x) return;
    const period = shape(x.omm).period_s * 1000, gen = this.store.generation;
    const old = this.trails.get(id);
    if (old && now - old.from > period * 1.02 && old.to - now > period * 1.02) return;
    const from = now - period * 1.35, to = now + period * 1.35;
    const t: Trail = old ?? { property: new SampledPositionProperty(ReferenceFrame.FIXED), entities: [], from, to, period, track: [], times: [] };
    t.from = from; t.to = to;
    this.trails.set(id, t);
    const r = await this.store.ask("path", { id, from, to, step: period / 120 });
    if (gen !== this.store.generation || this.trails.get(id) !== t || !r.t.length) return;
    const property = new SampledPositionProperty(ReferenceFrame.FIXED);
    property.setInterpolationOptions({ interpolationDegree: 5, interpolationAlgorithm: LagrangePolynomialApproximation });
    property.addSamples(r.t.map((ms) => JulianDate.fromDate(new Date(ms))), Cartesian3.unpackArray(r.p));
    t.property = property;
    t.times = r.t;
    t.track = Cartesian3.unpackArray(r.p).map((p) => { const c = Cartographic.fromCartesian(p); return Cartesian3.fromRadians(c.longitude, c.latitude, 9000); });
    for (const e of t.entities) this.viewer.entities.remove(e);
    const path = (past: boolean) => this.viewer.entities.add({ position: property, path: new PathGraphics({ leadTime: past ? 0 : period / 1000, trailTime: past ? period / 1000 : 0, resolution: period / 120000, width: 2 }) });
    t.entities = [path(true), path(false)];
    this.version = -1;
  }

  update(now: number, rate: number) {
    const s = this.store;
    this.lastNow = now;
    if (!this.visible) return;
    if (this.generation !== s.generation) this.rebuild();
    if (this.version !== s.version) this.style();
    const ahead = Math.min(120000, Math.max(2000, Math.abs(rate) * 1000)) * (rate < 0 ? -1 : 1);
    const inside = this.span && (now - this.span.from) / (this.span.to - this.span.from);
    if (!this.asking && s.sats.length && (inside === null || inside < 0 || inside > 0.5 || this.span!.generation !== s.generation)) {
      this.asking = true;
      const generation = s.generation, lead = Math.abs(rate) > 60 ? rate * 120 : 0;
      void s.ask("span", { from: now + lead, to: now + lead + ahead * 2 }).then((r) => { if (generation === s.generation) this.next = { ...r, generation }; }).finally(() => { this.asking = false; });
    }
    if (this.next && this.next.generation === s.generation) {
      const f = (now - this.next.from) / (this.next.to - this.next.from);
      if (!this.span || f >= 0) { this.span = this.next; this.next = null; }
    }
    const sp = this.span;
    if (sp && sp.generation === s.generation) {
      const out: number[] = [];
      for (let i = 0; i < this.points.length; i++) {
        const p = this.points[i];
        if (!Number.isFinite(sp.a[i * 6]) || !Number.isFinite(sp.b[i * 6])) { p.show = false; continue; }
        hermite(sp, i, now, out);
        const c = this.positions[i];
        c.x = out[0]; c.y = out[1]; c.z = out[2];
        p.position = c;
        p.show = s.icons || s.selected.includes(s.sats[i].id);
      }
    }
    for (const [id, tag] of this.tags) { const p = this.position(id); if (p && p.x) { tag.position = p; tag.show = true; } }
    if (s.trails || s.ground) for (const id of s.selected) void this.trail(id, now);
    this.tracks(now);
    this.drawLinks();
  }
  private next: { from: number; to: number; a: Float64Array; b: Float64Array; generation: number } | null = null;

  private tracks(now: number) {
    const real = performance.now();
    if (real - this.lastTrack < 400) return;
    this.lastTrack = real;
    this.lines.removeAll();
    const s = this.store;
    for (const { id, colour } of this.circles) {
      const p = this.position(id);
      if (p && p.x) this.lines.add({ positions: cap(Cartographic.fromCartesian(p), footprintAngle(Cartesian3.magnitude(p), s.minEl)), width: 1.6, arcType: ArcType.NONE, material: Material.fromType("Color", { color: colour.withAlpha(0.95) }) } as never);
    }
    s.selected.forEach((id, k) => {
      const t = this.trails.get(id), p = this.position(id), x = s.get(id);
      if (!p || !x || !p.x) return;
      const c = Color.fromCssColorString(SAT_COLOURS[k]);
      const line = (positions: Cartesian3[], alpha: number, width: number, dash = false) => this.lines.add({ positions, width, arcType: ArcType.NONE, material: Material.fromType(dash ? "PolylineDash" : "Color", { color: c.withAlpha(alpha) }) } as never);
      const g = Cartographic.fromCartesian(p);
      if (s.ground && this.names && t?.track.length) {
        const i = t.times.findIndex((v) => v > now), a = t.track.filter((_, j) => t.times[j] > now - t.period && j < i), b = t.track.filter((_, j) => t.times[j] < now + t.period && j >= i);
        const sub = Cartesian3.fromRadians(g.longitude, g.latitude, 9000);
        if (a.length) line([...a, sub], 0.45, 1.4);
        if (b.length) line([sub, ...b], 0.45, 1.4, true);
        line([p.clone(), sub], 0.6, 1);
      }
      if (s.footprints) {
        const r = Cartesian3.magnitude(p), ang = footprintAngle(r, s.minEl);
        line(cap(g, ang), 0.95, 2);
      }
    });
  }

  private drawLinks() {
    const { pairs, ground } = this.edges;
    const key = `${pairs.length}:${ground?.id ?? ""}`;
    if (key !== this.linksKey) {
      this.linksKey = key;
      this.links.removeAll();
      const add = (w: number, a: number) => this.links.add({ positions: [Cartesian3.ZERO, Cartesian3.ZERO], width: w, arcType: ArcType.NONE, material: Material.fromType("Color", { color: LINK.withAlpha(a) }) } as never);
      for (let i = 0; i < pairs.length; i++) add(pairs.length === 1 ? 3 : 1.5, 0.85);
      if (ground) add(3, 0.95);
    }
    pairs.forEach(([a, b], i) => { const p = this.position(a), q = this.position(b), l = this.links.get(i); l.show = !!p && !!q; if (p && q) l.positions = [p.clone(), q.clone()]; });
    if (ground) { const p = this.position(ground.id), l = this.links.get(pairs.length); l.show = !!p; if (p) l.positions = [ground.site, p.clone()]; }
  }
}

/** Circle of a given central angle around a point on the ground. */
function cap(g: Cartographic, angle: number) {
  return Array.from({ length: 91 }, (_, i) => {
    const az = (i / 90) * 2 * Math.PI;
    const la = Math.asin(Math.sin(g.latitude) * Math.cos(angle) + Math.cos(g.latitude) * Math.sin(angle) * Math.cos(az));
    const lo = g.longitude + Math.atan2(Math.sin(az) * Math.sin(angle) * Math.cos(g.latitude), Math.cos(angle) - Math.sin(g.latitude) * Math.sin(la));
    return Cartesian3.fromRadians(lo, la, 11000);
  });
}
function hermite(s: { from: number; to: number; a: Float64Array; b: Float64Array }, i: number, t: number, out: number[]) {
  const h = (s.to - s.from) / 1000, f = (t - s.from) / (s.to - s.from), o = i * 6;
  const f2 = f * f, f3 = f2 * f, h00 = 2 * f3 - 3 * f2 + 1, h10 = f3 - 2 * f2 + f, h01 = -2 * f3 + 3 * f2, h11 = f3 - f2;
  const d00 = (6 * f2 - 6 * f) / h, d10 = 3 * f2 - 4 * f + 1, d01 = -d00, d11 = 3 * f2 - 2 * f;
  for (let k = 0; k < 3; k++) {
    const p = s.a[o + k], v = s.a[o + k + 3], q = s.b[o + k], w = s.b[o + k + 3];
    out[k] = h00 * p + h10 * h * v + h01 * q + h11 * h * w;
    out[k + 3] = d00 * p + d10 * v + d01 * q + d11 * w;
  }
}
