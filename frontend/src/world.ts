// The shared date and time of the globe. Runs forwards or backwards from the wall clock.
export class WorldClock {
  private base = Date.now();
  private stamp = performance.now();
  private listeners = new Set<() => void>();
  rate = 1;
  playing = true;
  /** True while it simply shows the present. */
  live = true;

  now() { return this.playing ? this.base + (performance.now() - this.stamp) * this.rate : this.base; }
  private rebase(t = this.now()) { this.base = t; this.stamp = performance.now(); }
  seek(t: number) { this.rebase(t); this.live = false; this.emit(); }
  play(rate = this.rate) { this.rebase(); if (rate !== 1) this.live = false; this.rate = rate; this.playing = true; this.emit(); }
  pause() { this.rebase(); this.playing = false; this.live = false; this.emit(); }
  present() { this.rate = 1; this.playing = true; this.live = true; this.rebase(Date.now()); this.emit(); }
  subscribe = (f: () => void) => { this.listeners.add(f); return () => { this.listeners.delete(f); }; };
  private emit() { this.listeners.forEach((f) => f()); }
}

export interface Place { lat: number; lon: number; name: string; altitude: number | null; zone: string | null }

export const store = {
  get<T>(key: string, fallback: T): T { try { const v = localStorage.getItem(`fallline.${key}`); return v === null ? fallback : (JSON.parse(v) as T); } catch { return fallback; } },
  set(key: string, v: unknown) { try { localStorage.setItem(`fallline.${key}`, JSON.stringify(v)); return true; } catch { return false; } },
};

const same = (a: string) => { try { new Intl.DateTimeFormat("en-GB", { timeZone: a }); return a; } catch { return "UTC"; } };
/** Date and time in a zone, with its name. */
export function zoned(ms: number, zone: string | null, seconds = false) {
  const z = zone ? same(zone) : "UTC";
  return new Intl.DateTimeFormat("en-GB", { timeZone: z, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), timeZoneName: "short" }).format(ms);
}
export const hm = (ms: number, seconds = false) => new Date(ms).toISOString().slice(11, seconds ? 19 : 16);
export const iso = (ms: number) => new Date(ms).toISOString();
/** Reads a date-time box as a wall time in a zone. */
export function fromZone(text: string, zone: string | null) {
  const guess = Date.parse(`${text}:00Z`);
  if (!zone || !Number.isFinite(guess)) return guess;
  const shift = (t: number) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: same(zone), hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(t).map((x) => [x.type, x.value])); return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t / 1000) * 1000; };
  const first = guess - shift(guess);
  return guess - shift(first);
}
export function toZone(ms: number, zone: string | null) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: zone ? same(zone) : "UTC", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
export const ago = (ms: number) => { const m = Math.abs(ms) / 60000; return m < 90 ? `${Math.round(m)} min` : m < 2880 ? `${(m / 60).toFixed(m < 600 ? 1 : 0)} h` : `${(m / 1440).toFixed(1)} days`; };
