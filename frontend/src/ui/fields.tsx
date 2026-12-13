import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { put, read, trigger } from "../scenario";
import type { FieldError, Origin, Scenario, Trigger } from "../types";

export type Errors = Map<string, string>;
export const errorMap = (list: FieldError[]): Errors => new Map(list.map((e) => [e.field, e.message]));

/** First message for a field or anything nested under it. */
export const errorFor = (errors: Errors, path: string) => {
  for (const [k, v] of errors) if (k === path || k.startsWith(path + ".")) return v;
  return undefined;
};

export interface Form { sc: Scenario; errors: Errors; change: (s: Scenario) => void }
export const FormContext = createContext<Form>(null!);
/** The scenario being edited, with a writer for any dotted path. */
export function useForm() {
  const f = useContext(FormContext);
  return { ...f, set: (path: string, v: unknown) => f.change(untag(put(f.sc, path, v), path)),
    /** Writes a value and notes where it came from. */
    tagged: (path: string, v: unknown, origin: Origin | null) => { const s = untag(put(f.sc, path, v), path); f.change(origin ? { ...s, origins: { ...s.origins, [originKey(s, path)]: origin } } : s); },
    get: (path: string) => read(f.sc, path) };
}

/** Where the value for a path is kept in the list of origins: "part id.field". */
export function originKey(sc: Scenario, path: string) {
  const m = path.match(/^vehicle\.components\.(\d+)\.(.+)$/);
  return m ? `${sc.vehicle.components[+m[1]]?.id}.${m[2]}` : path;
}
/** A value typed by hand is no longer imported, sourced or from an example. */
function untag(sc: Scenario, path: string): Scenario {
  const key = originKey(sc, path), hit = (k: string) => k === key || k.startsWith(`${key}.`) || key.startsWith(`${k}.`);
  if (!Object.keys(sc.origins).some(hit)) return sc;
  return { ...sc, origins: Object.fromEntries(Object.entries(sc.origins).filter(([k]) => !hit(k))) };
}

export type Level = "required" | "improves" | "advanced";
const LEVELS: Record<Level, [string, string]> = { required: ["Required", "Required for this calculation"], improves: ["Improves the result", "The flight runs without it, with an estimate"], advanced: ["Advanced", "Only for detailed studies"] };
export const Tag = ({ level }: { level: Level }) => <span className={`tag ${level}`} title={LEVELS[level][1]}>{LEVELS[level][0]}</span>;

export function Field({ label, unit, error, hint, children, id, need, level, p }: {
  label: string; unit?: string; error?: string; hint?: ReactNode; children: ReactNode; id?: string; need?: boolean; level?: Level; /** Path of the value, which the walk-through looks up. */ p?: string;
}) {
  return (
    <div className={error ? "field bad" : "field"} data-field={p}>
      <label htmlFor={id}>{label}{unit && <span className="unit"> {unit}</span>}{(level || need) && <Tag level={level ?? "required"} />}</label>
      {children}
      {error && <p className="error" role="alert" id={`${id}-e`}>{error}</p>}
      {hint && !error && <p className="hint">{hint}</p>}
    </div>
  );
}

const toNumber = (raw: string) => (raw.trim() === "" ? null : Number(raw.trim().replace(",", ".")));

