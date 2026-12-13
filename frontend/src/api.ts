import type {
  Comparison, Design, Drift, Figures, Fix, ForecastStatus, Limits, Period, PlanState, Readiness, Sensitivity, SiteWeather, Checks, FieldError, FitResult, HistoryCase, LaunchSite, Practice, PracticeQuery, Job, Reference, Scenario, SimResult, StartResponse, Verification } from "./types";

export class CalcError extends Error {
  constructor(message: string, readonly fields: FieldError[]) { super(message); }
}

const DOWN = "The calculation service is not responding. Check that the Legion backend is running.";

export async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let r: Response;
  try {
    r = await fetch(url, init);
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new CalcError(DOWN, []);
  }
  const body = await r.json().catch(() => null);
  // A request cancelled while its answer arrives has no body, and that is not a result.
  if (init?.signal?.aborted) throw new DOMException("Cancelled", "AbortError");
  if (r.ok && body === null) throw new CalcError(DOWN, []);
  if (!r.ok) throw new CalcError(body?.error ?? (typeof body?.detail === "string" ? body.detail : DOWN), body?.fields ?? []);
  return body as T;
}
const post = <T,>(url: string, body: unknown, signal?: AbortSignal) =>
  call<T>(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });

export const getStart = () => call<StartResponse>("/api/start");
export const getCase = (id: string) => call<HistoryCase>(`/api/historical/${id}`);
export const practiceBreakup = (q: PracticeQuery) => post<Practice>("/api/practice", q);
export const getLaunchSites = () => call<{ sites: LaunchSite[] }>("/api/launch-sites");
export const getReference = () => call<Reference>("/api/reference");
export const getVerification = () => call<Verification>("/api/verify");
export const simulate = (s: Scenario, signal: AbortSignal) => post<SimResult>("/api/simulate", s, signal);
export const normalise = (s: unknown) => post<Scenario>("/api/normalise", s);
export const runChecks = (s: Scenario) => post<Checks>("/api/checks", s);
export const runFit = (s: Scenario) => post<FitResult>("/api/fit", s);
export const startRuns = (s: Scenario) => post<{ id: string }>("/api/ensemble", s);
export const getRuns = (id: string, have: number) => call<Job>(`/api/ensemble/${id}?have=${have}`);
export const stopRuns = (id: string) => call<{ ok: boolean }>(`/api/ensemble/${id}`, { method: "DELETE" });

export const getReadiness = (s: Scenario, signal?: AbortSignal) => post<Readiness>("/api/readiness", s, signal);
export const getSensitivity = (s: Scenario) => post<Sensitivity>("/api/sensitivity", s);
export const getFixes = (s: Scenario) => post<{ fixes: Fix[]; before: Figures }>("/api/fixes", s);
export const getComparison = (s: Scenario) => post<Comparison>("/api/rocketpy", s);
export const importOrk = (f: ArrayBuffer) => call<Design>("/api/import/ork", { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: f });

export interface PlanQuery { latitude_deg: number; longitude_deg: number; start_utc: string; end_utc: string; step_h: number; limits: Limits; scenario: Scenario | null }
export const startPlan = (q: PlanQuery) => post<{ id: string }>("/api/plan", q);
export const getPlan = (id: string) => call<PlanState>(`/api/plan/${id}`);
export const stopPlan = (id: string) => call<{ ok: boolean }>(`/api/plan/${id}`, { method: "DELETE" });
export const getPeriod = (q: PlanQuery) => post<Period>("/api/period", q);

export interface FoundPlace { name: string; region: string; latitude_deg: number; longitude_deg: number; elevation_m: number | null; time_zone: string | null }
export const searchPlaces = (q: string, signal?: AbortSignal) => call<FoundPlace[]>(`/api/place/search?q=${encodeURIComponent(q)}`, { signal });
export const describePlace = (lat: number, lon: number) => call<{ elevation_m: number | null; time_zone: string | null }>(`/api/place?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}`);
export const getDrift = (lat: number, lon: number, time: string) => call<Drift>(`/api/drift?lat=${lat}&lon=${lon}&time=${encodeURIComponent(time)}`);
export const getForecastStatus = () => call<ForecastStatus>("/api/weather/status");
export const getSite = (lat: number, lon: number, time: string, dbz: number) => call<SiteWeather>(`/api/weather/site?lat=${lat}&lon=${lon}&time=${encodeURIComponent(time)}&storm_dbz=${dbz}`);
