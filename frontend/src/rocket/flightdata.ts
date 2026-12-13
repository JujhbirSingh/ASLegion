// Reads recorded flights from CSV, GPX and NMEA files and checks them before they are used.
import type { Observation, Quantity } from "../types";

export interface Table { kind: "csv" | "gpx" | "nmea"; columns: string[]; rows: string[][]; notes: string[]; altitude: AltitudeRef }
export type AltitudeRef = "sea" | "ellipsoid" | "ground" | "unknown";
export type Target = "skip" | "time" | Quantity;
export interface Mapping { target: Target; unit: string }

export const TARGETS: Record<Exclude<Target, "skip">, { label: string; units: Record<string, (v: number) => number> }> = {
  time: { label: "Time", units: { "s": (v) => v, "ms": (v) => v / 1000, "min": (v) => v * 60, "date and time (UTC)": (v) => v } },
  latitude: { label: "Latitude", units: { "°": (v) => v } }, longitude: { label: "Longitude", units: { "°": (v) => v } },
  altitude: { label: "Altitude", units: { m: (v) => v, ft: (v) => v * 0.3048, km: (v) => v * 1000 } },
  speed: { label: "Speed over ground", units: { "m/s": (v) => v, "km/h": (v) => v / 3.6, "ft/s": (v) => v * 0.3048, mph: (v) => v * 0.44704, knots: (v) => v * 0.514444 } },
  vertical_speed: { label: "Climb rate", units: { "m/s": (v) => v, "ft/s": (v) => v * 0.3048 } }, north_speed: { label: "Velocity north", units: { "m/s": (v) => v, "ft/s": (v) => v * 0.3048 } }, east_speed: { label: "Velocity east", units: { "m/s": (v) => v, "ft/s": (v) => v * 0.3048 } },
  acceleration: { label: "Accelerometer reading", units: { "m/s²": (v) => v, g: (v) => v * 9.80665 } }, pitch: { label: "Pitch", units: { "°": (v) => v, rad: (v) => (v * 180) / Math.PI } }, yaw: { label: "Heading", units: { "°": (v) => v, rad: (v) => (v * 180) / Math.PI } },
  angular_rate: { label: "Rotation rate", units: { "°/s": (v) => v, "rad/s": (v) => (v * 180) / Math.PI } }, mass: { label: "Mass", units: { kg: (v) => v, lb: (v) => v * 0.45359237 } },
  dynamic_pressure: { label: "Dynamic pressure", units: { Pa: (v) => v, kPa: (v) => v * 1000 } }, mach: { label: "Mach number", units: { "": (v) => v } },
};
const RANGE: Partial<Record<Target, [number, number]>> = { latitude: [-90, 90], longitude: [-180, 180], altitude: [-500, 5e6], speed: [0, 12000], vertical_speed: [-12000, 12000], pitch: [-90, 90], mach: [0, 40], acceleration: [0, 5000] };

