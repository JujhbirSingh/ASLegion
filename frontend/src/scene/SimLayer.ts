// Draws one solver result: rocket parts with their computed attitude, paths, events, and landing areas.
import {
  ArcType, Billboard, BillboardCollection, Cartesian2, Cartesian3, Color, ColorGeometryInstanceAttribute, DistanceDisplayCondition,
  GeometryInstance, GroundPrimitive, HorizontalOrigin, Label, LabelCollection, LabelStyle, Material, Matrix3, Matrix4, Model,
  NearFarScalar, PerInstanceColorAppearance, PointPrimitive, PointPrimitiveCollection, PolygonGeometry, PolygonHierarchy, Polyline, PolylineCollection, Quaternion,
  Scene as CScene, VerticalOrigin,
} from "cesium";
import { partColour, partDash, tplus } from "../format";
import { carrier, locate, partIndex, poseAt, trackById } from "../sampling";
import { BREAKUP_SYMBOL, CHUTE_SYMBOL, dataUrl, impactSymbol, LIMIT_SYMBOL } from "../symbols";
import type { Ensemble, SimResult, Track, Unit, Vec3 } from "../types";
import { mix, smooth } from "./geo";
import { modelUrl } from "../rocket/files";
import { buildModel, preparedModel } from "./shape";

const REVEAL_MS = 2200;
const SETTLE_S = 6;       // display-only easing after a release, in flight seconds
const FONT = "17px 'Instrument Serif', serif";
const NAVY = Color.fromCssColorString("#121212");
const RED = Color.fromCssColorString("#dc315c");
/** Model axes (x, y, z with the nose along z) to body axes (x nose, y right, z down). */
const MODEL_TO_BODY = Matrix4.fromRotationTranslation(new Matrix3(0, 0, 1, 1, 0, 0, 0, 1, 0));

export type PickId =
  | { kind: "track"; id: string; part: "model" | "path" | "impact" | "area" }
  | { kind: "record"; id: string }
  | { kind: "vehicle" }
  | { kind: "sat"; id: number }
  | { kind: "cell"; group: string; i: number }
  | { kind: "place" }
  | { kind: "piece"; id: number }
  | { kind: "site"; id: string }
  | { kind: "event"; t: number; label: string };

/** What is drawn of the uncertainty study. `cell` is the selected landing cell. */
export interface LandingView { paths: boolean; grid: boolean; baseline: boolean; hidden: string[]; cell: { group: string; i: number } | null }
interface Line { track: Track; pts: Cartesian3[]; full: Polyline; flown: Polyline; ground: Polyline; ghost: Polyline | null; drawn: number; still: boolean }
interface Body { unit: Unit; model: Model | null; local: Matrix4 }

const px = (length: number) => 24 + length * 0.63;
export const trackColour = (r: SimResult, tr: Track) => { const i = partIndex(r, tr); return i === null ? "#ffffff" : partColour(i); };
export const trackLetter = (r: SimResult, tr: Track) => { const i = partIndex(r, tr); return i === null ? "V" : String(i + 1); };

export class SimLayer {
  private lines: PolylineCollection;
  private marks: BillboardCollection;
  private labels: LabelCollection;
  private dots: PointPrimitiveCollection;
  private hits: PointPrimitiveCollection;
  private outlines: PolylineCollection;
  /** Every simulated path. Hidden close to a rocket, where hundreds of lines would cover it. */
  private runs: PolylineCollection;
  private near = false;
  private paths: Line[] = [];
  private bodies = new Map<string, Body>();
  private impacts = new Map<string, Billboard>();
  private tags = new Map<string, Label>();
  private chips = new Map<string, PointPrimitive>();
  private areas: GroundPrimitive[] = [];
  private result: SimResult | null = null;
  private generation = 0;
  private visible = true;
  private showWind = true;
  /** How many times larger than life the followed body is drawn. */
  enlargement = 1;

  constructor(private scene: CScene) {
    this.outlines = scene.primitives.add(new PolylineCollection());
    this.runs = scene.primitives.add(new PolylineCollection());
    this.hits = scene.primitives.add(new PointPrimitiveCollection());
    this.lines = scene.primitives.add(new PolylineCollection());
    this.dots = scene.primitives.add(new PointPrimitiveCollection());
    this.marks = scene.primitives.add(new BillboardCollection({ scene }));
    this.labels = scene.primitives.add(new LabelCollection({ scene }));
  }

