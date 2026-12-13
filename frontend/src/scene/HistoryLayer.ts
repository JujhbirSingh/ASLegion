// Draws sourced records and paths. Nothing here is computed by the flight solver.
import {
  Billboard, BillboardCollection, Cartesian2, Cartesian3, Color, ColorGeometryInstanceAttribute, GeometryInstance, HorizontalOrigin, Label,
  LabelCollection, LabelStyle, Material, Matrix3, Matrix4, Model, NearFarScalar, PerInstanceColorAppearance, PointPrimitive,
  PointPrimitiveCollection, PolygonGeometry, PolygonHierarchy, Polyline, PolylineCollection, Primitive, PrimitiveCollection, Scene as CScene,
  Ellipsoid,
} from "cesium";
import { dataUrl, RECORD_SYMBOLS } from "../symbols";
import type { CaseModel, HistoryCase, HistoryPath } from "../types";
import type { PickId } from "./SimLayer";
import { caseAt, caseTrail, segmentAt } from "./caseMotion";
import { between, ellipseRadius, pathAt, ring } from "./geo";

const SHUTTLE: CaseModel[] = [{ until_s: Infinity, url: "/models/shuttle.glb", length_m: 37.4, label: "Shuttle" }];
/** How much of an orbit is drawn behind and ahead of the vehicle, about one turn each way. */
const TURN_S = 5400;
const ZONE = { search_area: "#6db6f7", impact_estimate: "#ffb02e" } as const;
const PATH_COLOUR = { vehicle: "#ffffff", object: "#e9d8a6" };
const FONT = "17px 'Instrument Serif', serif";

export class HistoryLayer {
  private root: PrimitiveCollection;
  private models = new Map<string, Model | null>();
  private behind: Polyline | null = null;
  private ahead: Polyline | null = null;
  private case_: HistoryCase | null = null;
  private marks = new Map<string, Billboard>();
  private flown: { path: HistoryPath; dense: { t: number; p: Cartesian3 }[]; line: Polyline; head?: PointPrimitive; tag?: Label }[] = [];
  enlargement = 1;
  /** Set while a practice breakup is shown: the vehicle is gone from this time on. */
  brokenAt: number | null = null;

  constructor(private scene: CScene) {
    this.root = scene.primitives.add(new PrimitiveCollection());
  }

  private list() { return this.case_?.models ?? SHUTTLE; }
  /** The model for a time. It loads the first time it is needed. */
  stage(t: number) { const l = this.list(); return l.find((m) => t <= m.until_s) ?? l[l.length - 1]; }
  private load(url: string) {
    if (this.models.has(url)) return;
    this.models.set(url, null);
    Model.fromGltfAsync({ url, scene: this.scene, show: false, id: { kind: "vehicle" } satisfies PickId }).then((m) => { this.models.set(url, this.scene.primitives.add(m)); }).catch(() => undefined);
  }