export function readTable(name: string, text: string): Table {
  if (/<gpx[\s>]/i.test(text.slice(0, 4000))) return readGpx(text);
  if (/^\s*\$..(GGA|RMC)/m.test(text)) return readNmea(text);
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith("#"));
  if (lines.length < 2) throw new Error(`${name} has no data rows.`);
  const sep = [",", ";", "\t"].map((s) => [s, lines[0].split(s).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const cells = (l: string) => { const out: string[] = []; let cur = "", q = false; for (const c of l) { if (c === '"') q = !q; else if (c === sep && !q) { out.push(cur.trim()); cur = ""; } else cur += c; } out.push(cur.trim()); return out; };
  const first = cells(lines[0]), named = first.some((c) => c !== "" && !isValue(c));
  const columns = named ? first.map((c, i) => c || `Column ${i + 1}`) : first.map((_, i) => `Column ${i + 1}`);
  return { kind: "csv", columns, rows: lines.slice(named ? 1 : 0, 200001).map(cells), notes: named ? [] : ["The file has no header line, so the columns are numbered."], altitude: "unknown" };
}
const isValue = (c: string) => Number.isFinite(Number(c.replace(",", "."))) || Number.isFinite(stamp(c));
/** Milliseconds for a date and time. Text without a zone is read as UTC. */
export function stamp(c: string): number {
  const t = c.trim();
  if (!/\d{1,4}[-/:]\d/.test(t)) return NaN;
  return Date.parse(/(z|[+-]\d\d:?\d\d)$/i.test(t) ? t : `${t.replace(" ", "T")}Z`);
}

function readGpx(text: string): Table {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("The GPX file is damaged.");
  const pts = [...doc.getElementsByTagName("trkpt")], notes: string[] = [], segments = doc.getElementsByTagName("trkseg").length;
  if (!pts.length) throw new Error("The GPX file has no track. Routes and single points have no times to compare with.");
  if (segments > 1) notes.push(`The track has ${segments} segments. They are joined in order.`);
  const get = (p: Element, t: string) => p.getElementsByTagName(t)[0]?.textContent?.trim() ?? "";
  return { kind: "gpx", columns: ["time", "latitude", "longitude", "altitude"], rows: pts.map((p) => [get(p, "time"), p.getAttribute("lat") ?? "", p.getAttribute("lon") ?? "", get(p, "ele")]), notes: [...notes, "GPX positions use WGS 84. The height should be above mean sea level, but some receivers write another reference."], altitude: "sea" };
}

function readNmea(text: string): Table {
  let bad = 0, day: string | null = null, unfixed = 0;
  const rows = new Map<string, string[]>();
  const deg = (v: string, h: string) => { const d = Math.floor(Number(v) / 100), x = d + (Number(v) - d * 100) / 60; return v ? String(+(h === "S" || h === "W" ? -x : x).toFixed(7)) : ""; };
  const clock = (v: string) => `${v.slice(0, 2)}:${v.slice(2, 4)}:${v.slice(4)}`;
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.trim().match(/^\$(..(GGA|RMC),[^*]*)\*?([0-9A-Fa-f]{2})?/);
    if (!m) continue;
    if (m[3] && [...m[1]].reduce((x, c) => x ^ c.charCodeAt(0), 0) !== parseInt(m[3], 16)) { bad++; continue; }
    const f = m[1].split(",");
    if (m[2] === "RMC") {
      if (f[2] !== "A") { unfixed++; continue; }
      if (f[9]?.length === 6) day = `20${f[9].slice(4)}-${f[9].slice(2, 4)}-${f[9].slice(0, 2)}`;
      const r = rows.get(f[1]) ?? [clock(f[1]), deg(f[3], f[4]), deg(f[5], f[6]), "", ""];
      r[4] = f[7];
      rows.set(f[1], r);
    } else {
      if (!Number(f[6])) { unfixed++; continue; }
      const r = rows.get(f[1]) ?? [clock(f[1]), "", "", "", ""];
      r[1] = deg(f[2], f[3]); r[2] = deg(f[4], f[5]); r[3] = f[9];
      rows.set(f[1], r);
    }
  }
  if (!rows.size) throw new Error("The NMEA file has no valid position.");
  const notes = ["NMEA positions use the receiver’s datum, normally WGS 84. Heights are above mean sea level."];
  if (bad) notes.push(`${bad} sentences failed their checksum and were left out.`);
  if (unfixed) notes.push(`${unfixed} sentences had no position fix and were left out.`);
  if (!day) notes.push("The file gives no date. Times count from its first row.");
  const list = [...rows.values()];
  const start = Date.parse(`2000-01-01T${list[0][0]}Z`);
  for (const r of list) r[0] = day ? `${day}T${r[0]}Z` : String((Date.parse(`2000-01-01T${r[0]}Z`) - start + 86400000) % 86400000 / 1000);
  return { kind: "nmea", columns: ["time", "latitude", "longitude", "altitude", "speed (knots)"], rows: list, notes, altitude: "sea" };
}

/** First guess from the column names. The user confirms it. */
export function guess(t: Table): Mapping[] {
  const used = new Set<Target>();
  const rules: [RegExp, Target][] = [[/^(t|time|timestamp|utc|date|seconds?)\b|time/i, "time"], [/^lat/i, "latitude"], [/^(lon|lng)/i, "longitude"], [/climb|vertical|v_?z\b|v_?up|descent/i, "vertical_speed"], [/v_?north|north.*(speed|vel)|^vn$/i, "north_speed"], [/v_?east|east.*(speed|vel)|^ve$/i, "east_speed"], [/alt|height|elev/i, "altitude"], [/speed|veloc/i, "speed"], [/acc/i, "acceleration"], [/pitch/i, "pitch"], [/yaw|heading|course/i, "yaw"], [/gyro|rate|omega/i, "angular_rate"], [/mass/i, "mass"], [/mach/i, "mach"]];
  return t.columns.map((c, i) => {
    const target = rules.find(([r, k]) => r.test(c) && !used.has(k))?.[1] ?? "skip";
    if (target === "skip") return { target, unit: "" };
    used.add(target);
    const names = Object.keys(TARGETS[target].units), text = c.toLowerCase();
    if (target === "time") return { target, unit: Number.isFinite(stamp(t.rows[0]?.[i] ?? "")) ? "date and time (UTC)" : /\bms\b|milli/.test(text) ? "ms" : /\bmin/.test(text) ? "min" : "s" };
    const unit = /knot|\bkn\b/.test(text) ? "knots" : /ft\/s|fps/.test(text) ? "ft/s" : /\b(ft|feet)\b|_ft/.test(text) ? (names.includes("ft") ? "ft" : "ft/s") : /km\/h|kph|kmh/.test(text) ? "km/h" : /mph/.test(text) ? "mph" : /\bkm\b|_km/.test(text) ? "km" : /\bg\b|_g$/.test(text) && target === "acceleration" ? "g" : /rad/.test(text) ? names.find((n) => n.startsWith("rad")) : undefined;
    return { target, unit: unit && names.includes(unit) ? unit : names[0] };
  });
}

