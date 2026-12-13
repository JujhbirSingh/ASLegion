// Large files stay in this browser's IndexedDB. A scenario refers to a 3D file by its key, as "file:KEY".
import { normalise } from "../api";
import type { Scenario } from "../types";

const DB = "fallline", STORE = "files";
export interface Stored { name: string; kind: "model" | "flight"; data: ArrayBuffer; saved: string }

function open(): Promise<IDBDatabase> {
  return new Promise((ok, no) => {
    const q = indexedDB.open(DB, 1);
    q.onupgradeneeded = () => q.result.createObjectStore(STORE);
    q.onsuccess = () => ok(q.result);
    q.onerror = () => no(new Error("This browser does not allow local file storage."));
  });
}
async function run<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((ok, no) => {
    const t = db.transaction(STORE, mode), q = f(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); ok(q.result); };
    t.onabort = t.onerror = () => { db.close(); no(new Error(t.error?.name === "QuotaExceededError" ? "This browser has no room left for files." : "The file could not be stored in this browser.")); };
  });
}
const urls = new Map<string, string>();

export async function putFile(name: string, kind: Stored["kind"], data: ArrayBuffer, key = crypto.randomUUID().slice(0, 18)) {
  await run("readwrite", (s) => s.put({ name, kind, data, saved: new Date().toISOString() } satisfies Stored, key));
  return key;
}
export const getFile = (key: string) => run<Stored | undefined>("readonly", (s) => s.get(key));
/** A link to a stored model that Three.js and Cesium can load, or null when this browser does not hold the file. */
export async function modelUrl(appearance: string | null): Promise<string | null> {
  if (!appearance?.startsWith("file:")) return null;
  const key = appearance.slice(5);
  if (urls.has(key)) return urls.get(key)!;
  const f = await getFile(key).catch(() => undefined);
  if (!f) return null;
  const url = URL.createObjectURL(new Blob([f.data], { type: "model/gltf-binary" }));
  urls.set(key, url);
  return url;
}

const to64 = (b: ArrayBuffer) => { const u = new Uint8Array(b); let s = ""; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
const from64 = (t: string) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0)).buffer;

/** Saves a scenario to disk, together with the 3D files its parts use. */
export async function exportScenario(s: Scenario) {
  const files: Record<string, { name: string; data: string }> = {};
  for (const p of s.vehicle.components) if (p.appearance?.startsWith("file:")) { const key = p.appearance.slice(5), f = await getFile(key); if (f) files[key] = { name: f.name, data: to64(f.data) }; }
  const body = Object.keys(files).length ? { fallline: 1, scenario: s, files } : s;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(body, null, 1)], { type: "application/json" }));
  a.download = `${s.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "scenario"}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export async function readScenario(file: File): Promise<Scenario> {
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(await file.text()); } catch { throw new Error(`${file.name} is not a JSON file.`); }
  if (raw?.fallline && raw.files) for (const [key, f] of Object.entries(raw.files as Record<string, { name: string; data: string }>)) await putFile(f.name, "model", from64(f.data), key);
  return normalise(raw?.fallline ? raw.scenario : raw);
}
