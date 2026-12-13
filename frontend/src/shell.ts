// What the three work areas share: the globe, the clock, the chosen place and which layers are drawn.
import { createContext, useContext, useEffect, useState, useSyncExternalStore, type RefObject } from "react";
import type { OrbitStore } from "./orbit/store";
import type { CameraMode, EarthScene } from "./scene/EarthScene";
import type { PickId } from "./scene/SimLayer";
import type { CaseId, LaunchSite, StartResponse } from "./types";
import type { Place, WorldClock } from "./world";

export type Area = "home" | "rocket" | "weather" | "satellites";
export interface Layers { sats: boolean; rocket: boolean; weather: boolean; coverage: boolean; sites: boolean; clouds: boolean; /** Where the parts of a flight could land, from many simulated flights. */ landing: boolean }
/** Preferences kept in this browser. They change how the globe is shown, never a calculation. */
export interface Settings { /** Playback turns the camera to the rocket first. */ follow: boolean; /** Dragging turns around the followed object instead of ending the follow mode. */ orbit: boolean; /** A fixed soft shadow on the Earth, for looks. */ shade: boolean; zoom: boolean; /** Raised when a default changes, so old copies take the new one. */ version: number }
export const SETTINGS: Settings = { follow: true, orbit: true, shade: true, zoom: true, version: 2 };
export interface Wanted { id?: string; /** An example to open and show as a finished flight. */ demo?: string; saved?: string; case?: CaseId; view?: "build" | "demos"; site?: { place: Place; time: string | null } }
export interface Picking { text: string; use: (lat: number, lon: number) => void }
export interface Handlers { pick?: (id: PickId | null) => void; ground?: (lat: number, lon: number) => void; describe?: (id: PickId) => string | null | undefined }

export interface Shell {
  scene: RefObject<EarthScene | null>; world: WorldClock; orbits: OrbitStore; start: StartResponse | null;
  area: Area; go: (a: Area) => void;
  place: Place; setPlace: (p: Place, fly?: boolean) => void; /** Sets a place from a point on the globe and looks up its height and time zone. */ placeAt: (lat: number, lon: number, name?: string) => void;
  layers: Layers; setLayers: (p: Partial<Layers>) => void;
  picking: Picking | null; setPicking: (p: Picking | null) => void;
  camera: CameraMode; flat: boolean; setFlat: (v: boolean) => void;
  /** Launch sites worldwide, and the one whose card is open. */
  sites: LaunchSite[]; openSite: (id: string | null) => void;
  handlers: RefObject<Partial<Record<Area, Handlers>>>;
  /** Replaces the world clock while a flight is played back. */
  flightTime: RefObject<{ now: () => number; rate: () => number } | null>;
  openRocket: (what: Wanted) => void;
  wanted: (Wanted & { n: number }) | null;
  /** The launch site, time and design now open in Rocket Lab. */
  rocket: RefObject<{ scenario: import("./types").Scenario | null }>;
  help: () => void; openSettings: () => void;
  /** Starts the short introduction to the open work area. */
  teach: () => void;
  settings: Settings; setSettings: (p: Partial<Settings>) => void;
  /** Where notices are drawn, above the timeline. */
  notes: HTMLElement | null;
  /** Why a layer that is switched on shows nothing. */
  trouble: Partial<Record<keyof Layers, string | null>>; setTrouble: (k: keyof Layers, why: string | null) => void;
  /** A documented flight from the past is on the globe, so present-day clouds do not belong there. */
  setReplaying: (on: boolean) => void;
}
export const ShellContext = createContext<Shell>(null!);
export const useShell = () => useContext(ShellContext);

/** World time, refreshed a few times a second. */
export function useWorld(world: WorldClock, every = 1000) {
  const [, tick] = useState(0);
  useSyncExternalStore(world.subscribe, () => `${world.rate}${world.playing}${world.live}${world.playing ? "" : world.now()}`);
  useEffect(() => { const id = setInterval(() => tick((n) => n + 1), every); return () => clearInterval(id); }, [every]);
  return world.now();
}
/** World time in whole steps, for anything that is costly to refresh. */
export function useStep(world: WorldClock, step: number) {
  const get = () => Math.round(world.now() / step) * step;
  const [t, set] = useState(get);
  useEffect(() => {
    const f = () => set(get());
    const off = world.subscribe(f), id = setInterval(f, 400);
    f();
    return () => { off(); clearInterval(id); };
  }, [world, step]);
  return t;
}
