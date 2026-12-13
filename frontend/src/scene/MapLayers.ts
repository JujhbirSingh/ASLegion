// Forecast fields, wind arrows, visibility counts and flight-path weather drawn over the globe.
import {
  ArcType, Cartesian2, Cartesian3, Color, HorizontalOrigin, type ImageryLayer, LabelCollection, LabelStyle, Material, Math as CMath, PolylineCollection, SingleTileImageryProvider,
  TextureMagnificationFilter, TextureMinificationFilter, VerticalOrigin, type Viewer,
} from "cesium";

export interface FieldMeta {
  rows: number; columns: number; parts: number; scale: number; offset: number; unit: string; label?: string; level_hpa: number | null; mean_height_m?: number;
  model: string; cycle_utc: string; lead_h: number; valid_time_utc: string; fetched_at_utc: string; archive: string; resolution_deg: number; missing: string[];
}
export interface Field { meta: FieldMeta; data: Int16Array }
export type FillId = "cloud" | "rain" | "reflectivity" | "cape" | "gust" | "temp2m" | "visibility" | "temperature" | "wind";

interface Ramp { label: string; unit: string; stops: [number, string][]; convert?: (v: number) => number; note: string }
/** One hue from light to dark for amounts. Temperature has two hues with a neutral middle. The last two digits of a colour are its opacity. */
export const RAMPS: Record<FillId, Ramp> = {
  cloud: { label: "Cloud cover", unit: "%", stops: [[10, "#ffffff00"], [50, "#ffffff70"], [100, "#ffffffe0"]], note: "Share of the sky covered, all heights together." },
  rain: { label: "Precipitation", unit: "mm/h", convert: (v) => v * 3600, stops: [[0.1, "#7fc4ff00"], [0.5, "#7fc4ffb0"], [4, "#2f7fe0d8"], [15, "#0b3fa8f0"]], note: "Rate at the surface for this forecast hour." },
  reflectivity: { label: "Storms, simulated radar", unit: "dBZ", stops: [[15, "#ffb8e000"], [25, "#ff9ad4a8"], [40, "#e0329ae0"], [55, "#8a0058f5"]], note: "Strongest radar echo in the column that the model expects. It is not a radar measurement." },
  cape: { label: "Storm energy (CAPE)", unit: "J/kg", stops: [[250, "#ffc58000"], [1000, "#ffab4ab0"], [2500, "#e87000e0"], [4500, "#9c3f00f2"]], note: "Energy available for thunderstorms. A high value alone does not make a storm." },
  gust: { label: "Surface gusts", unit: "m/s", stops: [[5, "#cdb8ff00"], [12, "#a98cffb0"], [25, "#6a3fe0e0"], [40, "#36108cf5"]], note: "Strongest short gust near the ground." },
  wind: { label: "Wind speed", unit: "m/s", stops: [[5, "#cdb8ff00"], [20, "#a98cffa8"], [45, "#6a3fe0dc"], [80, "#36108cf5"]], note: "Wind speed at the chosen height." },
  temp2m: { label: "Temperature, 2 m", unit: "°C", convert: (v) => v - 273.15, stops: [[-40, "#1f4fb8d8"], [-10, "#7aa6eacc"], [10, "#e6e6e2b0"], [25, "#f0a27ccc"], [45, "#b8301cd8"]], note: "Air temperature two metres above the ground." },
  temperature: { label: "Temperature at height", unit: "°C", convert: (v) => v - 273.15, stops: [[-80, "#1f4fb8d8"], [-45, "#7aa6eacc"], [-20, "#e6e6e2b0"], [5, "#f0a27ccc"], [30, "#b8301cd8"]], note: "Air temperature at the chosen height." },
  visibility: { label: "Visibility", unit: "km", convert: (v) => v / 1000, stops: [[0, "#4a3a20f0"], [2, "#8a7040d0"], [8, "#c8b48090"], [16, "#e8dcc000"]], note: "Low visibility is shaded dark. Clear air is left empty." },
};
const rgba = (h: string) => [1, 3, 5, 7].map((i) => parseInt(h.slice(i, i + 2) || "ff", 16));
export function rampColour(id: FillId, v: number): number[] {
  const s = RAMPS[id].stops;
  if (v <= s[0][0]) return rgba(s[0][1]);
  for (let i = 1; i < s.length; i++) if (v <= s[i][0]) {
    const f = (v - s[i - 1][0]) / (s[i][0] - s[i - 1][0]), a = rgba(s[i - 1][1]), b = rgba(s[i][1]);
    return a.map((x, k) => x + (b[k] - x) * f);
  }
  return rgba(s[s.length - 1][1]);
}