  setVisible(v: boolean) {
    this.visible = v;
    for (const c of [this.lines, this.marks, this.labels, this.dots, this.hits, this.outlines]) c.show = v;
    this.runs.show = v && !this.near;
    for (const a of [...this.areas, ...this.fading]) a.show = v;
    if (!v) for (const b of this.bodies.values()) if (b.model) b.model.show = false;
  }
  setWindShown(on: boolean) { this.showWind = on; for (const p of this.paths) if (p.ghost) p.ghost.show = on; }

  setResult(r: SimResult | null) {
    this.lines.removeAll();
    this.marks.removeAll();
    this.labels.removeAll();
    this.dots.removeAll();
    this.paths = [];
    this.impacts.clear();
    this.tags.clear();
    this.chips.clear();
    this.result = r;
    this.drawnIn = r && !matchMedia("(prefers-reduced-motion: reduce)").matches ? performance.now() : 0;
    this.setModels(r);
    if (!r) return;

    const tagRow = new Map<string, number>();
    for (const tr of r.tracks) {
      const c = Color.fromCssColorString(trackColour(r, tr));
      const thin = tr.kind === "fragment", dash = partDash(partIndex(r, tr) ?? 0);
      const pts = Cartesian3.unpackArray(tr.pos);
      const id: PickId = { kind: "track", id: tr.id, part: "path" };
      const line = (positions: Cartesian3[], width: number, alpha: number) => this.lines.add({
        positions, width, id, arcType: ArcType.NONE, material: dash && alpha > 0.4
          ? Material.fromType("PolylineDash", { color: c.withAlpha(alpha), gapColor: NAVY.withAlpha(alpha * 0.6), dashLength: dash }) : Material.fromType("Color", { color: c.withAlpha(alpha) }),
      } as never);
      const ground = thin ? [] : tr.lat.map((la, i) => Cartesian3.fromDegrees(tr.lon[i], la, 30));
      const wind = r.wind_effect.find((w) => w.track === tr.id);
      // The wind-free path is cut to the part flown alone, so joined flight is drawn once
      const ghost = wind && wind.path.length > 1 && !thin ? this.lines.add({
        positions: wind.path.map(([la, lo, h]) => Cartesian3.fromDegrees(lo, la, h)), width: 1.6, show: this.showWind,
        material: Material.fromType("PolylineDash", { color: Color.WHITE.withAlpha(0.6), dashLength: 10 }),
      }) : null;
      this.paths.push({ track: tr, pts, drawn: -1, still: false, ghost, ground: line(ground.length > 1 ? ground : [], 1, 0.3), full: line(pts.length > 1 ? pts : [], thin ? 1 : 1.4, thin ? 0.3 : 0.45), flown: line([], thin ? 1.8 : 3.2, 1) });
      if (tr.impact) {
        this.impacts.set(tr.id, this.marks.add({
          position: Cartesian3.fromDegrees(tr.impact.longitude_deg, tr.impact.latitude_deg), image: dataUrl(impactSymbol(trackLetter(r, tr), trackColour(r, tr))), verticalOrigin: VerticalOrigin.BOTTOM,
          id: { kind: "track", id: tr.id, part: "impact" } satisfies PickId, scaleByDistance: new NearFarScalar(1e5, thin ? 0.7 : 1, 1.6e7, thin ? 0.4 : 0.72),
        }));
      }
      this.chips.set(tr.id, this.dots.add({ position: Cartesian3.ZERO, pixelSize: thin ? 5 : 7, color: c, outlineColor: NAVY, outlineWidth: 1.5, show: false, id: { kind: "track", id: tr.id, part: "model" } satisfies PickId }));
      if (thin) continue;
      const row = tagRow.size;
      tagRow.set(tr.id, row);
      this.tags.set(tr.id, this.labels.add({
        position: Cartesian3.ZERO, text: tr.kind === "vehicle" ? r.vehicle_name : tr.label.replace(/ with .*/, " and parts below"), font: FONT, fillColor: c, outlineColor: NAVY, outlineWidth: 4, style: LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new Cartesian2(26, ((row % 7) - 3) * 16), horizontalOrigin: HorizontalOrigin.LEFT, verticalOrigin: VerticalOrigin.CENTER, show: false,
        id: { kind: "track", id: tr.id, part: "model" } satisfies PickId, distanceDisplayCondition: new DistanceDisplayCondition(0, 9e6),
      }));
    }
    for (const e of r.events) {
      if (e.kind !== "breakup" && e.kind !== "parachute" && e.kind !== "limit") continue;
      const tr = trackById(r, e.track) ?? r.tracks[0];
      const position = new Cartesian3(...poseAt(tr, e.t_s).pos);
      this.marks.add({ position, image: dataUrl(e.kind === "breakup" ? BREAKUP_SYMBOL : e.kind === "limit" ? LIMIT_SYMBOL : CHUTE_SYMBOL), scale: 0.85, id: { kind: "event", t: e.t_s, label: `${e.label}, ${tplus(e.t_s)}` } satisfies PickId });
      if (e.kind !== "parachute") this.labels.add({
        position, text: `${e.kind === "limit" ? "Possible breakup point. " : ""}${e.label}, ${tplus(e.t_s)}`, font: FONT, fillColor: Color.WHITE, outlineColor: NAVY, outlineWidth: 4,
        style: LabelStyle.FILL_AND_OUTLINE, pixelOffset: new Cartesian2(0, -24), horizontalOrigin: HorizontalOrigin.CENTER, distanceDisplayCondition: new DistanceDisplayCondition(0, 9e6),
      });
    }
  }