  setCase(c: HistoryCase | null) {
    this.case_ = c;
    this.root.removeAll();
    this.marks.clear();
    this.flown = [];
    this.behind = this.ahead = null;
    this.brokenAt = null;
    for (const m of this.models.values()) if (m) m.show = false;
    if (!c) return;
    this.list().forEach((m) => this.load(m.url));
    const scene = this.scene;
    const fills = this.root.add(new PrimitiveCollection());
    const lines: PolylineCollection = this.root.add(new PolylineCollection());
    const marks: BillboardCollection = this.root.add(new BillboardCollection({ scene }));
    const heads: PointPrimitiveCollection = this.root.add(new PointPrimitiveCollection());
    const labels: LabelCollection = this.root.add(new LabelCollection({ scene }));

    for (const r of c.records) {
      if (r.lat_deg === null || r.lon_deg === null) continue;
      const id: PickId = { kind: "record", id: r.id };
      const outline = r.polygon ? Cartesian3.fromDegreesArray([...r.polygon, r.polygon[0]].flat())
        : r.circle_m ? ring(r.lat_deg, r.lon_deg, r.circle_m)
        : r.ellipse ? ring(r.lat_deg, r.lon_deg, ellipseRadius(r.ellipse.semi_major_m, r.ellipse.semi_minor_m, r.ellipse.azimuth_deg)) : null;
      if (outline) {
        const css = Color.fromCssColorString(ZONE[r.type === "search_area" ? "search_area" : "impact_estimate"]);
        lines.add({ positions: outline, width: r.type === "search_area" ? 2.4 : 1.2, id,
          material: Material.fromType("PolylineDash", { color: css.withAlpha(0.95), dashLength: r.type === "search_area" ? 14 : 7 }) });
        if (r.type === "search_area") {
          fills.add(new Primitive({
            asynchronous: false,
            geometryInstances: new GeometryInstance({
              id, geometry: new PolygonGeometry({ polygonHierarchy: new PolygonHierarchy(outline.slice(0, -1)), vertexFormat: PerInstanceColorAppearance.FLAT_VERTEX_FORMAT }),
              attributes: { color: ColorGeometryInstanceAttribute.fromColor(css.withAlpha(0.2)) },
            }),
            appearance: new PerInstanceColorAppearance({ flat: true, translucent: true }),
          }));
        }
      }
      const air = r.type === "path_point" || r.type === "event" ? r.alt_m ?? 0 : 0;
      this.marks.set(r.id, marks.add({
        position: Cartesian3.fromDegrees(r.lon_deg, r.lat_deg, air), image: dataUrl(RECORD_SYMBOLS[r.type]), id,
        scaleByDistance: new NearFarScalar(2e5, 0.9, 1.2e7, 0.6),
      }));
    }

    if (c.orbit) {
      const id: PickId = { kind: "vehicle" };
      this.ahead = lines.add({ positions: [], width: 2, id, material: Material.fromType("PolylineDash", { color: Color.WHITE.withAlpha(0.6), dashLength: 14 }) });
      this.behind = lines.add({ positions: [], width: 3.4, id, material: Material.fromType("Color", { color: Color.WHITE.clone() }) });
    }
    for (const path of c.orbit ? [] : c.paths) {
      const dense: { t: number; p: Cartesian3 }[] = [];
      path.points.slice(1).forEach((b, i) => {
        const a = path.points[i];
        for (let s = i ? 1 : 0; s <= 12; s++) {
          const g = between(a, b, s / 12);
          dense.push({ t: a.t_s + ((b.t_s - a.t_s) * s) / 12, p: Cartesian3.fromRadians(g.longitude, g.latitude, g.height) });
        }
      });
      const css = Color.fromCssColorString(PATH_COLOUR[path.role]);
      const id: PickId = { kind: "vehicle" };
      lines.add({ positions: dense.map((d) => d.p), width: 1.5, id, material: Material.fromType("Color", { color: css.withAlpha(0.5) }) });
      lines.add({ positions: dense.map((d) => { const g = Ellipsoid.WGS84.cartesianToCartographic(d.p); return Cartesian3.fromRadians(g.longitude, g.latitude, 30); }),
        width: 1, id, material: Material.fromType("Color", { color: css.withAlpha(0.35) }) });
      const line = lines.add({ positions: [], width: 3.4, id, material: Material.fromType("Color", { color: css }) });
      const object = path.role === "object";
      this.flown.push({
        path, dense, line,
        head: object ? heads.add({ pixelSize: 11, color: css, outlineColor: Color.fromCssColorString("#121212"), outlineWidth: 3, show: false }) : undefined,
        tag: object ? labels.add({ position: dense[0].p, text: path.label, font: FONT, fillColor: css, outlineColor: Color.fromCssColorString("#121212"), outlineWidth: 4,
          style: LabelStyle.FILL_AND_OUTLINE, pixelOffset: new Cartesian2(14, -12), horizontalOrigin: HorizontalOrigin.LEFT, show: false }) : undefined,
      });
    }
  }