const cache = new Map<string, Promise<Field>>();
/** One global grid. The newest twelve stay in memory. */
export function loadField(time: string, field: string, level: number | null): Promise<Field> {
  const url = `/api/weather/layer?time=${encodeURIComponent(time)}&field=${field}${level === null ? "" : `&level=${level}`}`;
  const have = cache.get(url);
  if (have) return have;
  const p = fetch(url).then(async (r) => {
    if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? "The forecast could not be loaded.");
    return { meta: JSON.parse(r.headers.get("X-Field")!) as FieldMeta, data: new Int16Array(await r.arrayBuffer()) };
  });
  cache.set(url, p);
  p.catch(() => cache.delete(url));
  if (cache.size > 12) cache.delete(cache.keys().next().value!);
  return p;
}
/** Value between grid points. Part 1 of a wind field is its northward component. */
export function sample(f: Field, lat: number, lon: number, part = 0) {
  const { rows, columns: n, scale, offset } = f.meta, o = part * rows * n;
  const y = Math.min(rows - 1.001, Math.max(0, 90 - lat)), x = ((lon % 360) + 360) % 360;
  const j = Math.floor(y), i = Math.floor(x) % n, k = (i + 1) % n, fy = y - j, fx = x - Math.floor(x);
  const d = f.data;
  return ((d[o + j * n + i] * (1 - fx) + d[o + j * n + k] * fx) * (1 - fy) + (d[o + (j + 1) * n + i] * (1 - fx) + d[o + (j + 1) * n + k] * fx) * fy) / scale + offset;
}

/** Replaces one picture over the globe without a gap. */
class Picture {
  private layer: ImageryLayer | null = null;
  private turn = 0;
  private alpha = 1;
  constructor(private viewer: Viewer) {}
  fade(alpha: number) { this.alpha = alpha; if (this.layer) this.layer.alpha = alpha; }
  async show(canvas: HTMLCanvasElement | null, sharp = false) {
    const turn = ++this.turn, old = this.layer, images = this.viewer.imageryLayers;
    if (!canvas) { if (old) images.remove(old); this.layer = null; return; }
    const provider = await SingleTileImageryProvider.fromUrl(canvas.toDataURL());
    if (turn !== this.turn || this.viewer.isDestroyed()) return;
    this.layer = images.addImageryProvider(provider);
    this.layer.alpha = this.alpha;
    if (sharp) { this.layer.magnificationFilter = TextureMagnificationFilter.NEAREST; this.layer.minificationFilter = TextureMinificationFilter.NEAREST; }
    if (old) setTimeout(() => { if (!this.viewer.isDestroyed()) images.remove(old); }, 250);
  }
}

const ARROWS = 1100, LIFE = 9;
const SPEEDS: [number, string][] = [[10, "#ffffff"], [25, "#ffe066"], [45, "#ff9f1c"], [Infinity, "#ff4d6d"]];
const SPEED_COLOURS = SPEEDS.map(([m, c]) => [m, Color.fromCssColorString(c)] as const);
const speedColour = (v: number) => SPEED_COLOURS.find(([m]) => v < m)![1];
export const WIND_KEY = ["under 10", "10 to 25", "25 to 45", "over 45"].map((t, i) => ({ text: `${t} m/s`, colour: SPEEDS[i][1] }));

/** Less cover than this, in percent, is not drawn as clouds. */
export const CLOUDS_FROM = 40;

