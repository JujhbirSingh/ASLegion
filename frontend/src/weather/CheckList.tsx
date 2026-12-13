import { number } from "../format";
import type { LimitCheck, Rating } from "../types";
import { RATINGS } from "./limits";

const MARK = { ok: "✓", caution: "!", exceeded: "×", unknown: "?" } as const;
const CLASS = { ok: "ok", caution: "caution", exceeded: "no_go", unknown: "unknown" } as const;

/** Every limit that was checked, with its value and reason. Exceeded limits come first. */
export function CheckList({ checks, rating }: { checks: LimitCheck[]; rating: Rating }) {
  const order = { exceeded: 0, caution: 1, unknown: 2, ok: 3 };
  return (
    <>
      <p className={`verdict-line ${rating}`}>{RATINGS[rating][1]}</p>
      <ul className="checks">{[...checks].sort((a, b) => order[a.state] - order[b.state]).map((c) => (
        <li key={c.key} className={CLASS[c.state]}><i aria-hidden="true">{MARK[c.state]}</i><div><strong>{c.label}</strong> <span className="figures">{c.value === null ? "no data" : `${number(c.value)} ${c.unit}`}, limit {number(c.limit)} {c.unit}</span><p>{c.reason}</p></div></li>
      ))}</ul>
    </>
  );
}
