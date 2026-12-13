// Loaded satellite records, what is selected, and the worker that propagates them.
import { useSyncExternalStore } from "react";
import { call } from "../api";
import { store as local } from "../world";
import { epochMs, record, shape, type Omm } from "./math";
import type { Jobs } from "./worker";

export interface GroupInfo { group: string; label: string; supplemental: boolean; records: Omm[]; fetched_at_utc: string; problem: string | null; source: string; url: string }
export interface Sat { id: number; name: string; omm: Omm; group: string; epoch: number }
export interface Loaded { state: "loading" | "ready" | "failed"; info: GroupInfo | null; error: string | null }
interface Saved { groups: string[]; selected: number[]; supplemental: boolean; hidden: boolean; cover?: Record<string, number>; minEl?: number }

/** Colours of groups whose coverage is shown. A group keeps its colour while it is on. */
export const COVER_COLOURS = ["#ffd60a", "#2f7dff", "#ff4d3d", "#8cff66", "#b266ff", "#ff9ad5", "#12c9c9", "#d98000"];
/** Elements older than this are marked as old. Low orbits drift by kilometres a day. */
export const OLD_DAYS = 3;
/** CelesTrak renews its data every two hours at most. A copy older than this is marked as stale. */
export const STALE_HOURS = 6;
const REFRESH_MS = 30 * 60000;

export class OrbitStore {
  sats: Sat[] = [];
  index = new Map<number, number>();
  groups = new Map<string, Loaded>();
  on: string[];
  selected: number[];
  focus: number | null = null;
  supplemental: boolean;
  trails = true; ground = true; icons = true; footprints = false;
  /** Groups shown in colour, with the number of their colour. */
  cover: Record<string, number>;
  /** Lowest angle above the horizon that counts as being in view. */
  minEl: number;
  /** Groups loaded only to be coloured. They leave the globe together with their colour. */
  private lent = new Set<string>();
  version = 0;
  /** Raised whenever the worker holds a different set of satellites. */
  generation = 0;
  status = new Map<string, { status: Record<string, [string, string, string]>; fetched_at_utc: string }>();
  extra = new Map<number, Sat>();
  private worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  private waiting = new Map<number, { ok: (v: never) => void; no: (e: Error) => void }>();
  private n = 0;
  private listeners = new Set<() => void>();

  constructor() {
    const s = local.get<Saved>("satellites", { groups: ["stations", "visual"], selected: [25544, 48274, 20580], supplemental: false, hidden: false });
    this.on = s.groups; this.selected = s.selected; this.supplemental = s.supplemental; this.minEl = s.minEl ?? 25;
    this.cover = Object.fromEntries(Object.entries(s.cover ?? {}).filter(([g, k]) => this.on.includes(g) && k < COVER_COLOURS.length));
    this.worker.onmessage = (e) => { const w = this.waiting.get(e.data.n); this.waiting.delete(e.data.n); if (e.data.error) w?.no(new Error(e.data.error)); else w?.ok(e.data.value as never); };
    for (const g of this.on) void this.load(g);
    setInterval(() => { for (const g of this.on) void this.load(g, true); }, REFRESH_MS);
  }
  subscribe = (f: () => void) => { this.listeners.add(f); return () => { this.listeners.delete(f); }; };
  emit() { this.version++; this.listeners.forEach((f) => f()); }
  private persist() { local.set("satellites", { groups: this.on, selected: this.selected, supplemental: this.supplemental, cover: this.cover, minEl: this.minEl }); }

  ask<K extends keyof Jobs>(job: K, arg: Parameters<Jobs[K]>[0]): Promise<ReturnType<Jobs[K]>> {
    const n = ++this.n;
    this.worker.postMessage({ n, job, arg });
    return new Promise((ok, no) => this.waiting.set(n, { ok: ok as never, no }));
  }

