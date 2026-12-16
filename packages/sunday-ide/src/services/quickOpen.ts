/**
 * Fuzzy matching for quick pick lists (Go to File, Change Language Mode).
 *
 * Pure and tested. A query matches when its characters appear in order in
 * the text (case-insensitive), like VS Code's Ctrl+P. Scores favour
 * consecutive runs, matches at word starts, and matches in the file name over
 * the folder path, so "uts" ranks `utils.ts` above `src/ui/tests/x.ts`.
 */

export interface PickItem {
  id: string;
  label: string;
  /** Shown dimmed after the label (a folder path, a language id). */
  detail?: string;
}

const WORD_START = /[\\/_\-. ]/;

/** Subsequence score of `query` in `text`; null when it does not match. */
export function scoreMatch(query: string, text: string): number | null {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 0;
  let score = 0;
  let ti = 0;
  let run = 0;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    if (ch === ' ') continue;
    let found = -1;
    for (let k = ti; k < t.length; k++) {
      if (t[k] === ch) {
        found = k;
        break;
      }
    }
    if (found < 0) return null;
    run = found === ti && qi > 0 ? run + 1 : 1;
    // Consecutive characters grow in value; a word start only helps a new run.
    score += 1 + (run - 1) * 4;
    if (run === 1 && (found === 0 || WORD_START.test(text[found - 1]))) score += 3;
    if (text[found] === query[qi]) score += 0.5; // exact case
    ti = found + 1;
  }
  // Shorter texts win ties: "app.ts" before "application-settings.ts".
  return score - t.length * 0.01;
}

/** Items matching `query`, best first. Label matches count double. */
export function filterPicks(query: string, items: readonly PickItem[], limit = 60): PickItem[] {
  const q = query.trim();
  if (!q) return items.slice(0, limit);
  const scored: { item: PickItem; score: number }[] = [];
  for (const item of items) {
    const inLabel = scoreMatch(q, item.label);
    const inFull = scoreMatch(q, item.detail ? `${item.detail}/${item.label}` : item.label);
    const best = Math.max(inLabel === null ? -Infinity : inLabel * 2, inFull === null ? -Infinity : inFull);
    if (best > -Infinity) scored.push({ item, score: best });
  }
  scored.sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label));
  return scored.slice(0, limit).map((s) => s.item);
}

/** Workspace files as pick items: label = file name, detail = folder relative to the root. */
export function filesToPicks(root: string, files: readonly string[]): PickItem[] {
  const norm = (p: string) => p.replace(/\\/g, '/');
  const base = norm(root).replace(/\/+$/, '');
  return files.map((full) => {
    const f = norm(full);
    const rel = f.toLowerCase().startsWith(base.toLowerCase() + '/') ? f.slice(base.length + 1) : f;
    const slash = rel.lastIndexOf('/');
    return { id: full, label: slash >= 0 ? rel.slice(slash + 1) : rel, detail: slash >= 0 ? rel.slice(0, slash) : undefined };
  });
}