  private setModels(r: SimResult | null) {
    const gen = ++this.generation;
    const old = this.bodies;
    this.bodies = new Map();
    const drop = () => { for (const b of old.values()) if (b.model) this.scene.primitives.remove(b.model); };
    if (!r) { drop(); return; }
    const order = [...new Set(r.parts.map((p) => p.part))];
    void Promise.all(r.parts.map(async (u) => {
      const ready = preparedModel(u), own = ready ? null : await modelUrl(u.appearance);
      if (!ready && !own && !u.outline) { this.bodies.set(u.id, { unit: u, model: null, local: Matrix4.IDENTITY }); return; }
      const source = ready ? ready.url : own ?? buildModel(u, partColour(order.indexOf(u.part)));
      const m = await Model.fromGltfAsync({ url: source as never, scene: this.scene, show: false, silhouetteColor: Color.fromCssColorString("#e4c200") }).catch(() => null);
      if (gen !== this.generation) { m?.destroy(); return; }
      const spin = u.y || u.z ? Math.atan2(u.z, u.y) : 0;
      const local = Matrix4.multiply(Matrix4.fromRotationTranslation(Matrix3.fromRotationX(spin)), MODEL_TO_BODY, new Matrix4());
      Matrix4.multiplyByTranslation(local, new Cartesian3(0, 0, ready?.mid ?? 0), local);
      if (m) this.scene.primitives.add(m);
      this.bodies.set(u.id, { unit: u, model: m, local });
    })).then(drop, drop);
  }

  // ---------- landing grid and alternative paths

  private view: LandingView = { paths: true, grid: true, baseline: true, hidden: [], cell: null };
  private ensemble: Ensemble | null = null;
  private selected: string | null = null;
  private fading: GroundPrimitive[] = [];

  setLanding(r: SimResult | null, e: Ensemble | null, selected: string | null) {
    this.ensemble = r ? e : null;
    this.selected = selected;
    this.drawLanding();
  }
  setLandingView(v: LandingView) { this.view = v; this.drawLanding(); }