/** Cloud cover of the forecast, as clouds. They fade out near the ground so they never hide a launch site. */
export class CloudLayer {
  private picture: Picture;
  private turn = 0;
  private drawn: string | null = null;
  constructor(private viewer: Viewer) { this.picture = new Picture(viewer); }
  async set(time: string | null) {
    if (time === this.drawn) return;
    const turn = ++this.turn;
    if (!time) { this.drawn = null; void this.picture.show(null); return; }
    const f = await loadField(time, "cloud", null);
    if (turn !== this.turn) return;
    this.drawn = time;
    void this.picture.show(clouds(f));
  }
  update() {
    const h = this.viewer.camera.positionCartographic.height;
    this.picture.fade(CMath.clamp((h - 1.2e6) / 5e6, 0, 1));
  }
}

export class WeatherLayer {
  private fill: Picture;
  private arrows: PolylineCollection;
  private wind: Field | null = null;
  private dots: { lon: number; lat: number; age: number; first: boolean }[] = [];
  private turn = 0;
  private paths: PolylineCollection;
  private tags: LabelCollection;
  /** Heights are drawn this many times larger, so that layers of air can be told apart from far away. */
  stretch = 1;

  constructor(private viewer: Viewer) {
    this.fill = new Picture(viewer);
    this.arrows = viewer.scene.primitives.add(new PolylineCollection());
    this.paths = viewer.scene.primitives.add(new PolylineCollection());
    this.tags = viewer.scene.primitives.add(new LabelCollection({ scene: viewer.scene }));
  }

  /** Draws one forecast hour. Returns what is drawn, or null when a newer request has replaced this one. */
  async set(q: { time: string; fill: FillId | null; level: number; wind: "10m" | number | null } | null): Promise<{ fill: FieldMeta | null; wind: FieldMeta | null; error: string | null } | null> {
    const turn = ++this.turn;
    const none = { fill: null, wind: null, error: null };
    if (!q) { void this.fill.show(null); this.setWind(null); return none; }
    try {
      const [fill, wind] = await Promise.all([
        q.fill ? loadField(q.time, q.fill, q.fill === "temperature" || q.fill === "wind" ? q.level : null) : null,
        q.wind === null ? null : loadField(q.time, q.wind === "10m" ? "wind10" : "wind", q.wind === "10m" ? null : q.wind),
      ]);
      if (turn !== this.turn) return null;
      void this.fill.show(fill ? paint(fill, q.fill!) : null);
      this.setWind(wind);
      return { fill: fill?.meta ?? null, wind: wind?.meta ?? null, error: null };
    } catch (e) {
      if (turn !== this.turn) return null;
      void this.fill.show(null);
      this.setWind(null);
      return { ...none, error: (e as Error).message };
    }
  }

  private setWind(f: Field | null) {
    this.wind = f;
    if (!f) { this.arrows.removeAll(); this.dots = []; return; }
    if (this.arrows.length) return;
    for (let i = 0; i < ARROWS; i++) {
      this.arrows.add({ positions: [Cartesian3.ZERO, Cartesian3.ZERO], width: 7, show: false, arcType: ArcType.NONE, material: Material.fromType("PolylineArrow", { color: Color.WHITE.clone() }) } as never);
      this.dots.push({ lon: 0, lat: 0, age: LIFE, first: true });
    }
  }

