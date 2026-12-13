// The user's own weather limits, shared by the launch review and the planner.
import { useState } from "react";
import type { Limits, Rating } from "../types";
import { store } from "../world";

/** Starting values to be changed. They are examples of a cautious small launch, not a rule from any authority. */
export const START_LIMITS: Limits = {
  surface_wind_mps: 8, gust_mps: 12, aloft_wind_mps: 40, aloft_top_m: 12000, rain_mm_h: 0.1, cloud_percent: 60, visibility_m: 5000, storm_km: 50, storm_dbz: 35, cape_j_kg: 1000, path_wind_mps: 40, landing_wind_mps: 10, wind_drift_m: null,
};
export function useLimits() {
  const [limits, set] = useState<Limits>(() => ({ ...START_LIMITS, ...store.get<Partial<Limits>>("limits", {}) }));
  return [limits, (l: Limits) => { set(l); store.set("limits", l); }] as const;
}
export const RATINGS: Record<Rating, [string, string]> = {
  favourable: ["✓", "Favourable"], caution: ["!", "Caution"], no_go: ["×", "No-go"], none: ["–", "No limits set"], unavailable: ["?", "Unavailable"],
};