  private drawLanding() {
    // The old grid stays until the new one is ready, so it does not blink while runs arrive.
    this.fading.push(...this.areas);
    this.areas = [];
    this.outlines.removeAll();
    this.runs.removeAll();
    this.hits.removeAll();
    const r = this.result, e = this.ensemble, v = this.view;
    for (const p of this.paths) { const on = (v.baseline || !e) && !v.hidden.includes(p.track.group); p.full.show = p.flown.show = p.ground.show = on; }
    if (!r || !e) { this.sweep(true); return; }
    const own = (id: string) => r.tracks.find((t) => t.group === id || t.id === id);
    const cell = v.cell && e.groups.find((g) => g.id === v.cell!.group)?.grid?.cells[v.cell.i];
    if (v.paths) for (const p of e.paths) {
      if (v.hidden.includes(p.group) || p.points.length < 2) continue;
      const tr = own(p.group), near = !!cell && v.cell!.group === p.group && cell.runs.includes(p.run);
      const c = Color.fromCssColorString(tr ? trackColour(r, tr) : "#ffffff");
      this.runs.add({
        positions: p.points.map(([la, lo, h]) => Cartesian3.fromDegrees(lo, la, h)), width: near ? 3 : 1, id: tr && { kind: "track", id: tr.id, part: "path" }, arcType: ArcType.NONE,
        material: Material.fromType("Color", { color: near ? Color.WHITE : c.withAlpha(cell ? 0.12 : 0.28) }),
      } as never);
    }
    const cells: GeometryInstance[] = [];
    for (const g of e.groups) {
      if (v.hidden.includes(g.id)) continue;
      const tr = own(g.id), on = !this.selected || tr?.id === this.selected || r.tracks.some((t) => t.id === this.selected && t.group === g.id);
      const tint = Color.fromCssColorString(tr ? trackColour(r, tr) : "#ffffff");
      if (v.grid && g.grid) g.grid.cells.forEach((c, i) => {
        // Opacity follows the share of landings in the cell, against the fullest cell of the same object.
        const a = (0.16 + 0.62 * Math.sqrt(c.share / g.grid!.most)) * (on ? 1 : 0.45), id: PickId = { kind: "cell", group: g.id, i };
        cells.push(new GeometryInstance({ geometry: new PolygonGeometry({ polygonHierarchy: new PolygonHierarchy(c.ring.map(([la, lo]) => Cartesian3.fromDegrees(lo, la))) }), attributes: { color: ColorGeometryInstanceAttribute.fromColor(RED.withAlpha(a)) }, id }));
        const line = c.ring.map(([la, lo]) => Cartesian3.fromDegrees(lo, la, 30));
        this.outlines.add({ positions: [...line, line[0]], width: c === cell ? 4 : 1, id, material: Material.fromType("Color", { color: c === cell ? Color.WHITE : tint.withAlpha(on ? 0.7 : 0.3) }) });
      });
      for (const [la, lo] of g.points.slice(0, 1200)) this.hits.add({ position: Cartesian3.fromDegrees(lo, la, 40), pixelSize: 3, color: tint.withAlpha(on ? 0.95 : 0.35), outlineColor: NAVY, outlineWidth: 0.6, distanceDisplayCondition: new DistanceDisplayCondition(0, 4e5) });
    }
    if (!cells.length) { this.sweep(true); return; }
    const area = new GroundPrimitive({ asynchronous: true, geometryInstances: cells, appearance: new PerInstanceColorAppearance({ flat: true, translucent: true, closed: false }) });
    area.show = this.visible;
    this.areas.push(this.scene.primitives.add(area));
  }
  private sweep(all = false) {
    if (!this.fading.length || (!all && !this.areas.every((a) => a.ready))) return;
    for (const a of this.fading) this.scene.primitives.remove(a);
    this.fading = [];
  }

  // ---------- per frame

  private unitsAt(tr: Track, t: number) {
    const s = tr.spans.find((x) => t < x.to_s) ?? tr.spans[tr.spans.length - 1];
    return s?.units ?? [];
  }
  private span(ids: string[]) {
    let lo = Infinity, hi = -Infinity;
    for (const id of ids) { const u = this.bodies.get(id)?.unit; if (u) { lo = Math.min(lo, u.x0); hi = Math.max(hi, u.x0 + (u.length_m ?? 0)); } }
    return hi > lo ? hi - lo : 1;
  }

  /** The drawing scale eases from the joined size to the new size after each release, and parts start from where the enlarged stack showed them. */
  private drawn(tr: Track, t: number, mpp: number) {
    const r = this.result!;
    const scale = (ids: string[]) => { const L = this.span(ids); return Math.max(1, (px(L) * mpp) / L); };
    const i = tr.spans.findIndex((x) => t < x.to_s);
    const k = i < 0 ? tr.spans.length - 1 : i;
    const here = tr.spans[k];
    let before: string[] | null = null, from: Cartesian3 | null = null, start = 0;
    if (k > 0 && here.units.length !== tr.spans[k - 1].units.length) {
      before = tr.spans[k - 1].units; start = here.from_s;
      from = new Cartesian3(...poseAt(tr, start - 1e-6).pos);
    } else if (k === 0 && tr.parent) {
      const p = trackById(r, tr.parent);
      const s = p?.spans.filter((x) => x.to_s <= tr.start_s + 1e-3).pop();
      if (p && s) { before = s.units; start = tr.start_s; from = new Cartesian3(...poseAt(p, start - 1e-6).pos); }
    }
    const now = scale(here?.units ?? []);
    if (!before || !from || t > start + SETTLE_S) return { k: now, shift: Cartesian3.ZERO };
    const w = smooth((t - start) / SETTLE_S), was = scale(before);
    const first = new Cartesian3(...poseAt(tr, start).pos);
    const shift = Cartesian3.multiplyByScalar(Cartesian3.subtract(first, from, new Cartesian3()), (was - 1) * (1 - w), new Cartesian3());
    return { k: mix(was, now, w), shift };
  }

  /** Told on every frame whether the camera is close to a followed object. */
  setNear(near: boolean) {
    if (near === this.near) return;
    this.near = near;
    this.runs.show = this.visible && !near;
  }