  async load(g: string, quiet = false) {
    if (!quiet) { this.groups.set(g, { state: "loading", info: this.groups.get(g)?.info ?? null, error: null }); this.emit(); }
    const sup = this.supplemental && g === "starlink";
    try {
      const info = await call<GroupInfo>(`/api/orbits/group/${g}${sup ? "?supplemental=true" : ""}`);
      if (quiet && this.groups.get(g)?.info?.fetched_at_utc === info.fetched_at_utc) { this.groups.set(g, { state: "ready", info, error: null }); this.emit(); return; }
      this.groups.set(g, { state: "ready", info, error: null });
    } catch (e) { if (!quiet || !this.groups.get(g)?.info) this.groups.set(g, { state: "failed", info: this.groups.get(g)?.info ?? null, error: (e as Error).message }); }
    this.rebuild();
  }
  private rebuild() {
    const all = new Map<number, Sat>();
    for (const g of this.on) for (const o of this.groups.get(g)?.info?.records ?? []) {
      const id = Number(o.NORAD_CAT_ID);
      if (!all.has(id)) all.set(id, toSat(o, g));
    }
    for (const s of this.extra.values()) if (!all.has(s.id)) all.set(s.id, s);
    this.sats = [...all.values()];
    this.index = new Map(this.sats.map((s, i) => [s.id, i]));
    this.generation++;
    void this.ask("set", { omms: this.sats.map((s) => s.omm) });
    this.emit();
  }
  get(id: number | null) { const i = id === null ? undefined : this.index.get(id); return i === undefined ? null : this.sats[i]; }
  toggle(g: string) {
    if (this.on.includes(g)) { this.on = this.on.filter((x) => x !== g); const { [g]: _, ...rest } = this.cover; this.cover = rest; this.rebuild(); }
    else { this.on = [...this.on, g]; if (this.groups.get(g)?.state === "ready") this.rebuild(); else void this.load(g); }
    this.persist();
  }
  covered() { return Object.keys(this.cover).sort((a, b) => this.cover[a] - this.cover[b]); }
  /** Colours a group, loading it first if needed, or removes its colour. A group that was on the globe before stays there. */
  toggleCover(g: string) {
    const used = Object.values(this.cover), free = COVER_COLOURS.findIndex((_, k) => !used.includes(k));
    if (g in this.cover) { const { [g]: _, ...rest } = this.cover; this.cover = rest; if (this.lent.delete(g) && this.on.includes(g)) this.toggle(g); }
    else if (free >= 0) { this.cover = { ...this.cover, [g]: free }; if (!this.on.includes(g)) { this.lent.add(g); this.toggle(g); } }
    this.persist(); this.emit();
  }
  clearCover() { for (const g of this.covered()) this.toggleCover(g); }
  setMinEl(v: number) { this.minEl = Math.min(89, Math.max(0, v)); this.persist(); this.emit(); }
  setSupplemental(v: boolean) { this.supplemental = v; this.persist(); if (this.on.includes("starlink")) void this.load("starlink"); }
  /** Adds a satellite found in the whole catalogue, outside the loaded groups. */
  add(o: Omm) { const s = toSat(o, "search"); if (!this.index.has(s.id)) { this.extra.set(s.id, s); this.rebuild(); } return s.id; }
  setFocus(id: number | null) { this.focus = id; if (id !== null && !this.selected.includes(id)) this.selected = [...this.selected, id].slice(-8); this.persist(); this.emit(); }
  drop(id: number) { this.selected = this.selected.filter((x) => x !== id); if (this.focus === id) this.focus = null; this.persist(); this.emit(); }
  set(p: Partial<Pick<OrbitStore, "trails" | "ground" | "icons" | "footprints">>) { Object.assign(this, p); this.emit(); }
  async loadStatus(g: string) {
    if (this.status.has(g)) return;
    this.status.set(g, await call(`/api/orbits/status/${g}`));
    this.emit();
  }
  ids(g: string) { const own = new Set((this.groups.get(g)?.info?.records ?? []).map((o) => Number(o.NORAD_CAT_ID))); return this.sats.filter((s) => s.group === g || own.has(s.id)).map((s) => s.id); }
}
function toSat(o: Omm, group: string): Sat {
  let epoch = Date.parse(`${o.EPOCH}Z`);
  if (!Number.isFinite(epoch)) epoch = epochMs(record(o));
  return { id: Number(o.NORAD_CAT_ID), name: String(o.OBJECT_NAME), omm: o, group, epoch };
}
export const orbitShape = (s: Sat) => shape(s.omm);
export function useOrbits(s: OrbitStore) { useSyncExternalStore(s.subscribe, () => s.version); return s; }

/** CelesTrak status codes, in words. */
export const OPS: Record<string, string> = { "+": "Operational", "-": "Not operational", P: "Partly operational", B: "Backup", S: "Spare", X: "Extended mission", D: "Decayed", "": "Unknown" };
