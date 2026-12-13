import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalcError, describePlace, getCase, getRuns, normalise, simulate, startRuns, stopRuns } from "../api";
import type { PlaybackClock } from "../clock";
import { compass, metres, tplus } from "../format";
import { exportScenario, readScenario } from "../rocket/files";
import { Setup, type StepId } from "../rocket/Setup";
import { trackById } from "../sampling";
import { freshRocket, forget, listSaved, read, save, trigger, type Saved } from "../scenario";
import type { LandingView, PickId } from "../scene/SimLayer";
import { useShell } from "../shell";
import type { CaseId, Checks, HistoryCase, HistoryRecord, Job, Origin, Practice, Scenario, Selection, SimResult } from "../types";
import { BreakupTab } from "../ui/BreakupTab";
import { DataTab } from "../ui/DataTab";
import { errorMap, FormContext, type Errors } from "../ui/fields";
import { Explain, Icon, MapKey, Modal, Notice, Section, SidePanel } from "../ui/Glass";
import { GlobeControls } from "../ui/GlobeControls";
import { HistoryPanel } from "../ui/HistoryPanel";
import { CellPanel, LandingCard, LandingKey } from "../ui/Landing";
import { LaunchTab } from "../ui/LaunchTab";
import { Methods } from "../ui/Methods";
import { Plots } from "../ui/Plots";
import { ResultsTab } from "../ui/ResultsTab";
import { RocketTab } from "../ui/RocketTab";
import { HistoryTelemetry, SimTelemetry } from "../ui/Telemetry";
import { historyTimeline, simTimeline, Timeline } from "../ui/Timeline";
import { useClock } from "../ui/useClock";
import { store } from "../world";
import { tagValues } from "../rocket/assembly";

type View = "setup" | "flight" | "history";
type Tab = "craft" | "rocket" | "launch" | "breakup" | "results" | "data" | "demos" | "none";
type Main = "custom" | "historical" | "demos" | "details";
const MAIN: { id: Main; name: string; hint: string }[] = [{ id: "custom", name: "Custom", hint: "Your own rocket" }, { id: "historical", name: "Historical", hint: "Documented flights" }, { id: "demos", name: "Demos", hint: "Example rockets" }, { id: "details", name: "Details", hint: "Results, data, plots and methods" }];
const DETAILS: Tab[] = ["results", "data"];
const NONE: Errors = new Map();
const WHOLE: Selection = { kind: "track", id: "vehicle" };
const LAST = "rocket.last";
interface Last { scenario: Scenario | null; step: StepId; view: View }

/** Everything that changes the flight itself. Names, notes, ranges and fitting choices do not. */
const plain = (s: Scenario) => ({ ...s, name: "", mode: "", notes: "", purpose: "", configuration: "", origins: 0, targets: 0, fit: 0 });
export const flightKey = (s: Scenario) => JSON.stringify({ ...plain(s), uncertainty: 0 });
const runsKey = (s: Scenario) => JSON.stringify({ ...plain(s), observations: 0 });