  update(t: number, selected: string | null, metresPerPixel: (p: Cartesian3) => number) {
    const r = this.result;
    if (!r || !this.visible) return;
    this.sweep();
    this.reveal(r);
    const shown = new Set<string>();
    this.enlargement = 1;
    const followed = carrier(r, selected ?? "vehicle", t).id;
    let flying = 0;
    for (const tr of r.tracks) if (t >= tr.start_s && t < tr.end_s) flying++;
    for (const tr of r.tracks) {
      const on = (t >= tr.start_s || tr === r.tracks[0]) && t < tr.end_s;
      const tag = this.tags.get(tr.id), chip = this.chips.get(tr.id)!;
      chip.show = false;
      if (tag) tag.show = false;
      if (!on) continue;
      const p = poseAt(tr, t);
      const pos = new Cartesian3(...p.pos);
      const { k, shift } = this.drawn(tr, t, metresPerPixel(pos));
      const centre = Cartesian3.add(pos, shift, new Cartesian3());
      const base = Matrix4.fromTranslationQuaternionRotationScale(centre, new Quaternion(...p.quat), new Cartesian3(k, k, k));
      let any = false;
      for (const id of this.unitsAt(tr, t)) {
        const b = this.bodies.get(id);
        if (!b?.model) continue;
        any = true;
        shown.add(id);
        const u = b.unit;
        const m = Matrix4.multiplyByTranslation(base, new Cartesian3(u.x0 - p.cg[0], u.y - p.cg[1], u.z - p.cg[2]), new Matrix4());
        b.model.modelMatrix = Matrix4.multiply(m, b.local, m);
        b.model.show = true;
        b.model.silhouetteSize = selected === tr.id && tr !== r.tracks[0] ? 2 : 0;
        b.model.id = { kind: "track", id: tr.id, part: "model" } satisfies PickId;
      }
      if (!any) { chip.show = true; chip.position = centre; }
      if (tag && flying > 1) { tag.show = true; tag.position = centre; }
      if (tr.id === followed) this.enlargement = any ? k : 1;
    }
    for (const [id, b] of this.bodies) if (b.model && !shown.has(id)) b.model.show = false;
    for (const [id, mark] of this.impacts) {
      mark.color = Color.WHITE.withAlpha(t >= trackById(r, id)!.end_s - 1e-3 ? 1 : 0.5);
      if (trackById(r, id)!.kind !== "fragment") mark.scale = selected === id ? 1.3 : 1;
    }
    for (const line of this.paths) {
      line.flown.width = line.track.id === selected ? 5.5 : line.track.kind === "fragment" ? 1.8 : 3.2;
      if (t === line.drawn) continue;
      line.drawn = t;
      if (t <= line.track.start_s) { line.flown.positions = []; line.still = false; continue; }
      if (t >= line.track.end_s) { if (!line.still) line.flown.positions = line.pts; line.still = true; continue; }
      line.still = false;
      const [i, f] = locate(line.track.t, t);
      line.flown.positions = [...line.pts.slice(0, i + 1), Cartesian3.lerp(line.pts[i], line.pts[i + 1], f, new Cartesian3())];
    }
  }

  /** A new flight draws its paths from the pad to the landings, for looks only. */
  private drawnIn = 0;
  private reveal(r: SimResult) {
    if (!this.drawnIn) return;
    const f = (performance.now() - this.drawnIn) / REVEAL_MS, done = f >= 1, until = done ? Infinity : smooth(f) * Math.max(...r.tracks.map((x) => x.end_s));
    if (done) this.drawnIn = 0;
    for (const p of this.paths) {
      if (p.pts.length < 2) continue;
      const i = done ? p.pts.length : p.track.t.findIndex((v) => v > until), n = i < 0 ? p.pts.length : i;
      p.full.positions = n > 1 ? p.pts.slice(0, n) : [];
      const mark = this.impacts.get(p.track.id);
      if (mark) mark.show = n >= p.pts.length;
    }
  }

  /** True position of an object, or of whatever carries it, at t. */
  position(id: string, t: number) { return new Cartesian3(...(poseAt(carrier(this.result!, id, t), t).pos as Vec3)); }

  /** Where each object made by the last breakup is at t. */
  spread(t: number) {
    const r = this.result!;
    return r.tracks.filter((x) => x.start_s <= t && x.start_s >= r.tracks[0].end_s - 1e-3).map((x) => new Cartesian3(...poseAt(x, t).pos));
  }
}
