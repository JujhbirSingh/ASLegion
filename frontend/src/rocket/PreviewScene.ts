// Parametric 3D view of the rocket being built. Every shape comes from the entered sizes. One unit is one metre, and +y points to the nose.
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { partColour } from "../format";
import type { Fins, Part } from "../types";
import { place, type Placed, separationOrder, stageCount, stageTop } from "./assembly";
import { modelUrl } from "./files";

export interface PreviewOptions { explode: number; hidden: number[]; labels: boolean; inside: boolean; selected: string | null }
export interface PreviewLabel { key: string; text: string; number?: number; colour?: string; note?: string; kind: "part" | "split" | "tick"; at: THREE.Vector3 }

const SEG = 48;

/** Radius along the length, from the base to the nose: the same outline the solver uses. */
export function profile(p: Part, L: number, d: number): [number, number][] {
  const r = d / 2, ogive = (n: number, b: number): [number, number][] => { const rho = (r * r + n * n) / (2 * r); return Array.from({ length: 17 }, (_, i) => { const x = (n * i) / 16; return [b + x, Math.max(0, Math.sqrt(rho * rho - x * x) + r - rho)]; }); };
  if (p.shape === "cone") return [[0, r], [L, 0]];
  if (p.shape === "ogive") return ogive(L, 0);
  if (p.shape === "frustum") return [[0, r], [L, (p.top_diameter_m ?? d / 2) / 2]];
  if (p.nose === "flat") return [[0, r], [L, r]];
  const n = Math.min(p.nose_length_m ?? (p.nose === "hemisphere" ? r : 3 * r), L), b = L - n;
  if (p.nose === "cone") return [[0, r], [b, r], [L, 0]];
  if (p.nose === "ogive") return [[0, r], ...ogive(n, b)];
  return [[0, r], ...Array.from({ length: 17 }, (_, i): [number, number] => { const a = (i / 16) * (Math.PI / 2); return [b + n * Math.sin(a), r * Math.cos(a)]; })];
}

const lathe = (pts: [number, number][], closed = true) => {
  const v = pts.map(([x, r]) => new THREE.Vector2(Math.max(r, 1e-5), x));
  if (closed) { v.unshift(new THREE.Vector2(1e-5, pts[0][0])); v.push(new THREE.Vector2(1e-5, pts[pts.length - 1][0])); }
  return flat(new THREE.LatheGeometry(v, SEG));
};
/** Crisp edges where the outline turns. */
const flat = (g: THREE.BufferGeometry) => { const n = g.toNonIndexed(); n.computeVertexNormals(); g.dispose(); return smoothRound(n); };
/** Averages normals around the axis only, so round walls look round and ends stay sharp. */
function smoothRound(g: THREE.BufferGeometry) {
  const p = g.getAttribute("position"), n = g.getAttribute("normal");
  for (let i = 0; i < p.count; i++) {
    const r = Math.hypot(p.getX(i), p.getZ(i)), nr = Math.hypot(n.getX(i), n.getZ(i));
    if (r > 1e-4 && nr > 0.05) n.setXYZ(i, (p.getX(i) / r) * nr, n.getY(i), (p.getZ(i) / r) * nr);
  }
  return g;
}

function finMesh(f: Fins, r: number, m: THREE.Material) {
  const s = new THREE.Shape(), le = f.position_m + f.root_chord_m;
  s.moveTo(r * 0.98, f.position_m); s.lineTo(r * 0.98, le); s.lineTo(r + f.span_m, le - f.sweep_m); s.lineTo(r + f.span_m, le - f.sweep_m - f.tip_chord_m); s.closePath();
  const th = Math.max(0.002, f.root_chord_m * 0.03), g = new THREE.ExtrudeGeometry(s, { depth: th, bevelEnabled: false });
  g.translate(0, 0, -th / 2);
  const out = new THREE.Group();
  for (let i = 0; i < f.count; i++) { const x = new THREE.Mesh(g, m); x.rotation.y = (i / f.count) * 2 * Math.PI; out.add(x); }
  return out;
}