  /** Where the camera should look: the vehicle, then the last tracked object. */
  focus(t: number) {
    const c = this.case_!;
    const v = c.paths[0].points;
    const o = c.paths[1]?.points;
    if (!o || t <= v[v.length - 1].t_s) return caseAt(c, t);
    const g = pathAt(o, t);
    return Cartesian3.fromRadians(g.longitude, g.latitude, g.height);
  }

  vehicleShown(t: number) {
    const c = this.case_!;
    if (this.brokenAt !== null && t > this.brokenAt) return false;
    return t <= (c.vehicle_hidden_after_s ?? c.paths[0].points[c.paths[0].points.length - 1].t_s + 0.001);
  }

  update(t: number, ended: boolean, selected: string | null, metresPerPixel: (p: Cartesian3) => number) {
    const c = this.case_;
    if (!c) return;
    for (const r of c.records) {
      const b = this.marks.get(r.id);
      if (!b) continue;
      const future = !ended && r.t_s !== null && r.t_s > t + 1e-6;
      b.color = Color.WHITE.withAlpha(selected === r.id ? 1 : future ? 0.5 : 1);
      b.scale = selected === r.id ? 1.55 : 1;
    }
    for (const f of this.flown) {
      const pts = f.path.points;
      const first = pts[0].t_s, last = pts[pts.length - 1].t_s;
      const at = ended ? last : t;
      const on = at > first;
      const g = pathAt(pts, at);
      const head = Cartesian3.fromRadians(g.longitude, g.latitude, g.height);
      f.line.positions = on ? [...f.dense.filter((d) => d.t < at).map((d) => d.p), head] : [];
      const moving = on && t < last && !ended;
      if (f.head) { f.head.position = head; f.head.show = moving; }
      if (f.tag) { f.tag.position = head; f.tag.show = moving; }
    }
    if (this.behind && this.ahead) {
      const at = this.brokenAt === null ? t : Math.min(t, this.brokenAt);
      this.behind.positions = caseTrail(c, at - TURN_S, at);
      this.ahead.positions = this.brokenAt === null ? caseTrail(c, at, at + TURN_S) : [];
    }
    const stage = this.stage(t), model = this.models.get(stage.url);
    for (const m of this.models.values()) if (m && m !== model) m.show = false;
    this.enlargement = 1;
    if (model) {
      const v = c.paths[0].points;
      model.show = !ended && this.vehicleShown(t);
      const step = Math.min(1, (v[v.length - 1].t_s - v[0].t_s) * 1e-3);
      const here = this.vehicle(t);
      const tt = Math.min(Math.max(t, v[0].t_s), v[v.length - 1].t_s - step);
      const nose = Cartesian3.subtract(this.vehicle(tt + step), this.vehicle(tt), new Cartesian3());
      // With no motion to point along, as on the pad, the nose points up.
      if (Cartesian3.magnitude(nose) < 0.01) Ellipsoid.WGS84.geodeticSurfaceNormal(here, nose);
      Cartesian3.normalize(nose, nose);
      if (stage.tail_first && !segmentAt(c, t)) Cartesian3.negate(nose, nose);
      const up = Ellipsoid.WGS84.geodeticSurfaceNormal(here, new Cartesian3());
      let side = Cartesian3.cross(nose, up, new Cartesian3());
      if (Cartesian3.magnitude(side) < 0.05) side = Cartesian3.cross(nose, Cartesian3.UNIT_Z, side);
      Cartesian3.normalize(side, side);
      const back = Cartesian3.normalize(Cartesian3.cross(side, nose, new Cartesian3()), new Cartesian3());
      const y = Cartesian3.cross(nose, back, new Cartesian3());
      const k = Math.max(1, (70 * metresPerPixel(here)) / stage.length_m);
      this.enlargement = model.show ? k : 1;
      const rot = new Matrix3(back.x * k, y.x * k, nose.x * k, back.y * k, y.y * k, nose.y * k, back.z * k, y.z * k, nose.z * k);
      model.modelMatrix = Matrix4.fromRotationTranslation(rot, here);
    }
  }

  private vehicle(t: number) { return caseAt(this.case_!, t); }
}
