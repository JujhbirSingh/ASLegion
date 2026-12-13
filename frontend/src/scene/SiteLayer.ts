// Launch sites as labelled boxes. Where boxes would overlap, the busiest site keeps its box and the others show a dot.
import { Cartesian2, Cartesian3, Color, Ellipsoid, EllipsoidalOccluder, HorizontalOrigin, type Label, LabelCollection, LabelStyle, type PointPrimitive, PointPrimitiveCollection, SceneMode, SceneTransforms, VerticalOrigin, type Viewer } from "cesium";
import type { LaunchSite } from "../types";
import type { PickId } from "./SimLayer";

export const SITE_COLOURS: Record<LaunchSite["kind"], string> = { ground: "#f0dfac", sea: "#8fd0ff", air: "#d9b3ff", centre: "#c9d6dc" };
export const SITE_KINDS: Record<LaunchSite["kind"], string> = { ground: "Launch site", sea: "Launches at sea", air: "Base for air launches", centre: "Space centre, no launches to orbit" };
const INK = Color.fromCssColorString("#121212"), PLATE = Color.fromCssColorString("#26282ac7");

export class SiteLayer {
  private labels: LabelCollection;
  private dots: PointPrimitiveCollection;
  private rows: { site: LaunchSite; at: Cartesian3; label: Label; dot: PointPrimitive; wide: number }[] = [];
  private on = false;
  private chosen: string | null = null;
  private last = 0;

  constructor(private viewer: Viewer) {
    this.dots = viewer.scene.primitives.add(new PointPrimitiveCollection());
    this.labels = viewer.scene.primitives.add(new LabelCollection());
  }

  set(sites: LaunchSite[]) {
    this.labels.removeAll();
    this.dots.removeAll();
    this.rows = sites.map((site) => {
      const at = Cartesian3.fromDegrees(site.lon_deg, site.lat_deg, 60), id: PickId = { kind: "site", id: site.id }, css = Color.fromCssColorString(SITE_COLOURS[site.kind]);
      return {
        site, at, wide: site.name.length * 6.6 + 18,
        dot: this.dots.add({ position: at, pixelSize: 8, color: css, outlineColor: INK, outlineWidth: 2, show: false, id, disableDepthTestDistance: Infinity }),
        label: this.labels.add({
          position: at, text: site.name, font: "17px 'Instrument Serif', serif", fillColor: Color.WHITE, style: LabelStyle.FILL, showBackground: true, backgroundColor: PLATE, backgroundPadding: new Cartesian2(7, 4),
          horizontalOrigin: HorizontalOrigin.CENTER, verticalOrigin: VerticalOrigin.BOTTOM, pixelOffset: new Cartesian2(0, -8), show: false, id, disableDepthTestDistance: Infinity,
        }),
      };
    });
    this.last = 0;
  }
  show(on: boolean) { this.on = on; this.last = 0; }
  choose(id: string | null) { this.chosen = id; this.last = 0; }

  update(now: number) {
    if (now - this.last < 120) return;
    this.last = now;
    const { scene, camera, canvas } = this.viewer;
    if (!this.on || scene.mode === SceneMode.MORPHING) { for (const r of this.rows) r.label.show = r.dot.show = false; return; }
    const hidden = scene.mode === SceneMode.SCENE3D ? new EllipsoidalOccluder(Ellipsoid.WGS84, camera.positionWC) : null, taken: [number, number, number][] = [];
    const order = [...this.rows].sort((a, b) => Number(b.site.id === this.chosen) - Number(a.site.id === this.chosen) || b.site.launches - a.site.launches);
    for (const r of order) {
      const p = hidden && !hidden.isPointVisible(r.at) ? undefined : SceneTransforms.worldToWindowCoordinates(scene, r.at);
      const inside = !!p && p.x > -40 && p.y > -20 && p.x < canvas.clientWidth + 40 && p.y < canvas.clientHeight + 40;
      const free = inside && !taken.some(([x, y, w]) => Math.abs(x - p.x) < (w + r.wide) / 2 && Math.abs(y - p.y) < 25);
      r.dot.show = inside;
      r.label.show = free;
      if (free) taken.push([p.x, p.y, r.wide]);
      r.dot.pixelSize = r.site.id === this.chosen ? 12 : 8;
      r.label.backgroundColor = r.site.id === this.chosen ? Color.WHITE : PLATE;
      r.label.fillColor = r.site.id === this.chosen ? INK : Color.WHITE;
    }
  }
  find(id: string) { return this.rows.find((r) => r.site.id === id)?.site ?? null; }
}