export function RocketLab({ active, clock }: { active: boolean; clock: PlaybackClock }) {
  const shell = useShell(), { scene, start } = shell;
  const t = useClock(clock, 12);
  const last = useRef<Last>(null!);
  last.current ??= store.get<Last>(LAST, { scenario: null, step: 1, view: "flight" });

  const [view, setView] = useState<View>(last.current.view === "history" ? "flight" : last.current.view);
  const [step, setStep] = useState<StepId>(last.current.step);
  const [scenario, setScenario] = useState<Scenario | null>(null);
  const [result, setResult] = useState<SimResult | null>(null);
  const [errors, setErrors] = useState<Errors>(NONE);
  const judged = useRef<Scenario | null>(null); // the values the errors belong to
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTabState] = useState<Tab>("craft"), [details, setDetails] = useState(false);
  const setTab = useCallback((x: Tab) => { setTabState(x); if (x !== "none") setDetails(DETAILS.includes(x)); }, []);
  const [openPart, setOpenPart] = useState<string | null>(null);
  const [plan, setPlan] = useState<number | null>(null);
  const [saved, setSaved] = useState<Saved[]>(listSaved);
  const [note, setNote] = useState<string | null>(null);
  const [checks, setChecks] = useState<{ key: string; value: Checks } | null>(null);
  const [job, setJob] = useState<{ id: string; key: string; state: Job } | null>(null);
  const [drawer, setDrawer] = useState<"plots" | "methods" | null>(null);
  const [windPath, setWindPath] = useState(true);
  const [landing, setLanding] = useState<LandingView>({ paths: true, grid: true, baseline: true, hidden: [], cell: null });
  const [caseId, setCaseId] = useState<CaseId>("challenger");
  const [practice, setPractice] = useState<Practice | null>(null);
  const [cases, setCases] = useState<Partial<Record<CaseId, HistoryCase>>>({});
  const [selection, setSelection] = useState<Selection>(WHOLE);
  const [waiting, setWaiting] = useState(false);

  const inHistory = view === "history", inSetup = view === "setup";
  const { setReplaying } = shell;
  useEffect(() => { setReplaying(active && inHistory); return () => setReplaying(false); }, [active, inHistory, setReplaying]);
  const shown = inHistory || inSetup ? null : result;
  const data = inHistory ? cases[caseId] ?? null : null;
  const trackId = selection.kind === "track" ? selection.id : null;
  const recordId = selection.kind === "record" ? selection.id : null;

  const abort = useRef<AbortController | null>(null);
  const timer = useRef(0);
  const introDone = useRef(false);
  const waitToken = useRef(0);
  const lastKey = useRef("");
  const viewRef = useRef(view);
  viewRef.current = view;
  shell.rocket.current.scenario = scenario;

  useEffect(() => {
    if (!scenario) return;
    const id = setTimeout(() => store.set(LAST, { scenario, step, view } satisfies Last), 400);
    return () => clearTimeout(id);
  }, [scenario, step, view]);

  // ---------- calculation

  const [pendingFollow, setPendingFollow] = useState(0);
  const run = useCallback(async (s: Scenario, why: "open" | "edit" | "breakup") => {
    clearTimeout(timer.current);
    abort.current?.abort();
    const ctl = (abort.current = new AbortController());
    const key = flightKey(s);
    setBusy(true);
    try {
      // Ranges belong to the uncertainty study. Leaving them out here returns the starting ranges to compare with.
      const r = await simulate({ ...s, uncertainty: { ...s.uncertainty, inputs: [] } }, ctl.signal);
      const was = clock.now(), playing = clock.playing;
      lastKey.current = key;
      setErrors(NONE);
      setProblem(null);
      setResult(r);
      setPlan(null);
      setSelection((x) => (why !== "breakup" && x.kind === "track" && trackById(r, x.id) ? x : WHOLE));
      if (viewRef.current === "history") return;
      clock.pause();
      if (why === "open") { clock.setRange(0, r.end_s, 0); introDone.current = false; }
      else if (why === "edit") { clock.setRange(0, r.end_s, Math.min(was, r.end_s)); if (playing) clock.play(); }
      else {
        const b = r.events.find((e) => e.kind === "breakup");
        clock.setRange(0, r.end_s, b ? Math.max(0, b.t_s - 3) : Math.min(was, r.end_s));
        if (b) { introDone.current = true; setPendingFollow((n) => n + 1); clock.play(); }
      }
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
      const err = e as CalcError;
      lastKey.current = key;
      setErrors(errorMap(err.fields ?? []));
      judged.current = s;
      setProblem(err.message);
      if (viewRef.current === "setup") setResult(null);
      const first = err.fields?.[0]?.field ?? "";
      if (why !== "edit" && viewRef.current === "flight") {
        setTab(first.startsWith("vehicle_breakup") || first.includes(".breakup") ? "breakup" : first.startsWith("observations") ? "data" : first && !first.startsWith("vehicle") ? "launch" : "rocket");
        const n = first.match(/^vehicle\.components\.(\d+)/);
        if (n) setOpenPart(s.vehicle.components[+n[1]]?.id ?? null);
      }
    } finally {
      if (abort.current === ctl) setBusy(false);
    }
  }, [clock]);

  const open = useCallback((s: Scenario, at?: { view: View; step: StepId }) => {
    setScenario(s);
    setResult(null);
    setErrors(NONE);
    setProblem(null);
    setOpenPart(null);
    setNote(null);
    setSelection(WHOLE);
    setLanding((v) => ({ ...v, hidden: [], cell: null }));
    setJob((j) => { if (j?.state.status === "running") void stopRuns(j.id).catch(() => undefined); return null; });
    asked.current = "";
    if (at) { setView(at.view); viewRef.current = at.view; setStep(at.step); }
    void run(s, "open");
  }, [run]);

  // The rocket from the last visit comes back. A first visit starts at step one with nothing chosen.
  const restored = useRef(false);
  useEffect(() => {
    if (!start || restored.current) return;
    restored.current = true;
    if (last.current.scenario) normalise(last.current.scenario).then((s) => open(s)).catch(() => { setView("setup"); setStep(1); });
  }, [start, open]);
  const example = useCallback((id: string) => {
    const x = start?.examples.find((e) => e.id === id)?.scenario;
    return x ? tagValues({ ...structuredClone(x), purpose: x.purpose ?? "design" }, "example") : null;
  }, [start]);
  const openSaved = (name: string, at: { view: View; step: StepId }) => {
    const x = listSaved().find((s) => s.name === name);
    if (x) normalise(x.scenario).then((s) => open(s, at)).catch((e: Error) => setProblem(e.message));
  };

  // Another work area can hand over a rocket, or a place and time.
  useEffect(() => {
    const w = shell.wanted;
    if (!w || !start) return;
    if (w.saved) openSaved(w.saved, { view: "flight", step: 9 });
    else if (w.demo) { const x = example(w.demo); if (x) { open(x, { view: "flight", step: 9 }); setTab("craft"); } }
    else if (w.id) { const x = example(w.id); if (x) open(x, { view: "setup", step: 2 }); }
    else if (w.case) go("history", w.case);
    else if (w.view === "demos") { if (viewRef.current !== "flight") go("flight"); setTab("demos"); }
    else if (w.view === "build") go("setup");
    if (w.site) {
      const { place, time } = w.site, base = scenario ?? freshRocket(start.examples[0].scenario, shell.place);
      const h = place.altitude ?? base.launch.altitude_m;
      const origins = Object.fromEntries(Object.entries(base.origins).filter(([k]) => !["launch.latitude_deg", "launch.longitude_deg", "launch.time_utc"].includes(k)));
      const s = { ...base, origins, launch: { ...base.launch, latitude_deg: place.lat, longitude_deg: place.lon, altitude_m: h, time_utc: time ?? base.launch.time_utc }, landing_height_m: h, weather: time && ["standard", "bundled"].includes(base.weather.source) ? { ...base.weather, source: "noaa_gfs" as const } : base.weather };
      if (scenario) { if (viewRef.current === "history") go("setup"); edit(s); setNote(`The launch site is now ${place.name}.`); } else open(s, { view: "setup", step: 2 });
    }
  }, [shell.wanted, start]);

  // Every edit starts a new calculation once typing pauses.
  const edit = (s: Scenario) => {
    setScenario(s);
    setNote(null);
    clearTimeout(timer.current);
    if (flightKey(s) !== lastKey.current) timer.current = window.setTimeout(() => void run(s, "edit"), 700);
  };
  const breakAt = (at: number | null) => {
    if (!scenario) return;
    const s = { ...scenario, vehicle_breakup: at === null ? trigger() : trigger({ kind: "time", time_s: Number(at.toFixed(3)) }) };
    setScenario(s);
    void run(s, "breakup");
  };

  // ---------- uncertainty runs

  const jobId = job?.id, jobState = job?.state.status;
  useEffect(() => {
    if (!jobId || jobState !== "running") return;
    let on = true, version = 0;
    const id = setInterval(() => void getRuns(jobId, version).then((state) => {
      if (!on) return;
      if (state.result) version = state.version;
      setJob((j) => (j?.id === jobId ? { ...j, state: { ...state, result: state.result ?? j.state.result } } : j));
    }).catch((e: Error) => { if (on) setJob((j) => j && { ...j, state: { ...j.state, status: "failed", error: e.message } }); }), 600);
    return () => { on = false; clearInterval(id); };
  }, [jobId, jobState]);
  const asked = useRef("");
  const study = async (quiet = false) => {
    if (!scenario) return;
    asked.current = runsKey(scenario);
    setLanding((v) => ({ ...v, cell: null }));
    try {
      const { id } = await startRuns(scenario);
      setJob({ id, key: runsKey(scenario), state: { status: "running", done: 0, total: scenario.uncertainty.runs, version: 0, result: null, error: null, fields: [] } });
      if (!quiet) { shell.setLayers({ landing: true }); scene.current?.showLandings(); }
    } catch (e) {
      const err = e as CalcError;
      setErrors(errorMap(err.fields ?? []));
      setProblem(err.message);
    }
  };
  // The landing areas belong to every flight, so they are worked out by themselves once the values settle.
  const studyRef = useRef(study);
  studyRef.current = study;
  const landingOn = shell.layers.landing;
  useEffect(() => {
    if (!active || view !== "flight" || !landingOn || busy || !result || !scenario || flightKey(scenario) !== lastKey.current || asked.current === runsKey(scenario)) return;
    const id = setTimeout(() => { if (jobId && jobState === "running") void stopRuns(jobId).catch(() => undefined); void studyRef.current(true); }, 900);
    return () => clearTimeout(id);
  }, [active, view, landingOn, busy, result, scenario, jobId, jobState]);
  const stale = !!job && !!scenario && job.key !== runsKey(scenario);
  const landings = !stale && job ? job.state.result : null;
  const cell = landings && landing.cell ? landings.groups.find((g) => g.id === landing.cell!.group)?.grid?.cells[landing.cell.i] ?? null : null;

  // ---------- files

  const openFile = async (file: File) => {
    try { open(await readScenario(file), { view: "setup", step: 2 }); setNote(`Opened ${file.name}.`); }
    catch (e) { const f = (e as CalcError).fields?.[0]; setProblem(`${file.name} could not be opened. ${f ? `${f.field}: ${f.message}` : (e as Error).message}`); }
  };
  const keep = () => { if (!scenario) return; try { setSaved(save(scenario)); setNote(`Saved “${scenario.name}” in this browser.`); } catch { setProblem("This browser has no room left for scenarios. Export the scenario to a file instead."); } };

  // ---------- globe

  useEffect(() => { scene.current?.setHistory(active ? data : null); if (data && active) scene.current?.resetView(); }, [data, active]);
  // A practice breakup belongs to the replay it was made for.
  const showPractice = (p: Practice | null) => {
    if (!data) return;
    setPractice(p);
    scene.current?.setPractice(p);
    const at = p ? p.t_s : clock.now(), end = Math.max(data.end_s, (p?.last_landing_s ?? 0) + 60);
    clock.pause();
    clock.setRange(data.start_s, end, Math.min(at, end));
    if (!p) return;
    clock.setSpeed(p.landed === p.pieces.length ? 10 : 60);
    introDone.current = true;
    if (shell.settings.follow) void scene.current?.follow(1.2).then(() => clock.play()); else clock.play();
  };
  const lat = scenario?.launch.latitude_deg, lon = scenario?.launch.longitude_deg, heading = scenario?.launch.azimuth_deg;
  useEffect(() => {
    const s = scene.current;
    if (!s || typeof lat !== "number" || typeof lon !== "number" || typeof heading !== "number" || Math.abs(lat) > 89 || Math.abs(lon) > 180) return;
    s.setLaunch(lat, lon, heading);
    if (active && !inHistory) s.resetView();
  }, [lat, lon, heading, inHistory, active]);
  useEffect(() => { scene.current?.setSimulation(inHistory ? null : result); }, [result, inHistory]);
  useEffect(() => { scene.current?.setLanding(inHistory || !landingOn ? null : landings); }, [result, landings, inHistory, landingOn]);
  useEffect(() => { scene.current?.setLandingView(landing); }, [landing]);
  useEffect(() => { scene.current?.setSelection(selection); }, [selection]);
  useEffect(() => { scene.current?.setWindShown(windPath); }, [windPath, result]);
  useEffect(() => { if (pendingFollow && shell.settings.follow) void scene.current?.follow(1.2); }, [pendingFollow]);

  // The globe shows the date and time of the flight, so the Sun and any satellites belong to it.
  const launchMs = scenario?.launch.time_utc ? Date.parse(scenario.launch.time_utc) : NaN;
  useEffect(() => {
    shell.flightTime.current = active && !inHistory && Number.isFinite(launchMs) ? { now: () => launchMs + clock.now() * 1000, rate: () => (clock.playing ? clock.speed : 0) } : null;
  }, [active, inHistory, launchMs, clock, shell.flightTime]);
  useEffect(() => { if (!active) { clock.pause(); waitToken.current++; setWaiting(false); } }, [active, clock]);

  // The drawing scale depends on the camera, so it is read on its own slow timer.
  const [enlarged, setEnlarged] = useState(1);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => { const k = scene.current?.enlargement ?? 1; setEnlarged(k >= 10 ? Math.round(k / 5) * 5 : Math.round(k)); }, 300);
    return () => clearInterval(id);
  }, [active]);

  // ---------- views

  const cancelWait = () => { waitToken.current++; setWaiting(false); };
  const go = (next: View, nextCase: CaseId = caseId) => {
    cancelWait();
    clock.pause();
    if (next !== "history" && clock.speed > 60) clock.setSpeed(5);
    setView(next);
    viewRef.current = next;
    setCaseId(nextCase);
    setSelection(WHOLE);
    setPractice(null);
    shell.setPicking(null);
    setPlan(null);
    setDrawer(null);
    introDone.current = false;
    if (next === "history") {
      setProblem(null);
      const show = (d: HistoryCase) => { clock.setRange(d.start_s, d.end_s, d.start_s); clock.setSpeed(d.default_speed); };
      const have = cases[nextCase];
      if (have) show(have);
      else getCase(nextCase).then((d) => { setCases((x) => ({ ...x, [nextCase]: d })); show(d); }).catch((e: Error) => setProblem(e.message));
    } else if (result) clock.setRange(0, result.end_s, 0);
    else { clock.setRange(0, 1, 0); if (scenario) void run(scenario, "open"); }
  };
  const fly = () => { go("flight"); setTab("results"); if (result) scene.current?.showLandings(); if (scenario && (!result || flightKey(scenario) !== lastKey.current)) void run(scenario, "open"); };

  // ---------- playback

  const play = () => {
    const s = scene.current;
    if (clock.now() >= clock.end) clock.seek(clock.start);
    if (introDone.current || !s || !shell.settings.follow) { clock.play(); return; }
    introDone.current = true;
    const token = ++waitToken.current;
    setWaiting(true);
    void s.follow(3).then(() => { if (waitToken.current !== token) return; setWaiting(false); clock.play(); });
  };
  const pause = () => { cancelWait(); clock.pause(); };
  const seek = (v: number) => clock.seek(v);
  /** Shows a documented moment: a little before it, with the view locked on the vehicle. */
  const jump = (at: number) => {
    const token = ++waitToken.current;
    clock.pause();
    setSelection(WHOLE);
    clock.setSpeed(1);
    seek(Math.max(clock.start, at - 4));
    introDone.current = true;
    void scene.current?.follow(1.8).then(() => { if (waitToken.current === token) clock.play(); });
  };
  const restart = () => { cancelWait(); clock.pause(); setSelection(WHOLE); clock.seek(clock.start); };
  const select = (id: string | null) => setSelection(id ? { kind: "track", id } : WHOLE);
  const chooseCell = (c: LandingView["cell"]) => {
    setLanding((v) => ({ ...v, cell: c }));
    const g = c && landings?.groups.find((x) => x.id === c.group), z = g?.grid?.cells[c!.i];
    if (z) { introDone.current = true; scene.current?.flyToRing(z.ring); const tr = result?.tracks.find((x) => x.group === c!.group || x.id === c!.group); if (tr) select(tr.id); }
  };
  const openRecord = (r: HistoryRecord) => {
    setSelection({ kind: "record", id: r.id });
    if (r.t_s !== null && r.phase === "flight") { cancelWait(); clock.pause(); seek(r.t_s); }
    if (r.lat_deg !== null && r.lon_deg !== null) {
      introDone.current = true;
      const wide = r.polygon ? 420000 : r.circle_m && r.circle_m > 1e4 ? r.circle_m * 4 : 0;
      scene.current?.flyToRecord(r.lat_deg, r.lon_deg, wide || (caseId === "columbia" || data?.orbit ? 500000 : 45000) + (r.alt_m ?? 0) * 2);
    }
  };

  const onPick = (id: PickId | null) => {
    if (!id) { if (landing.cell) setLanding((v) => ({ ...v, cell: null })); return; }
    if (id.kind === "record") { const r = data?.records.find((x) => x.id === id.id); if (r) openRecord(r); }
    else if (id.kind === "event") seek(id.t);
    else if (id.kind === "cell") chooseCell({ group: id.group, i: id.i });
    else if (id.kind === "track" && shown) {
      setTab("results");
      select(id.id);
      const hit = trackById(shown, id.id)?.impact;
      if (id.part === "impact" && hit) seek(hit.t_s);
    }
  };
  shell.handlers.current.rocket = { pick: onPick, describe: (id) => describe(id, shown, data) };
  const setSite = (a: number, b: number, done?: { altitude_m: number | null }) => {
    const base = scenario;
    if (!base) return;
    const put = (s: Scenario, h: number | null): Scenario => {
      const { "launch.latitude_deg": _a, "launch.longitude_deg": _b, ...origins }: Record<string, Origin> = s.origins;
      if (h !== null) { origins["launch.altitude_m"] = "default"; origins.landing_height_m = "default"; }
      return { ...s, origins, launch: { ...s.launch, latitude_deg: Number(a.toFixed(5)), longitude_deg: Number(b.toFixed(5)), altitude_m: h ?? s.launch.altitude_m }, landing_height_m: h ?? s.landing_height_m };
    };
    const first = put(base, done?.altitude_m ?? null);
    edit(first);
    if (!done && base.launch.mode === "pad") void describePlace(a, b).then((d) => setScenario((s) => { if (!s || s.launch.latitude_deg !== first.launch.latitude_deg || d.elevation_m === null) return s; const n = put(s, d.elevation_m); timer.current = window.setTimeout(() => void run(n, "edit"), 300); return n; })).catch(() => undefined);
  };
  const pickSite = () => shell.setPicking({ text: "Click the globe to set the launch site.", use: (a, b) => setSite(a, b) });

  const openRef = useRef(openRecord);
  openRef.current = openRecord;
  const timeRef = useRef<(id: string | null, at: number) => void>(() => undefined);
  timeRef.current = (id, at) => { if (id) select(id); seek(at); };
  const line = useMemo(() => {
    if (data) return historyTimeline(data, recordId, (r) => openRef.current(r), Math.max(data.end_s, (practice?.last_landing_s ?? 0) + 60));
    if (shown) return simTimeline(shown, trackId, (id, at) => timeRef.current(id, at));
    return null;
  }, [data, shown, trackId, recordId, practice]);

  // Building starts with most values missing, so only wrong values are marked there. The review lists the missing ones.
  const entered = useMemo(() => (scenario ? new Map([...errors].filter(([k]) => { const v = read(scenario, k); return v !== null && v !== undefined && typeof v !== "object" && (!judged.current || read(judged.current, k) === v); })) : errors), [errors, scenario]);

  if (!active) return null;
  const chosen = shown && trackId ? trackById(shown, trackId) : null;
  const checked = scenario && checks?.key === flightKey(scenario) ? checks.value : null;
  const drift = shown?.wind_effect.find((w) => w.track === (trackId ?? "vehicle"));
  const main: Main = inHistory ? "historical" : tab === "demos" ? "demos" : details ? "details" : "custom";
  const choose = (m: Main) => {
    if (m === "historical") { if (!inHistory) go("history"); return; }
    if (view !== "flight") go("flight");
    setTab(m === "demos" ? "demos" : m === "details" ? "results" : "craft");
  };
  const part = (id: Tab, title: string, note: string | undefined, body: React.ReactNode) => <Section title={title} note={note} open={tab === id} onToggle={() => { const was = details; setTab(tab === id ? "none" : id); setDetails(was); }}>{body}</Section>;
  const build = (at: StepId) => { go("setup"); setStep(at); };
  const said = note && <p className="hint" role="status">{note} {note.startsWith("Saved") && <button type="button" className="link" onClick={() => { setSaved(forget(scenario!.name)); setNote("Removed the saved copy."); }}>Remove the saved copy</button>}</p>;
  const files = scenario && <div className="row">
    <button type="button" className="quiet" disabled={!scenario.name.trim()} onClick={keep}>Save</button>
    <button type="button" className="quiet" onClick={() => void exportScenario(scenario)}>Export</button>
    <button type="button" className="quiet" onClick={() => build(1)}>Open another</button>
  </div>;

  return (
    <>
      <SidePanel label="Rocket Lab" tabs={MAIN} value={main} onTab={choose}
        foot={shown ? <SimTelemetry result={shown} t={t} selected={trackId} /> : data ? <HistoryTelemetry data={data} t={t} onOpen={(id) => openRecord(data.records.find((r) => r.id === id)!)} /> : undefined}>
        {main === "historical" ? <HistoryPanel data={data} caseId={caseId} selected={recordId} clock={clock} practice={practice} onPractice={showPractice} onSeek={(x) => { cancelWait(); seek(x); }} onCase={(c) => c !== caseId && go("history", c)} onOpen={openRecord} onClose={() => setSelection(WHOLE)} onJump={jump} onPlay={play} onPause={pause} />
          : !start ? <p className="lead pad">Loading…</p>
          : main === "demos" ? (
            <div className="scroll" key="demos">
              <ul className="demo-list">{start.examples.map((x) => (
                <li key={x.id}><strong>{x.scenario.name}</strong>{x.scenario.notes && <Explain>{x.scenario.notes}</Explain>}
                  <div className="row"><button type="button" className="primary" onClick={() => { const e = example(x.id); if (e) { open(e, { view: "flight", step: 9 }); setTab("craft"); } }}>Fly it</button>
                    <button type="button" className="quiet" onClick={() => { const e = example(x.id); if (e) { setTab("craft"); open(e, { view: "setup", step: 2 }); } }}>Open in the builder</button></div></li>
              ))}</ul>
              {scenario && <p className="hint">Opening one replaces your rocket. Save yours first.</p>}
            </div>
          ) : !scenario ? (
            <div className="scroll" key="empty">
              <p className="lead">No rocket is open yet.</p>
              <button type="button" className="primary full" onClick={() => build(1)}>Build a rocket</button>
              <button type="button" className="quiet full" onClick={() => { const e = example("demo"); if (e) { open(e, { view: "flight", step: 9 }); setTab("craft"); } }}>Fly the demo rocket</button>
            </div>
          ) : (
            <FormContext.Provider value={{ sc: scenario, errors, change: edit }}>
              <div className="scroll" key={main}>
                {shown && <LandingCard ensemble={landings} job={job?.state ?? null} stale={stale} on={landingOn} onOn={(v) => shell.setLayers({ landing: v })} onShow={() => { shell.setLayers({ landing: true }); pause(); scene.current?.showLandings(); }} onRun={() => void study()} />}
                {main === "custom" ? <>
                  {part("craft", "Your rocket", undefined, <>
                    <div className="field"><label htmlFor="sc-name">Rocket name</label><input id="sc-name" value={scenario.name} maxLength={80} onChange={(e) => edit({ ...scenario, name: e.target.value })} /></div>
                    {scenario.notes && <Explain label="About this rocket">{scenario.notes}</Explain>}
                    <button type="button" className="quiet full open-builder" onClick={() => build(scenario && step > 1 ? step : 2)}>Open the builder</button>
                    {files}{said}
                  </>)}
                  {part("rocket", "Rocket values", undefined, <RocketTab result={result} materials={start.materials} open={openPart} onOpen={setOpenPart} />)}
                  {part("launch", "Launch and weather", undefined, <LaunchTab result={result} models={start.weather_models} picking={!!shell.picking} checks={checked} onPick={() => (shell.picking ? shell.setPicking(null) : pickSite())} />)}
                  {part("breakup", "Breakup", undefined, <BreakupTab result={result} t={t} plan={plan} onPlan={(v) => { clock.pause(); setPlan(v); }} onBreakAt={breakAt} />)}
                </> : <>
                  {part("results", "Results", undefined, result
                    ? <ResultsTab result={result} t={t} selected={trackId === "vehicle" ? null : trackId} job={job?.state ?? null} stale={stale} onSelect={select} onSeek={seek} cell={landing.cell} onCell={chooseCell}
                        onRun={() => void study()} onStop={() => job && void stopRuns(job.id).catch(() => undefined)} onShowMap={() => scene.current?.showLandings()} onTab={setTab} />
                    : <p className="lead">{busy ? "Calculating the flight…" : "Results appear once the rocket can be flown. Complete the values marked in red."}</p>)}
                  {part("data", "Measurements", undefined, <DataTab result={result} onSeek={seek} onFitted={(s) => { setScenario(s); void run(s, "edit"); }} />)}
                  <section className="part"><h3><button type="button" aria-pressed={drawer === "plots"} disabled={!shown} onClick={() => setDrawer(drawer === "plots" ? null : "plots")}>Plots<Icon name="open" /></button></h3></section>
                  <section className="part"><h3><button type="button" onClick={() => setDrawer("methods")}>Methods, checks and sources<Icon name="open" /></button></h3></section>
                </>}
              </div>
            </FormContext.Provider>
          )}
      </SidePanel>

      {inSetup && start && (
        <Modal label="the builder" className="builder" hidden={!!shell.picking} onClose={() => { go("flight"); setTab("craft"); }}>
          <header className="modal-head"><h2>{scenario && step > 1 ? scenario.name || "Unnamed rocket" : "Rocket Lab"}</h2>{scenario && step > 1 && files}{said}</header>
          {problem && step === 1 && <p className="error pad" role="alert">{problem}</p>}
          <FormContext.Provider value={{ sc: scenario ?? start.examples[0].scenario, errors: entered, change: edit }}>
            <Setup step={scenario ? step : 1} onStep={setStep} has={!!scenario} result={result} errors={errors} problem={problem} busy={busy} saved={saved} start={start} picking={!!shell.picking} selected={openPart} onSelect={setOpenPart}
              onBlank={() => open(freshRocket(start.examples[0].scenario, shell.place), { view: "setup", step: 2 })} onExample={(id) => { const x = example(id); if (x) open(x, { view: "setup", step: 2 }); }}
              onSaved={(n) => openSaved(n, { view: "setup", step: 2 })} onForget={(n) => setSaved(forget(n))} onFile={(f) => void openFile(f)} onScenario={(s, at) => open(s, { view: "setup", step: at })} onHistory={() => go("history")}
              onPick={pickSite} onSite={setSite} onFly={fly} onFitted={(s) => { setScenario(s); void run(s, "edit"); }} />
          </FormContext.Provider>
        </Modal>
      )}

      <GlobeControls follow={inSetup || (!shown && !data) ? null : inHistory || !chosen || chosen.kind === "vehicle" ? "Follow rocket" : `Follow ${chosen.label}`} onFollow={() => { introDone.current = true; void scene.current?.follow(); }}>
        {!inHistory && !!scenario && <>
          <button type="button" className="drop" aria-pressed={drawer === "plots"} disabled={!shown} onClick={() => setDrawer(drawer === "plots" ? null : "plots")}>Plots</button>
          <button type="button" className="drop" onClick={() => setDrawer("methods")}>Methods</button>
        </>}
      </GlobeControls>
      {shown && (
        <MapKey title="Possible landing areas">
          <LandingKey result={shown} ensemble={landings} job={stale ? null : job?.state ?? null} on={landingOn} view={landing} onView={setLanding} onRun={() => void study()} onOn={() => shell.setLayers({ landing: true })} />
          {drift && <label><input type="checkbox" checked={windPath} onChange={(e) => setWindPath(e.target.checked)} /><svg width="22" height="8" aria-hidden="true"><path d="M0 4h22" stroke="#fff" strokeWidth="2" strokeDasharray="5 4" /></svg>Path without wind</label>}
          {drift?.shift && <p><strong>Wind moves this landing {metres(drift.shift.distance_m)} {compass(drift.shift.bearing_deg)}</strong></p>}
        </MapKey>
      )}
      {cell && shown && landings && <CellPanel key={`${landing.cell!.group}${landing.cell!.i}`} result={shown} ensemble={landings} group={landings.groups.find((g) => g.id === landing.cell!.group)!} cell={cell} launch={scenario?.launch.time_utc ?? null} onSeek={(at) => seek(at)} onClose={() => setLanding((v) => ({ ...v, cell: null }))} />}

      {!inSetup && <>
        {enlarged > 1.5 && (shown || data) && <Notice id="scale" title="Drawn larger">{data ? data.models?.find((m) => t <= m.until_s)?.label ?? "Shuttle" : "Objects"} shown about {enlarged.toLocaleString("en-US")}× life size.</Notice>}
        {!problem && !busy && shown?.warnings.map((w) => <Notice key={w} tone="caution" id={w}>{w}</Notice>)}
        {busy && <div className="flying glass" role="status"><svg viewBox="0 0 120 44" aria-hidden="true"><path d="M4 40Q60 -26 116 40" /><path className="trail" pathLength="1" d="M4 40Q60 -26 116 40" /><circle r="3.5" /></svg>Calculating the flight</div>}
        {problem && <Notice tone="error" id={problem} title={inHistory ? "The record did not load" : "This flight cannot be calculated"}>{problem}{!inHistory && errors.size > 0 ? ` ${[...errors.values()][0]}${shown ? " The last valid flight is still shown." : ""}` : ""}</Notice>}
      </>}
      {shown && drawer === "plots" && <Plots result={shown} clock={clock} selected={trackId} onSeek={seek} onClose={() => setDrawer(null)} />}
      {drawer === "methods" && scenario && <Methods result={shown} scenario={scenario} checks={checked} onChecks={(value) => setChecks({ key: flightKey(scenario), value })} onClose={() => setDrawer(null)} />}

      {!inSetup && line && (
        <Timeline clock={clock} marks={line.marks} bars={"bars" in line ? line.bars : []} scale={line.scale}
          before={"before" in line ? line.before : undefined} after={"after" in line ? line.after : undefined} tickOffset={"tickOffset" in line ? line.tickOffset : 0} note={"note" in line ? line.note : undefined}
          format={"format" in line ? line.format : tplus} waiting={waiting} plan={plan} planMax={shown?.tracks[0].end_s ?? 0}
          onPlan={setPlan} onPlay={play} onPause={pause} onRestart={restart} onSeek={seek} />
      )}
    </>
  );
}

function describe(id: PickId, r: SimResult | null, c: HistoryCase | null) {
  if (id.kind === "record") return c?.records.find((x) => x.id === id.id)?.title;
  if (id.kind === "event") return id.label;
  if (id.kind === "piece") return `Practice piece ${id.id}`;
  if (id.kind === "vehicle") return c ? c.vehicle_label : "Vehicle";
  if (id.kind === "cell") return "Possible landing cell. Click for details.";
  if (id.kind !== "track") return null;
  const tr = r && trackById(r, id.id);
  if (!tr) return null;
  const name = tr.kind === "vehicle" ? r.vehicle_name : tr.label;
  return id.part === "impact" && tr.impact ? `${name}: lands at ${tplus(tr.impact.t_s)}` : id.part === "path" ? `${name}: path` : name;
}