/** A number, or unknown when left empty. */
export function NumberInput({ value, onChange, scale = 1, id, label, placeholder = "Unknown", invalid, onBad }: {
  value: number | null; onChange: (v: number | null) => void; scale?: number; id?: string; label?: string; placeholder?: string; invalid?: boolean; onBad?: (bad: boolean) => void;
}) {
  const show = (v: number | null) => (v === null || v === undefined ? "" : String(Number((v / scale).toPrecision(10))));
  const [text, setText] = useState(show(value));
  const sent = useRef(value);
  useEffect(() => { if (value !== sent.current) { sent.current = value; setText(show(value)); } }); // the value can also change from outside
  return (
    <input id={id} aria-label={label} inputMode="decimal" type="text" value={text} placeholder={placeholder} aria-invalid={invalid} aria-describedby={invalid ? `${id}-e` : undefined}
      onChange={(e) => {
        setText(e.target.value);
        const v = toNumber(e.target.value);
        const bad = v !== null && !Number.isFinite(v);
        onBad?.(bad);
        if (!bad) { sent.current = v === null ? null : v * scale; onChange(sent.current); }
      }}
      onBlur={() => { const v = toNumber(text); if (v !== null && !Number.isFinite(v)) { setText(show(sent.current)); onBad?.(false); } }} />
  );
}

/** A number in the scenario. `empty` is what an empty box means; without it, empty means unknown. */
export function Num({ p, label, unit, scale, hint, need, empty, level, unknown }: {
  p: string; label: string; unit?: string; scale?: number; hint?: ReactNode; need?: boolean; empty?: number; level?: Level; unknown?: boolean;
}) {
  const f = useForm(), id = useId();
  const [bad, setBad] = useState(false);
  const [cleared, setCleared] = useState(false);
  const error = bad ? "Enter a number." : errorFor(f.errors, p);
  const value = f.get(p) as number | null;
  return (
    <Field label={label} unit={unit} id={id} error={error} hint={hint} need={need} level={level} p={p}>
      <div className={unknown ? "with-unknown" : undefined}>
      <NumberInput id={id} value={cleared && empty !== undefined && value === empty * (scale ?? 1) ? null : value} scale={scale} invalid={!!error} onBad={setBad}
        placeholder={empty === undefined ? "Unknown" : String(empty)}
        onChange={(v) => { setCleared(v === null); f.set(p, v ?? (empty === undefined ? null : empty * (scale ?? 1))); }} />
      {unknown && <button type="button" className="unknown" aria-label={`${label}: I don’t know`} aria-pressed={value === null} onClick={() => f.set(p, null)}>I don’t know</button>}
      </div>
    </Field>
  );
}

export function Text({ p, label, hint }: { p: string; label: string; hint?: ReactNode }) {
  const f = useForm(), id = useId();
  return <Field label={label} id={id} error={errorFor(f.errors, p)} hint={hint} p={p}><input id={id} value={(f.get(p) as string) ?? ""} onChange={(e) => f.set(p, e.target.value)} /></Field>;
}