  update(dt: number) {
    const f = this.wind;
    if (!f) return;
    const v = this.viewer.camera.computeViewRectangle();
    const w = v ? CMath.toDegrees(v.west) : -180, e = v ? CMath.toDegrees(v.east) : 180, s = v ? CMath.toDegrees(v.south) : -90, n = v ? CMath.toDegrees(v.north) : 90;
    const across = e >= w ? e - w : e - w + 360, tall = Math.max(0.01, n - s);
    // Arrow length and motion follow the size of the view. They show direction and relative speed, not distance covered.
    const view = Math.min(130, Math.max(across, tall)), size = view / 380, move = view / 4000;
    const height = Math.max(f.meta.mean_height_m ?? 0, 60) * this.stretch;
    for (let i = 0; i < this.dots.length; i++) {
      const d = this.dots[i], line = this.arrows.get(i);
      d.age += dt;
      if (d.age >= LIFE || d.lat < s - 2 || d.lat > n + 2 || (((d.lon - w) % 360) + 360) % 360 > across + 4) {
        const a = Math.sin(s * CMath.RADIANS_PER_DEGREE), b = Math.sin(n * CMath.RADIANS_PER_DEGREE);
        d.lon = w + Math.random() * across;
        d.lat = Math.asin(a + Math.random() * (b - a)) / CMath.RADIANS_PER_DEGREE;
        d.age = d.first ? Math.random() * LIFE : 0;
        d.first = false;
      }
      if (Math.abs(d.lat) > 86) { line.show = false; continue; }
      const u = sample(f, d.lat, d.lon), q = sample(f, d.lat, d.lon, 1), sp = Math.hypot(u, q), c = Math.max(0.15, Math.cos(d.lat * CMath.RADIANS_PER_DEGREE));
      d.lon += (u * move * dt) / c;
      d.lat += q * move * dt;
      const k = (size * (3 + sp * 0.55)) / (sp || 1);
      line.show = sp > 0.3;
      // Several points, so a long arrow follows the curve of the Earth.
      line.positions = [0, 0.25, 0.5, 0.75, 1].map((x) => Cartesian3.fromDegrees(d.lon + (u * k * x) / c, CMath.clamp(d.lat + q * k * x, -89, 89), height));
      const colour = (line.material.uniforms as { color: Color }).color;
      Color.clone(speedColour(sp), colour);
      colour.alpha = Math.max(0, Math.min(1, d.age * 1.5, (LIFE - d.age) * 1.5) * 0.9);
    }
  }

  /** A flight through one forecast hour, coloured by the wind it meets. */
  setPaths(p: { label: string; points: number[][]; wind: number[][] }[] | null) {
    this.paths.removeAll();
    this.tags.removeAll();
    for (const t of p ?? []) {
      for (let i = 1; i < t.points.length; i++) this.paths.add({
        positions: [t.points[i - 1], t.points[i]].map(([la, lo, h]) => Cartesian3.fromDegrees(lo, la, h)), width: 4, arcType: ArcType.NONE, material: Material.fromType("Color", { color: speedColour(t.wind[i][1]) }),
      } as never);
      const [la, lo, h] = t.points[t.points.length - 1];
      this.tags.add({
        position: Cartesian3.fromDegrees(lo, la, h + 50), text: t.label, font: "17px 'Instrument Serif', serif", fillColor: Color.WHITE, outlineColor: Color.fromCssColorString("#0a1a28"),
        outlineWidth: 4, style: LabelStyle.FILL_AND_OUTLINE, pixelOffset: new Cartesian2(8, -6), horizontalOrigin: HorizontalOrigin.LEFT, verticalOrigin: VerticalOrigin.BOTTOM,
      });
    }
  }
}

function paint(f: Field, id: FillId) {
  const W = 1080, H = 540, c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d")!, img = g.createImageData(W, H), conv = RAMPS[id].convert ?? ((v: number) => v);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const la = 90 - ((y + 0.5) / H) * 180, lo = -180 + ((x + 0.5) / W) * 360;
    img.data.set(rampColour(id, conv(id === "wind" ? Math.hypot(sample(f, la, lo), sample(f, la, lo, 1)) : sample(f, la, lo))), (y * W + x) * 4);
  }
  g.putImageData(img, 0, 0);
  return c;
}

/** Cloud cover drawn to look like clouds: thin cover is left out, and the one-degree grid is smoothed so its squares do not show. */
function clouds(f: Field) {
  const W = 2048, H = 1024, raw = document.createElement("canvas"), c = document.createElement("canvas");
  raw.width = 720; raw.height = 360; c.width = W; c.height = H;
  const g = raw.getContext("2d")!, img = g.createImageData(720, 360);
  for (let y = 0; y < 360; y++) for (let x = 0; x < 720; x++) {
    const v = Math.min(1, Math.max(0, (sample(f, 89.75 - y / 2, -179.75 + x / 2) - CLOUDS_FROM) / (100 - CLOUDS_FROM)));
    img.data.set([250, 247, 250, 205 * v * v * (1.6 - 0.6 * v)], (y * 720 + x) * 4);
  }
  g.putImageData(img, 0, 0);
  const out = c.getContext("2d")!;
  out.imageSmoothingQuality = "high";
  out.filter = "blur(2.5px)";
  // Drawn three times, so the blur also joins up across the date line.
  for (const x of [-W, 0, W]) out.drawImage(raw, x, 0, W, H);
  return c;
}

