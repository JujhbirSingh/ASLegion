// How parts form stages. Parts are listed from the base to the nose, and only parts on the centre line carry others.
import { newPart, removePart, trigger } from "../scenario";
import type { Fins, Origin, Part, PartType, Scenario } from "../types";

export interface Placed { part: Part; index: number; x0: number; length: number; diameter: number; off: number; unknown: boolean }

/** Where every part sits, in metres from the base. Unknown sizes get a stand-in so the part can still be shown, and are marked. */
export function place(parts: Part[]): Placed[] {
  const known = parts.map((p) => p.diameter_m).filter((v): v is number => !!v);
  const usual = known.length ? known[known.length - 1] : 1;
  const out: Placed[] = [];
  let x = 0, host: Placed | null = null;
  parts.forEach((part, index) => {
    const diameter = part.diameter_m ?? (part.attach === "inline" ? host?.diameter ?? usual : (host?.diameter ?? usual) * 0.5);
    const guess = { nose: 2, capsule: 1, engine: 1.2, fairing: 3, recovery: 1 }[part.type as string] ?? 4;
    const length = part.length_m ?? diameter * guess;
    const unknown = part.length_m === null || part.diameter_m === null;
    if (part.attach === "inline" || !host) { host = { part, index, x0: x, length, diameter, off: 0, unknown }; out.push(host); x += length; }
    else out.push({ part, index, x0: host.x0 + part.base_offset_m, length, diameter, unknown, off: part.attach === "strapped" ? part.radial_offset_m ?? (host.diameter + diameter) / 2 : 0 });
  });
  return out;
}

export const stageCount = (parts: Part[]) => Math.max(1, ...parts.map((p) => p.stage));
const times = (p: Part) => (p.attach === "strapped" ? p.count : 1);

export interface Totals { dry: number; propellant: number; launch: number; length: number; diameter: number; noDry: string[]; noPropellant: string[]; noSize: string[] }
export function totals(parts: Part[]): Totals {
  const at = place(parts).filter((p) => !p.unknown);
  const dry = parts.reduce((s, p) => s + times(p) * (p.dry_mass_kg ?? 0), 0), propellant = parts.reduce((s, p) => s + times(p) * (p.motor?.propellant_mass_kg ?? 0), 0);
  return {
    dry, propellant, launch: dry + propellant, length: Math.max(0, ...at.map((p) => p.x0 + p.length)), diameter: Math.max(0, ...at.map((p) => (p.off ? 2 * p.off : 0) + p.diameter)),
    noDry: parts.filter((p) => p.dry_mass_kg === null).map((p) => p.name), noPropellant: parts.filter((p) => p.motor && p.motor.propellant_mass_kg === null && p.motor.method !== "observed").map((p) => p.name),
    noSize: parts.filter((p) => p.length_m === null || p.diameter_m === null).map((p) => p.name),
  };
}

const inline = (parts: Part[], stage: number) => parts.filter((p) => p.stage === stage && p.attach === "inline");
/** The part whose separation event drops a whole stage: the highest one on its centre line. */
export const stageTop = (parts: Part[], stage: number) => inline(parts, stage).at(-1) ?? null;

/**
 * Keeps staging consistent after parts were added, moved or removed. A stage leaves with its highest part, so the
 * separation event follows that part. A stage that has none yet gets a visible, editable starting value: one second
 * after burnout, with the next stage igniting two seconds later.
 */
