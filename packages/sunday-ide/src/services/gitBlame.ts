/**
 * Git blame for the editor: the words shown for a line ("Alice, 3 days ago"),
 * its tooltip, and a small cache so moving the cursor does not run git again.
 * Blame runs on the text being edited (electron/gitHistory.ts), so unsaved
 * edits keep the line numbers right; it is fetched again after edits settle.
 */
import type * as Monaco from 'monaco-editor';
import type { BlameLine, Revision } from '../../electron/preload';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function ago(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? '' : 's'} ago`;
}

/** How long ago `thenSec` (seconds since the epoch) was, as VS Code words it. */
export function relativeTime(thenSec: number, nowMs: number): string {
  const s = Math.max(0, Math.floor(nowMs / 1000) - thenSec);
  if (s < MINUTE) return 'just now';
  if (s < HOUR) return ago(Math.floor(s / MINUTE), 'minute');
  if (s < DAY) return ago(Math.floor(s / HOUR), 'hour');
  if (s < 2 * DAY) return 'yesterday';
  if (s < 30 * DAY) return ago(Math.floor(s / DAY), 'day');
  if (s < 365 * DAY) return ago(Math.floor(s / (30 * DAY)), 'month');
  return ago(Math.floor(s / (365 * DAY)), 'year');
}

/** The short words for a line: who changed it and when. */
export function blameLabel(line: BlameLine, nowMs: number): string {
  if (line.uncommitted) return 'You, not committed yet';
  return `${line.author || 'Unknown'}, ${relativeTime(line.authorTime, nowMs)}`;
}

/** The longer text for a tooltip: the commit, its author and date, and its summary. */
export function blameTooltip(line: BlameLine, nowMs: number): string {
  if (line.uncommitted) return 'This line has changes that are not committed yet.';
  const date = new Date(line.authorTime * 1000).toISOString().slice(0, 10);
  const who = line.authorMail ? `${line.author} <${line.authorMail}>` : line.author;
  return `${line.summary}\n${who}, ${date} (${relativeTime(line.authorTime, nowMs)})\nCommit ${line.sha.slice(0, 8)}: click to see what it changed in this file`;
}

/** Inline text after a line's end (the optional editor decoration). */
export function blameInline(line: BlameLine, nowMs: number): string {
  return line.uncommitted ? 'You, not committed yet' : `${blameLabel(line, nowMs)} • ${line.summary}`;
}

/**
 * The file before and after the commit that last changed a line, for "what
 * did this commit change here". Before is the previous commit that touched the
 * file (blame's "previous"), or nothing when this commit added the file.
 */
export function revisionsForLine(line: BlameLine): { before: Revision | null; after: Revision } {
  return { before: line.previous ? { sha: line.previous.sha, path: line.previous.path } : null, after: { sha: line.sha, path: line.path } };
}

/** The title of the diff that shows a line's commit. */
export function commitDiffLabel(line: BlameLine): string {
  return `${line.sha.slice(0, 8)} · ${line.summary}`;
}

/** The decoration for `line` (1-based), or none when blame has nothing for it. */
export function blameDecorationFor(
  lines: BlameLine[] | null | undefined,
  line: number,
  lineMaxColumn: number,
  nowMs: number,
): Monaco.editor.IModelDeltaDecoration[] {
  const info = lines?.[line - 1];
  if (!info) return [];
  return [
    {
      range: { startLineNumber: line, startColumn: lineMaxColumn, endLineNumber: line, endColumn: lineMaxColumn },
      options: { after: { content: blameInline(info, nowMs), inlineClassName: 'sunday-blame-inline' }, showIfCollapsed: true },
    },
  ];
}

export type BlameFetch = (filePath: string, contents: string) => Promise<{ ok: true; lines: BlameLine[] } | { ok: false; reason: string; error: string }>;

/**
 * Remembers the last blame of each file by the editor's version of its text,
 * and shares one request between callers that ask for the same version.
 */
export class BlameCache {
  private readonly done = new Map<string, { version: number; lines: BlameLine[] | null }>();
  private readonly pending = new Map<string, { version: number; promise: Promise<BlameLine[] | null> }>();

  constructor(private readonly fetch: BlameFetch) {}

  /** Cached lines for this version, or undefined when not fetched yet. */
  peek(filePath: string, version: number): BlameLine[] | null | undefined {
    const hit = this.done.get(filePath);
    return hit && hit.version === version ? hit.lines : undefined;
  }

  /** Lines for this version (null when git has none: untracked, no repository, an error). */
  get(filePath: string, version: number, contents: string): Promise<BlameLine[] | null> {
    const hit = this.peek(filePath, version);
    if (hit !== undefined) return Promise.resolve(hit);
    const inFlight = this.pending.get(filePath);
    if (inFlight && inFlight.version === version) return inFlight.promise;
    const promise = this.fetch(filePath, contents)
      .then((r) => (r.ok ? r.lines : null), () => null)
      .then((lines) => {
        const current = this.pending.get(filePath);
        if (current && current.version === version) this.pending.delete(filePath);
        this.done.set(filePath, { version, lines });
        return lines;
      });
    this.pending.set(filePath, { version, promise });
    return promise;
  }

  forget(filePath: string): void {
    this.done.delete(filePath);
    this.pending.delete(filePath);
  }

  /** After a commit (or anything else that moves HEAD): every answer may be out of date. */
  clear(): void {
    this.done.clear();
    this.pending.clear();
  }
}