/** Steps of the visibility count, so one satellite and many stay distinct. */
export function countBands(max: number): number[] {
  if (max <= 5) return Array.from({ length: Math.max(1, max) }, (_, i) => i + 1);
  const s = max / 5, p = 10 ** Math.floor(Math.log10(s)), step = Math.max(1, [1, 2, 2.5, 5, 10].map((k) => k * p).filter(Number.isInteger).find((v) => v >= s)!);
  return [1, ...Array.from({ length: Math.floor(max / step) }, (_, i) => (i + 1) * step).filter((v) => v > 1)];
}
export const COUNT_COLOUR = "#c79bff";
export const countAlpha = (bands: number[], n: number) => { const k = bands.filter((b) => n >= b).length; return k ? 0.14 + (0.68 * k) / bands.length : 0; };

export class CoverageLayer {
  private picture: Picture;
  constructor(viewer: Viewer) { this.picture = new Picture(viewer); }
  set(r: { rows: number; cols: number; counts: Uint16Array; max: number } | null) {
    if (!r) { void this.picture.show(null); return; }
    const k = Math.max(1, Math.floor(1440 / r.cols)), gap = k > 4 ? 0.6 : 0, c = document.createElement("canvas");
    c.width = r.cols * k; c.height = r.rows * k;
    const g = c.getContext("2d")!, bands = countBands(r.max);
    for (let j = 0; j < r.rows; j++) for (let i = 0; i < r.cols; i++) {
      const a = countAlpha(bands, r.counts[j * r.cols + i]);
      if (!a) continue;
      g.fillStyle = `${COUNT_COLOUR}${Math.round(a * 255).toString(16).padStart(2, "0")}`;
      g.fillRect(i * k, j * k, k - gap, k - gap);
    }
    void this.picture.show(c, true);
  }
}

/** Areas in view of several groups. Where groups overlap, their colours share the area as stripes, so no mixed colour appears. */
export class GroupCoverLayer {
  private picture: Picture;
  constructor(viewer: Viewer) { this.picture = new Picture(viewer); }
  set(r: { rows: number; cols: number; mask: Uint8Array; colours: string[] } | null) {
    if (!r) { void this.picture.show(null); return; }
    const { rows, cols, mask } = r, k = Math.max(1, Math.floor(1440 / cols)), W = cols * k, c = document.createElement("canvas");
    c.width = W; c.height = rows * k;
    const g = c.getContext("2d")!, img = g.createImageData(W, rows * k), d = img.data, rgb = r.colours.map((x) => rgba(x));
    const sets = Array.from({ length: 256 }, (_, m) => rgb.map((_, i) => i).filter((i) => m & (1 << i)));
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const m = mask[j * cols + i], list = sets[m];
      if (!list.length) continue;
      // Groups that end at each side of this cell. Their edge is drawn solid.
      const up = m & ~(j ? mask[(j - 1) * cols + i] : m), down = m & ~(j < rows - 1 ? mask[(j + 1) * cols + i] : m), left = m & ~mask[j * cols + ((i + cols - 1) % cols)], right = m & ~mask[j * cols + ((i + 1) % cols)];
      for (let y = 0; y < k; y++) for (let x = 0; x < k; x++) {
        const px = i * k + x, py = j * k + y, edge = (y === 0 ? up : 0) | (y === k - 1 ? down : 0) | (x === 0 ? left : 0) | (x === k - 1 ? right : 0);
        const col = rgb[edge ? sets[edge][0] : list[Math.floor((px + py) / 6) % list.length]], o = (py * W + px) * 4;
        d[o] = col[0]; d[o + 1] = col[1]; d[o + 2] = col[2]; d[o + 3] = edge ? 235 : list.length > 1 ? 120 : 88;
      }
    }
    g.putImageData(img, 0, 0);
    void this.picture.show(c);
  }
}