export function arrange(sc: Scenario, fresh = false): Scenario {
  let parts = sc.vehicle.components.map((p) => ({ ...p }));
  if (!parts.length) return sc;
  const last = stageCount(parts);
  if (parts[0].attach !== "inline") parts[0] = { ...parts[0], attach: "inline", count: 1 };
  const origins: Record<string, Origin> = { ...sc.origins };
  for (let s = 1; s < last; s++) {
    const list = inline(parts, s), top = list.at(-1);
    if (!top) continue;
    const motor = [...list].reverse().find((p) => p.motor) ?? parts.find((p) => p.stage === s && p.motor);
    const had = list.find((p) => p.id !== top.id && p.separation.trigger.kind !== "never");
    if (had && top.separation.trigger.kind === "never") {
      const moved = had.separation;
      parts = parts.map((p) => (p.id === top.id ? { ...p, separation: moved } : p.id === had.id ? { ...p, separation: { ...p.separation, trigger: trigger() } } : p));
      parts = parts.map((p) => (p.motor?.ignition.kind === "after" && p.motor.ignition.event === "separation" && p.motor.ignition.component === had.id ? { ...p, motor: { ...p.motor, ignition: { ...p.motor.ignition, component: top.id } } } : p));
    } else if (fresh && top.separation.trigger.kind === "never" && motor) {
      parts = parts.map((p) => (p.id === top.id ? { ...p, separation: { ...p.separation, trigger: trigger({ kind: "after", event: "burnout", component: motor.id, delay_s: 1 }) } } : p));
      origins[`${top.id}.separation.trigger`] = "default";
    }
    const next = inline(parts, s + 1).find((p) => p.motor);
    if (fresh && next?.motor && (next.motor.ignition.kind === "time" && !next.motor.ignition.time_s)) {
      parts = parts.map((p) => (p.id === next.id ? { ...p, motor: { ...p.motor!, ignition: trigger({ kind: "after", event: "separation", component: top.id, delay_s: 2 }) } } : p));
      origins[`${next.id}.motor.ignition`] = "default";
    }
  }
  // Propellant of an engine block sits in the tanks of its stage, unless a position was entered.
  const at = new Map(place(parts).map((p) => [p.part.id, p]));
  parts = parts.map((p) => {
    const key = `${p.id}.motor.propellant_cg_m`;
    if (p.type !== "engine" || !p.motor || (p.motor.propellant_cg_m !== null && origins[key] !== "default")) return p;
    const tanks = parts.filter((t) => t.type === "tank" && t.stage === p.stage && t.length_m !== null).map((t) => at.get(t.id)!);
    if (!tanks.length || p.length_m === null) { if (origins[key]) { delete origins[key]; return { ...p, motor: { ...p.motor, propellant_cg_m: null, propellant_length_m: null } }; } return p; }
    const lo = Math.min(...tanks.map((t) => t.x0)), hi = Math.max(...tanks.map((t) => t.x0 + t.length));
    origins[key] = "default";
    return { ...p, motor: { ...p.motor, propellant_cg_m: +((lo + hi) / 2 - at.get(p.id)!.x0).toFixed(4), propellant_length_m: +(hi - lo).toFixed(4) } };
  });
  return { ...sc, origins, vehicle: { ...sc.vehicle, components: parts } };
}

/** Puts a new part into a stage: engines at its base, noses on top, the rest above what is there. */
export function insert(sc: Scenario, type: PartType, stage: number): { sc: Scenario; id: string } {
  const parts = [...sc.vehicle.components], part = newPart(type, parts, stage);
  const mine = parts.map((p, i) => ({ p, i })).filter(({ p }) => p.stage === stage);
  let at = mine.length ? mine[mine.length - 1].i + 1 : parts.findIndex((p) => p.stage > stage);
  if (at < 0) at = parts.length;
  if (type === "engine" && mine.length) at = mine[0].i;
  else if (type !== "nose" && type !== "fairing" && mine.length && ["nose", "fairing"].includes(mine[mine.length - 1].p.type) && part.attach === "inline") at = mine[mine.length - 1].i;
  if (type === "tank" && part.attach === "inline") part.name = /tank/i.test(part.name) ? part.name.replace("Fuel and oxidizer tanks", "Tanks") : part.name;
  if (part.attach !== "inline" && at === 0) at = 1;
  const near = parts[Math.max(0, at - 1)];
  if (part.attach === "inline" && near?.diameter_m) part.diameter_m = near.diameter_m;
  parts.splice(at, 0, part);
  const origins = part.diameter_m !== null ? { ...sc.origins, [`${part.id}.diameter_m`]: "default" as Origin } : sc.origins;
  return { id: part.id, sc: arrange({ ...sc, origins, vehicle: { ...sc.vehicle, components: parts } }, true) };
}

