// One set of drawn symbols, used by the globe, the timeline and the legend.
import type { RecordType } from "./types";

const INK = "#121212";
const svg = (body: string, size = 28) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 28 28">${body}</svg>`;

export const RECORD_SYMBOLS: Record<RecordType, string> = {
  path_point: svg(`<circle cx="14" cy="14" r="5.5" fill="#fff" stroke="${INK}" stroke-width="2.5"/>`),
  event: svg(`<path d="M14 2.5 25.5 14 14 25.5 2.5 14Z" fill="#d02a7b" stroke="#fff" stroke-width="2"/><path d="M14 8v7M14 18.2v1.6" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>`),
  recovery: svg(`<rect x="4" y="4" width="20" height="20" rx="3" fill="#1f9d63" stroke="#fff" stroke-width="2"/><path d="m8.8 14.4 3.6 3.6 7-7.6" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`),
  impact_estimate: svg(`<circle cx="14" cy="14" r="9.5" fill="#fff" fill-opacity=".92" stroke="${INK}" stroke-width="1.4"/><circle cx="14" cy="14" r="9.5" fill="none" stroke="#e08a00" stroke-width="4" stroke-dasharray="6 1.5"/><path d="M14 10v8M10 14h8" stroke="${INK}" stroke-width="2.2"/>`),
  search_area: svg(`<path d="M4 7.5 18 3l7 12-9 9.5L3 20Z" fill="#cfe6fb" stroke="#1d6cb3" stroke-width="2.6" stroke-dasharray="5 2" stroke-linejoin="round"/><path d="m8 17 8-10M12.5 20.5 21 10" stroke="#1d6cb3" stroke-width="1.8"/>`),
};

export const RECORD_NAMES: Record<RecordType, string> = {
  path_point: "Vehicle path point",
  event: "Reported event",
  recovery: "Confirmed recovery",
  impact_estimate: "Estimated impact",
  search_area: "Search area or zone",
};

export const LAUNCH_SYMBOL = svg(`<path d="M14 3 24.5 23.5h-21Z" fill="#fff" stroke="${INK}" stroke-width="2.4" stroke-linejoin="round"/><circle cx="14" cy="17" r="2.6" fill="${INK}"/>`);
export const PLACE_SYMBOL = svg(`<path d="M14 27 6.4 17.2a9.6 9.6 0 1 1 15.2 0Z" fill="#ffffff" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/><circle cx="14" cy="11.4" r="3.6" fill="${INK}"/>`, 30);
export const BREAKUP_SYMBOL = svg(`<path d="m14 1.8 2.7 6.4 6.1-2.9-2.9 6.1 6.3 2.6-6.3 2.6 2.9 6.1-6.1-2.9-2.7 6.4-2.7-6.4-6.1 2.9 2.9-6.1L1.8 14l6.3-2.6-2.9-6.1 6.1 2.9Z" fill="#d02a7b" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/>`);
export const impactSymbol = (letter: string, colour: string) =>
  svg(`<path d="M14 26.5 7.6 18.4a9 9 0 1 1 12.8 0Z" fill="${colour}" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/><text x="14" y="15.9" font-family="Arial,sans-serif" font-size="11.5" font-weight="700" text-anchor="middle" fill="${INK}">${letter}</text>`, 32);

export const separationSymbol = (letter: string, colour: string) =>
  svg(`<path d="M2 12.2h24V3.5a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z" fill="#fff"/><path d="M2 12.2h24V24a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z" transform="translate(0 2)" fill="${colour}"/><path d="M0 13.2h28" stroke="#121212" stroke-width="2.4"/><text x="14" y="26" font-family="Arial,sans-serif" font-size="13" font-weight="700" text-anchor="middle" fill="${INK}">${letter}</text>`);
export const CHUTE_SYMBOL = svg(`<path d="M3 13a11 10 0 0 1 22 0Z" fill="#fff" stroke="${INK}" stroke-width="2"/><path d="M4 13l10 12L24 13M14 13v12" fill="none" stroke="${INK}" stroke-width="1.6"/>`);
export const LIMIT_SYMBOL = svg(`<path d="M14 3 26 25H2Z" fill="#e4c200" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/><path d="M14 11v6M14 20.4v1.6" stroke="${INK}" stroke-width="2.4" stroke-linecap="round"/>`);

export const dataUrl = (s: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(s)}`;
