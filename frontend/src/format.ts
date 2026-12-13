// The one place where SI values become display text.
const int = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });

export const metres = (m: number) =>
  Math.abs(m) < 10000 ? `${int.format(m)} m` : `${(m / 1000).toFixed(Math.abs(m) < 1e6 ? 1 : 0)} km`;
export const speed = (v: number) => `${int.format(v)} m/s`;
export const mass = (kg: number) => (kg < 10 ? `${number(kg)} kg` : kg < 10000 ? `${int.format(kg)} kg` : `${(kg / 1000).toFixed(1)} t`);
export const force = (n: number) => (n === 0 ? "0 kN" : `${int.format(n / 1000)} kN`);
export const lat = (d: number, p = 4) => `${Math.abs(d).toFixed(p)}° ${d >= 0 ? "N" : "S"}`;
export const lon = (d: number, p = 4) => `${Math.abs(d).toFixed(p)}° ${d >= 0 ? "E" : "W"}`;
export const tplus = (t: number, d = 1) => `T+${t.toFixed(d)} s`;
/** Hours, minutes and seconds since launch, for flights that last hours or days. */
export const elapsed = (t: number) => { const s = Math.round(t); return `T+${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`; };
export const deg = (d: number) => `${int.format(d)}°`;
export const feet = (m: number) => `${int.format(Math.round(m / 0.3048 / 100) * 100)} ft`;

export function utc(iso: string, seconds = false) {
  const d = new Date(iso);
  return `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}, ${
    d.toISOString().slice(11, seconds ? 19 : 16)} UTC`;
}
export const clockUtc = (epoch: string, t: number) =>
  `${new Date(Date.parse(epoch) + t * 1000).toISOString().slice(11, 19)} UTC`;

/** Any channel value with its unit, scaled for reading. */
export function quantity(v: number | null | undefined, unit: string): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "Not available";
  const a = Math.abs(v);
  const [x, u] = unit === "m" ? (a >= 10000 ? [v / 1000, "km"] : [v, "m"])
    : unit === "Pa" ? (a >= 1000 ? [v / 1000, "kPa"] : [v, "Pa"])
    : unit === "N" ? (a >= 1000 ? [v / 1000, "kN"] : [v, "N"])
    : unit === "N·m" ? (a >= 1000 ? [v / 1000, "kN·m"] : [v, "N·m"])
    : unit === "W/m²" ? (a >= 1000 ? [v / 1000, "kW/m²"] : [v, "W/m²"])
    : unit === "J/m²" ? (a >= 1e6 ? [v / 1e6, "MJ/m²"] : a >= 1000 ? [v / 1000, "kJ/m²"] : [v, "J/m²"])
    : [v, unit];
  return `${number(x)}${u ? ` ${u}` : ""}`;
}
export function number(x: number): string {
  const a = Math.abs(x);
  if (a === 0) return "0";
  if (a >= 1e7 || a < 1e-3) { const [m, e] = x.toExponential(1).split("e"); return `${m.replace(/\.0$/, "")}×10${[...String(+e)].map((c) => (c === "-" ? "⁻" : "⁰¹²³⁴⁵⁶⁷⁸⁹"[+c])).join("")}`; }
  return a >= 100 ? int.format(x) : a >= 10 ? x.toFixed(1) : a >= 1 ? x.toFixed(2) : x.toFixed(3);
}
export const compass = (d: number) => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round((((d % 360) + 360) % 360) / 45) % 8];

// Four saturated object colours. From the fifth part on they repeat with a dashed line, and every object also carries its number.
const COLOURS = ["#3d8bff", "#ffd60a", "#1fd655", "#ff3b30"];
export const partColour = (i: number) => (i >= 0 && i < 99 ? COLOURS[i % 4] : "#c9d6dc");
/** Dash length of the path of an object, zero for a full line. */
export const partDash = (i: number) => (i < 4 || i >= 99 ? 0 : i < 8 ? 22 : 9);