export const startFins = (d: number): Fins => ({ count: 4, root_chord_m: d, tip_chord_m: d / 2, span_m: d, sweep_m: d / 2, position_m: 0 });

/** Adds stages on top, or removes the highest ones with all their parts. */
export function setStages(sc: Scenario, n: number): Scenario {
  let out = sc;
  const now = stageCount(sc.vehicle.components);
  for (const p of sc.vehicle.components) if (p.stage > n) out = removePart(out, p.id);
  for (let s = now + 1; s <= n; s++) {
    const part = newPart("upper", out.vehicle.components, s);
    part.name = `Stage ${s}`;
    part.motor!.ignition = trigger({ kind: "time", time_s: 0 });
    const below = out.vehicle.components.findLast((p) => p.attach === "inline");
    if (below?.diameter_m) part.diameter_m = below.diameter_m;
    out = { ...out, vehicle: { ...out.vehicle, components: [...out.vehicle.components, part] } };
  }
  const configuration = out.configuration === "single" && n > 1 ? "multistage" : out.configuration === "multistage" && n === 1 ? "single" : out.configuration;
  return arrange({ ...out, configuration }, true);
}

/** Separations in the order the entered events put them, from the base up. Equal events keep the order of the stack. */
export function separationOrder(parts: Part[]) {
  const list = parts.filter((p) => p.separation.trigger.kind !== "never");
  const strapped = list.filter((p) => p.attach === "strapped"), rest = list.filter((p) => p.attach !== "strapped");
  return [...strapped, ...rest].map((p) => p.id);
}

const VALUES = ["dry_mass_kg", "length_m", "diameter_m", "top_diameter_m", "nose_length_m", "cg_m", "motor.propellant_mass_kg", "motor.burn_duration_s", "motor.isp_s", "motor.thrust_curve", "motor.exit_area_m2", "fins", "parachute.drag_area_m2"];
/** Marks every value a part already has with where it came from. */
export function tagValues(sc: Scenario, origin: Origin, ids?: string[]): Scenario {
  const origins = { ...sc.origins };
  for (const p of sc.vehicle.components) if (!ids || ids.includes(p.id)) for (const k of VALUES) {
    const v = k.split(".").reduce<unknown>((o, x) => (o as Record<string, unknown> | null)?.[x], p);
    if (v !== null && v !== undefined && (origin !== "measured" || origins[`${p.id}.${k}`] !== "default")) origins[`${p.id}.${k}`] = origin;
  }
  return { ...sc, origins };
}

/** Reads a RASP .eng motor file. Returns the curve and masses, or a sentence that says what is wrong. */
export function parseEng(text: string): { name: string; diameter_m: number; length_m: number; propellant_kg: number; total_kg: number; curve: [number, number][]; delays: string } | string {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith(";"));
  const head = lines.shift()?.split(/\s+/);
  if (!head || head.length < 7) return "The first line of a RASP file needs seven entries: name, diameter, length, delays, propellant mass, total mass and maker.";
  const [name, d, L, delays, wp, wt, ...maker] = head, nums = [d, L, wp, wt].map(Number);
  if (nums.some((v) => !Number.isFinite(v) || v <= 0)) return "The sizes and masses in the first line are not numbers.";
  const curve: [number, number][] = [];
  for (const l of lines) {
    const [t, f] = l.split(/\s+/).map(Number);
    if (!Number.isFinite(t) || !Number.isFinite(f)) { if (curve.length) break; return `“${l.slice(0, 40)}” is not a time and a thrust.`; }
    if (curve.length && t <= curve[curve.length - 1][0]) return "The times in the curve do not increase.";
    curve.push([t, f]);
    if (f === 0 && t > 0) break;
  }
  if (curve.length < 2) return "The file has no thrust curve.";
  if (curve[0][0] > 0) curve.unshift([0, 0]);
  return { name: `${maker.join(" ")} ${name}`.trim(), diameter_m: nums[0] / 1000, length_m: nums[1] / 1000, propellant_kg: nums[2], total_kg: nums[3], curve, delays };
}
export const impulse = (c: [number, number][]) => c.slice(1).reduce((s, [t, f], i) => s + ((f + c[i][1]) / 2) * (t - c[i][0]), 0);