export function Choice<T extends string>({ p, label, options, hint }: { p: string; label: string; options: [T, string][]; hint?: ReactNode }) {
  const f = useForm(), id = useId();
  return (
    <Field label={label} id={id} error={errorFor(f.errors, p)} hint={hint} p={p}>
      <select id={id} value={f.get(p) as string} onChange={(e) => f.set(p, e.target.value)}>{options.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select>
    </Field>
  );
}

export function Check({ p, label, hint }: { p: string; label: string; hint?: ReactNode }) {
  const f = useForm(), id = useId();
  return <div className="check"><input type="checkbox" id={id} checked={!!f.get(p)} onChange={(e) => f.set(p, e.target.checked)} /><label htmlFor={id}>{label}</label>{hint && <p className="hint">{hint}</p>}</div>;
}

export function More({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return <details className="more"><summary>{title}{note && <span>{note}</span>}</summary><div className="grid2">{children}</div></details>;
}

/** Rows of numbers, one row per line. */
export function Rows({ p, label, columns, hint, need }: { p: string; label: string; columns: string[]; hint?: ReactNode; need?: boolean }) {
  const f = useForm(), id = useId();
  const value = f.get(p) as number[][] | null;
  const show = (v: number[][] | null) => (v ?? []).map((r) => r.join(", ")).join("\n");
  const [text, setText] = useState(show(value));
  const sent = useRef(value);
  const [bad, setBad] = useState<string>();
  useEffect(() => { if (value !== sent.current) { sent.current = value; setText(show(value)); setBad(undefined); } }, [value]);
  const error = bad ?? errorFor(f.errors, p);
  return (
    <div className="wide">
      <Field label={label} unit={`${columns.join(", ")} on each line`} id={id} error={error} hint={hint} need={need} p={p}>
        {columns.length === 2 && <Spark rows={value} />}
        <textarea id={id} rows={Math.min(7, Math.max(3, (value?.length ?? 0) + 1))} value={text} spellCheck={false} placeholder="Unknown" onChange={(e) => {
          setText(e.target.value);
          const lines = e.target.value.split("\n").filter((l) => l.trim());
          const rows = lines.map((l) => l.trim().split(/[\s,;]+/).filter(Boolean).map(Number));
          const i = rows.findIndex((r) => r.length !== columns.length || r.some((v) => !Number.isFinite(v)));
          setBad(i >= 0 ? `Line ${i + 1} needs ${columns.length} numbers.` : undefined);
          if (i < 0) { sent.current = rows.length ? rows : null; f.set(p, sent.current); }
        }} />
      </Field>
    </div>
  );
}

function Spark({ rows }: { rows: number[][] | null }) {
  if (!rows || rows.length < 2) return null;
  const x0 = rows[0][0], x1 = rows[rows.length - 1][0], top = Math.max(...rows.map((r) => r[1]), 1e-9);
  const pts = rows.map(([x, y]) => `${((x - x0) / (x1 - x0 || 1)) * 100},${40 - (Math.max(0, y) / top) * 36}`);
  return <svg className="curve" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true"><path d={`M0,40 L${pts.join(" L")} L100,40Z`} /></svg>;
}

export function TriggerField({ p, label, what, kinds = ["never", "time", "after", "altitude"], never = "Never" }: { p: string; label: string; what: string; kinds?: Trigger["kind"][]; never?: string }) {
  const f = useForm(), id = useId();
  const t = f.get(p) as Trigger;
  const names: Record<Trigger["kind"], string> = { never, time: "At a set time", after: "After another event", altitude: "At an altitude" };
  const shown = kinds.includes(t.kind) ? kinds : [t.kind, ...kinds];
  const parts = f.sc.vehicle.components;
  const error = errorFor(f.errors, p);
  return (
    <div className="trigger wide">
      <Field label={label} id={id} p={p} error={t.kind === "never" || t.kind === "after" ? error : undefined}>
        <select id={id} value={t.kind} onChange={(e) => f.set(p, { ...trigger(), ...t, kind: e.target.value, component: t.component ?? parts[0]?.id ?? null })}>
          {shown.map((k) => <option key={k} value={k}>{names[k]}</option>)}
        </select>
      </Field>
      {t.kind === "time" && <Num p={`${p}.time_s`} label={`Time of ${what}`} unit="s after T+0" need />}
      {t.kind === "altitude" && <div className="grid2">
        <Num p={`${p}.altitude_m`} label="Altitude" unit="km" scale={1000} need />
        <Choice p={`${p}.direction`} label="While" options={[["up", "climbing"], ["down", "descending"]]} />
      </div>}
      {t.kind === "after" && <div className="grid2">
        <Choice p={`${p}.event`} label="Event" options={[["burnout", "Burnout of"], ["separation", "Separation of"], ["ignition", "Ignition of"], ["liftoff", "Liftoff"], ["breakup", "Vehicle breakup"]]} />
        {t.event !== "liftoff" && t.event !== "breakup" && <Choice p={`${p}.component`} label="Part" options={parts.map((c) => [c.id, c.name])} />}
        <Num p={`${p}.delay_s`} label="Delay" unit="s" empty={0} />
      </div>}
    </div>
  );
}

export function Segmented<T extends string>({ label, value, options, onChange, className }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; className?: string;
}) {
  return (
    <div className={`segmented ${className ?? ""}`} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}
