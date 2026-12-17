/**
 * How a result line is shown in the Search view: leading spaces dropped,
 * and a long line cut so its first match is in view. Pure, for tests.
 */

/** Characters of context kept before a match that is far into a line. */
const CONTEXT = 20;
/** A match further in than this is brought into view. */
const FAR = 40;

export interface LineWindow {
  /** Characters dropped from the start of the line. */
  start: number;
  /** Text shown (after an ellipsis when cut). */
  text: string;
  cut: boolean;
}

export function lineWindow(line: string, firstMatch: number | null): LineWindow {
  const lead = line.length - line.trimStart().length;
  let start = lead;
  let cut = false;
  if (firstMatch !== null && firstMatch - lead > FAR) {
    start = firstMatch - CONTEXT;
    // Never split a surrogate pair (an emoji) in two.
    const code = line.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff) start -= 1;
    cut = true;
  }
  return { start, text: line.slice(start).trimEnd(), cut };
}

/** Pieces of the shown text: plain text, and each match with what replaces it. */
export type LinePiece = { text: string; match?: undefined } | { text: string; match: true; replacement?: string };

export function linePieces(win: LineWindow, matches: { start: number; end: number; replacement?: string }[]): LinePiece[] {
  const out: LinePiece[] = [];
  let at = 0;
  for (const m of matches) {
    const s = m.start - win.start;
    const e = Math.min(m.end - win.start, win.text.length);
    if (s < at || e <= s) continue; // before the window, overlapping, or past its end
    if (s > at) out.push({ text: win.text.slice(at, s) });
    out.push({ text: win.text.slice(s, e), match: true, replacement: m.replacement });
    at = e;
  }
  if (at < win.text.length) out.push({ text: win.text.slice(at) });
  return out;
}
