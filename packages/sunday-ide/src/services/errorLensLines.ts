/**
 * Error Lens, the parts with no Monaco in them: which problem each line shows
 * after its end, and how. errorLens.ts draws them.
 *
 * One problem per line, the most severe (errors before warnings before
 * information; hints never), then the first on the line; its message's first
 * line, shortened. A line with more problems says how many more.
 */

/** Monaco's MarkerSeverity values (kept here so tests need no Monaco). */
export const SEVERITY_ERROR = 8;
export const SEVERITY_WARNING = 4;
export const SEVERITY_INFO = 2;

export interface LensMarker {
  severity: number;
  message: string;
  startLineNumber: number;
  startColumn: number;
  /** Who reported it ("eslint", "lsp-builtin:typescript", …): not shown. */
  owner?: string;
}

export interface LensLine {
  line: number;
  severity: 'error' | 'warning' | 'info';
  text: string;
}

/** Problems the lens leaves to their squiggle: spelling would fill every line. */
export const LENS_SKIPPED_OWNERS: readonly string[] = ['spell'];

/** Longest message shown; the full text stays in the hover. */
export const MAX_LENS_CHARS = 160;

function severityName(s: number): LensLine['severity'] | null {
  if (s >= SEVERITY_ERROR) return 'error';
  if (s >= SEVERITY_WARNING) return 'warning';
  if (s >= SEVERITY_INFO) return 'info';
  return null;
}

/** A message's first non-empty line, shortened with an ellipsis. */
export function lensText(message: string): string {
  const first = message.split(/\r?\n/).find((l) => l.trim())?.trim() ?? '';
  return first.length > MAX_LENS_CHARS ? `${first.slice(0, MAX_LENS_CHARS - 1).trimEnd()}…` : first;
}

/** What each line shows, in line order. */
export function lensLines(markers: readonly LensMarker[]): LensLine[] {
  const byLine = new Map<number, LensMarker[]>();
  for (const m of markers) {
    if (severityName(m.severity) === null || !lensText(m.message) || (m.owner && LENS_SKIPPED_OWNERS.includes(m.owner))) continue;
    const list = byLine.get(m.startLineNumber) ?? [];
    list.push(m);
    byLine.set(m.startLineNumber, list);
  }
  const out: LensLine[] = [];
  for (const [line, list] of [...byLine.entries()].sort((a, b) => a[0] - b[0])) {
    // The same message from two sources (rare) is one problem.
    const unique = list.filter((m, i) => list.findIndex((o) => o.message === m.message) === i);
    unique.sort((a, b) => b.severity - a.severity || a.startColumn - b.startColumn);
    const top = unique[0];
    const more = unique.length - 1;
    out.push({ line, severity: severityName(top.severity)!, text: more > 0 ? `${lensText(top.message)} (+${more} more)` : lensText(top.message) });
  }
  return out;
}