export class PreviewScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(32, 1, 0.01, 5000);
  private controls: OrbitControls;
  private root = new THREE.Group();
  private bodies: { group: THREE.Group; home: THREE.Vector3; out: THREE.Vector3; id: string; stage: number }[] = [];
  private frame = 0;
  private turn = 0;
  private size = { length: 1, diameter: 1 };
  private shown = "";
  labels: PreviewLabel[] = [];
  onFrame: (project: (v: THREE.Vector3) => { x: number; y: number; on: boolean }) => void = () => undefined;

  constructor(private box: HTMLElement, private onPick: (id: string | null) => void) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    box.append(this.renderer.domElement);
    this.scene.add(new THREE.HemisphereLight("#eaf4f8", "#3a4046", 1.5), this.root);
    const sun = new THREE.DirectionalLight("#ffffff", 2.4), back = new THREE.DirectionalLight("#c9d2d8", 0.9);
    sun.position.set(3, 4, 5); back.position.set(-4, 1, -3);
    this.camera.add(sun, back);
    this.scene.add(this.camera);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    const ray = new THREE.Raycaster();
    let down = { x: 0, y: 0 };
    this.renderer.domElement.addEventListener("pointerdown", (e) => { down = { x: e.clientX, y: e.clientY }; });
    this.renderer.domElement.addEventListener("click", (e) => {
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
      const r = this.renderer.domElement.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
      const hit = ray.intersectObjects(this.bodies.filter((b) => b.group.visible).map((b) => b.group), true).find((h) => h.object instanceof THREE.Mesh && !h.object.userData.ghost);
      let o: THREE.Object3D | null = hit?.object ?? null;
      while (o && !o.userData.part) o = o.parent;
      this.onPick((o?.userData.part as string) ?? null);
    });
    const watch = new ResizeObserver(() => this.resize());
    watch.observe(box);
    this.resize();
    const loop = () => {
      this.frame = requestAnimationFrame(loop);
      if (!box.clientWidth) return;
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      this.onFrame((v) => { const p = v.clone().project(this.camera); return { x: ((p.x + 1) / 2) * box.clientWidth, y: ((1 - p.y) / 2) * box.clientHeight, on: p.z < 1 }; });
    };
    loop();
    this.stop = () => { cancelAnimationFrame(this.frame); watch.disconnect(); };
  }
  private stop: () => void;
  destroy() { this.stop(); this.clear(); this.controls.dispose(); this.renderer.dispose(); this.renderer.domElement.remove(); }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.box;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
  private clear() {
    this.root.traverse((o) => { if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments || o instanceof THREE.Line) { o.geometry.dispose(); for (const m of [o.material].flat()) (m as THREE.Material).dispose(); } });
    this.root.clear();
    this.bodies = [];
  }

  /** Rebuilds the rocket. The camera stays where the user put it unless the overall size changes a lot. */
  set(parts: Part[], o: PreviewOptions) {
    const turn = ++this.turn;
    this.clear();
    const placed = place(parts), end = Math.max(0.01, ...placed.map((p) => p.x0 + p.length)), last = stageCount(parts), gap = end * 0.16 * o.explode;
    const order = separationOrder(parts);
    this.labels = [];
    let level = 0;
    for (const p of placed) {
      const c = p.part, colour = partColour(p.index), hidden = o.hidden.includes(c.stage);
      if (c.attach === "inline" && p.index > 0) level++;
      const copies = c.attach === "strapped" ? Math.max(1, c.count) : 1;
      for (let k = 0; k < copies; k++) {
        const g = this.body(p, colour, o, turn);
        const a = (k / copies) * 2 * Math.PI, side = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
        const lift = level * gap;
        g.position.copy(side).multiplyScalar(p.off ? p.off + p.diameter * 2.2 * o.explode : c.attach === "enclosing" ? (p.diameter + (placed[0]?.diameter ?? 1)) * 1.1 * o.explode : 0).setY(p.x0 + lift);
        if (p.off) g.rotation.y = -a;
        g.userData.part = c.id;
        g.visible = !hidden;
        this.root.add(g);
        this.bodies.push({ group: g, home: g.position.clone(), out: side, id: c.id, stage: c.stage });
        if (k === 0 && !hidden && o.labels) this.labels.push({
          key: c.id, kind: "part", number: p.index + 1, colour, text: c.name + (copies > 1 ? ` × ${copies}` : ""), note: p.unknown ? "size unknown" : c.parachute ? "with parachute" : undefined,
          at: g.position.clone().add(new THREE.Vector3(0, p.length / 2, 0)).addScaledVector(side, p.off ? p.diameter / 2 : 0),
        });
      }
      const n = order.indexOf(c.id);
      if (n >= 0 && !hidden) {
        const y = c.attach === "inline" ? p.x0 + p.length + level * gap + gap / 2 : p.x0 + p.length / 2 + level * gap, top = stageTop(parts, c.stage)?.id === c.id && c.stage < last;
        if (c.attach === "inline") {
          const ring = new THREE.Mesh(new THREE.TorusGeometry((p.diameter / 2) * 1.12, p.diameter * 0.022, 8, SEG), new THREE.MeshBasicMaterial({ color: "#e4c200" }));
          ring.rotation.x = Math.PI / 2;
          ring.position.y = y;
          this.root.add(ring);
        }
        this.labels.push({ key: `split-${c.id}`, kind: "split", text: `Separation ${n + 1}`, note: top ? `stage ${c.stage} leaves` : c.name, at: new THREE.Vector3(c.attach === "inline" ? 0 : p.off, y, 0) });
      }
    }
    const width = Math.max(0.01, ...placed.map((p) => 2 * p.off + p.diameter + 2 * (p.part.fins?.span_m ?? 0)));
    if (parts.length && placed.every((p) => !p.unknown)) this.ruler(end + level * gap, width, o.explode > 0);
    const size = { length: end + level * gap, diameter: width }, key = parts.map((p) => p.id).join();
    const refit = !this.shown || Math.abs(Math.log(size.length / this.size.length)) > 0.25 || Math.abs(Math.log(size.diameter / this.size.diameter)) > 0.7;
    this.size = size;
    this.shown = key;
    if (refit) this.fit();
  }

  private body(p: Placed, colour: string, o: PreviewOptions, turn: number) {
    const c = p.part, g = new THREE.Group(), L = p.length, d = p.diameter, on = o.selected === c.id;
    const through = (o.inside && c.type !== "tank" && c.attach !== "enclosing") || p.unknown;
    const mat = (css: string, x = {}) => new THREE.MeshStandardMaterial({ color: css, roughness: 0.55, metalness: 0.05, emissive: on ? "#7a6700" : "#000000", emissiveIntensity: on ? 0.35 : 0, transparent: through, opacity: through ? (p.unknown ? 0.35 : 0.28) : 1, depthWrite: !through, ...x });
    const pts = profile(c, L, d), band = Math.min(L * 0.09, d * 0.7);
    const split = (lo: number, hi: number): [number, number][] => {
      const at = (x: number) => { const i = Math.max(1, pts.findIndex((q) => q[0] >= x)); const [a, b] = [pts[i - 1], pts[i] ?? pts[pts.length - 1]]; return a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0] || 1); };
      return [[lo, at(lo)], ...pts.filter(([x]) => x > lo + 1e-9 && x < hi - 1e-9), [hi, at(hi)]];
    };
    const shell = new THREE.Group();
    const whole = c.type === "tank" || c.attach === "enclosing";
    if (whole) {
      // Tanks and parts inside others are drawn a little narrower with domed ends, in their own colour.
      const r = (d / 2) * (c.attach === "inline" ? 1 : 0.98), dome = Math.min(r * 0.45, L * 0.2);
      const t: [number, number][] = c.type === "tank" && c.attach === "enclosing" ? [...Array.from({ length: 9 }, (_, i): [number, number] => { const a = (i / 8) * (Math.PI / 2); return [dome - dome * Math.cos(a), r * Math.sin(a)]; }), ...Array.from({ length: 9 }, (_, i): [number, number] => { const a = (i / 8) * (Math.PI / 2); return [L - dome + dome * Math.sin(a), r * Math.cos(a)]; })] : pts;
      shell.add(new THREE.Mesh(lathe(t), mat(colour)));
    } else {
      shell.add(new THREE.Mesh(lathe(split(0, band)), mat(colour)), new THREE.Mesh(lathe(split(band, L)), mat("#eef2f3")));
    }
    if (c.fins) shell.add(finMesh(c.fins, d / 2, mat(colour)));
    g.add(shell);
    if (c.motor) {
      const re = c.motor.exit_area_m2 ? Math.sqrt(c.motor.exit_area_m2 / Math.PI) : d * 0.3, h = re * 1.7;
      const bell = new THREE.Mesh(lathe(Array.from({ length: 13 }, (_, i): [number, number] => [-h + (h * i) / 12, re * (1 - 0.68 * (i / 12) ** 1.6)]), false), new THREE.MeshStandardMaterial({ color: "#6c7a84", roughness: 0.35, metalness: 0.6, side: THREE.DoubleSide, emissive: on ? "#7a6700" : "#000", emissiveIntensity: on ? 0.3 : 0 }));
      g.add(bell);
    }
    if (p.unknown || on) {
      const e = new THREE.LineSegments(new THREE.EdgesGeometry(lathe(pts), 25), new THREE.LineBasicMaterial({ color: on ? "#e4c200" : "#b9bec1" }));
      e.userData.ghost = true;
      g.add(e);
    }
    if (c.appearance?.startsWith("file:")) void modelUrl(c.appearance).then((url) => (url ? new GLTFLoader().loadAsync(url) : null)).then((m) => {
      if (!m || turn !== this.turn) return;
      m.scene.traverse((x) => { if (x instanceof THREE.Mesh) { x.material = mat(colour, { side: THREE.DoubleSide, vertexColors: false }); if (!x.geometry.getAttribute("normal")) x.geometry.computeVertexNormals(); } });
      shell.visible = false;
      g.add(m.scene);
    }).catch(() => undefined);
    return g;
  }

  private ruler(length: number, width: number, exploded: boolean) {
    if (exploded) return; // an exploded view is not to scale along its length
    const x = -width / 2 - Math.max(width * 0.35, length * 0.04), step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50].find((s) => length / s <= 9) ?? 100, t = length * 0.012;
    const v: number[] = [x, 0, 0, x, length, 0];
    for (let y = 0; y <= length + 1e-9; y += step) { v.push(x - t, y, 0, x + t, y, 0); this.labels.push({ key: `t${y.toFixed(3)}`, kind: "tick", text: `${+y.toFixed(2)}${y === 0 ? " m" : ""}`, at: new THREE.Vector3(x - t * 1.6, y, 0) }); }
    v.push(x - t * 1.6, length, 0, x + t * 1.6, length, 0);
    const g = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(v, 3));
    this.root.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: "#b9bec1" })));
  }

  fit() {
    const { length, diameter } = this.size, mid = new THREE.Vector3(0, length / 2 - diameter * 0.3, 0);
    const tall = length * 1.24 + diameter * 1.4, wide = Math.max(diameter * 2.6, length * 0.35), f = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const dist = Math.max(tall / 2 / f, wide / 2 / f / Math.max(this.camera.aspect, 0.2)) * 1.02;
    this.controls.target.copy(mid);
    this.camera.near = dist / 500; this.camera.far = dist * 20;
    this.camera.position.copy(mid).add(new THREE.Vector3(0.42, 0.1, 1).normalize().multiplyScalar(dist));
    this.camera.updateProjectionMatrix();
    this.controls.minDistance = dist * 0.04; this.controls.maxDistance = dist * 6;
  }
  /** Frames one part, keeping the viewing direction. */
  focus(id: string) {
    const b = this.bodies.find((x) => x.id === id);
    if (!b) return;
    const box = new THREE.Box3().setFromObject(b.group), s = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
    const dir = this.camera.position.clone().sub(this.controls.target).normalize(), dist = (Math.max(s.y, s.x, s.z) * 1.5) / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) + s.z;
    this.controls.target.copy(c);
    this.camera.position.copy(c).addScaledVector(dir, dist);
  }
}