export interface Checked { rows: { t: number; v: Partial<Record<Quantity, number>> }[]; absolute: boolean; problems: string[]; warnings: string[]; first: number; last: number }
/** Converts units and reports everything that would make the file unsafe to use. Rows with problems are left out. */
export function check(t: Table, map: Mapping[], ref: AltitudeRef): Checked {
  const problems: string[] = [], warnings: string[] = [];
  const ti = map.findIndex((m) => m.target === "time"), absolute = ti >= 0 && map[ti].unit.startsWith("date");
  const used = map.map((m) => m.target).filter((m) => m !== "skip"), twice = used.find((m, i) => used.indexOf(m) !== i);
  if (twice) problems.push(`${TARGETS[twice].label} is chosen for more than one column.`);
  if (ti < 0) problems.push("Choose the column that holds the time.");
  if (!map.some((m) => m.target !== "skip" && m.target !== "time")) problems.push("Choose at least one measured quantity.");
  if (map.some((m) => m.target === "latitude") !== map.some((m) => m.target === "longitude")) warnings.push("Latitude and longitude belong together. Only one of them is chosen.");
  if (map.some((m) => m.target === "altitude") && ref === "unknown") problems.push("Say what the altitude is measured from.");
  if (problems.length) return { rows: [], absolute, problems, warnings, first: 0, last: 0 };
  let noTime = 0, gaps = 0, outside = 0, text = 0, dup = 0, back = 0;
  const rows: Checked["rows"] = [], seen = new Set<number>();
  for (const r of t.rows) {
    const raw = r[ti] ?? "", time = absolute ? stamp(raw) / 1000 : raw === "" ? NaN : TARGETS.time.units[map[ti].unit](Number(raw.replace(",", ".")));
    if (!Number.isFinite(time)) { noTime++; continue; }
    if (seen.has(time)) { dup++; continue; }
    const v: Partial<Record<Quantity, number>> = {};
    map.forEach((m, i) => {
      if (m.target === "skip" || m.target === "time") return;
      const c = (r[i] ?? "").trim();
      if (c === "" || /^(nan|null|n\/a|-)$/i.test(c)) { gaps++; return; }
      const x = TARGETS[m.target].units[m.unit](Number(c.replace(",", "."))), lim = RANGE[m.target];
      if (!Number.isFinite(x)) { text++; return; }
      if (lim && (x < lim[0] || x > lim[1])) { outside++; return; }
      v[m.target] = x;
    });
    if (v.latitude === 0 && v.longitude === 0) { outside++; delete v.latitude; delete v.longitude; }
    if (!Object.keys(v).length) continue;
    if (rows.length && time < rows[rows.length - 1].t) back++;
    seen.add(time);
    rows.push({ t: time, v });
  }
  rows.sort((a, b) => a.t - b.t);
  const say = (n: number, one: string, many: string) => { if (n) warnings.push(n === 1 ? one : many.replace("#", String(n))); };
  say(noTime, "One row has no readable time and is left out.", "# rows have no readable time and are left out.");
  say(dup, "One row repeats an earlier time and is left out.", "# rows repeat an earlier time and are left out.");
  say(back, "One row was out of order in time. It has been sorted.", "# rows were out of order in time. They have been sorted.");
  say(gaps, "One value is missing.", "# values are missing.");
  say(text, "One value is not a number and is left out.", "# values are not numbers and are left out.");
  say(outside, "One value is outside its possible range and is left out.", "# values are outside their possible range and are left out.");
  let jump = 0;
  for (let i = 1; i < rows.length; i++) { const a = rows[i - 1], b = rows[i], h0 = a.v.altitude, h1 = b.v.altitude; if (h0 !== undefined && h1 !== undefined && b.t > a.t && Math.abs(h1 - h0) / (b.t - a.t) > 9000) jump++; }
  say(jump, "One step in altitude is faster than 9 km/s. Check the units.", "# steps in altitude are faster than 9 km/s. Check the units.");
  if (!rows.length) problems.push("No row is usable.");
  return { rows, absolute, problems, warnings, first: rows[0]?.t ?? 0, last: rows.at(-1)?.t ?? 0 };
}

/** At most `limit` measurements, spread evenly over the flight, on the clock of the scenario. */
export function toObservations(c: Checked, o: { zero: number; track: string; use: "fit" | "compare"; ground: number; ref: AltitudeRef; name: string; limit: number }): Observation[] {
  const inside = c.rows.filter((r) => r.t - o.zero >= 0), kinds = [...new Set(inside.flatMap((r) => Object.keys(r.v)))] as Quantity[];
  const each = Math.max(2, Math.floor(o.limit / Math.max(1, kinds.length))), out: Observation[] = [];
  for (const q of kinds) {
    const have = inside.filter((r) => r.v[q] !== undefined), step = Math.max(1, (have.length - 1) / (each - 1));
    const idx = new Set(Array.from({ length: Math.min(each, have.length) }, (_, i) => Math.round(i * step)));
    for (const i of idx) if (have[i]) out.push({ t_s: +(have[i].t - o.zero).toFixed(3), track: o.track, quantity: q, value: +(have[i].v[q]! + (q === "altitude" && o.ref === "ground" ? o.ground : 0)).toPrecision(9), sigma: null, use: o.use, source: o.name.slice(0, 80) });
  }
  return out.sort((a, b) => a.t_s - b.t_s);
}
