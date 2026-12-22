/**
 * A project linter in the editor, the parts with no Monaco in them: problems
 * as markers, the status shown in the status bar, and the smallest edit for
 * Fix All. Shared by ESLint and Stylelint; linterEditor.ts wires them into
 * Monaco.
 */
import type { LintProblem, LintResult } from '../../electron/preload';

/** Monaco's MarkerSeverity values (kept here so tests need no Monaco). */
export const MARKER_ERROR = 8;
export const MARKER_WARNING = 4;

export interface LintMarker {
  severity: number;
  message: string;
  /** The linter's id ("eslint"): code actions find their own markers by it. */
  source: string;
  code?: string;
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

/** A problem as a Monaco marker (the linters' lines and columns are 1-based too). */
export function problemMarker(p: LintProblem, source: string): LintMarker {
  const endLine = p.endLine ?? p.line;
  return {
    severity: p.severity === 2 ? MARKER_ERROR : MARKER_WARNING,
    message: p.message,
    source,
    ...(p.ruleId ? { code: p.ruleId } : {}),
    startLineNumber: p.line,
    startColumn: p.column,
    endLineNumber: endLine,
    endColumn: p.endLine ? (p.endColumn ?? p.column) : p.column,
  };
}

/** The problem a marker from problemMarker came from (Monaco hands code actions only the marker). */
export function problemForMarker(
  problems: readonly LintProblem[],
  m: { startLineNumber: number; startColumn: number; message: string; code?: string | { value: string } },
): LintProblem | undefined {
  const code = typeof m.code === 'string' ? m.code : m.code?.value;
  return problems.find(
    (p) => p.line === m.startLineNumber && p.column === m.startColumn && p.message === m.message && (p.ruleId ?? undefined) === (code || undefined),
  );
}

export type LintStatus =
  /** Not a file the linter checks, or the linter is turned off. */
  | { state: 'none' }
  | { state: 'ok'; version: string }
  | { state: 'ignored' }
  | { state: 'needs-allow'; folder: string }
  | { state: 'error'; error: string };

export function statusFromResult(r: LintResult): LintStatus {
  switch (r.kind) {
    case 'linted':
    case 'fixed':
      return { state: 'ok', version: r.version };
    case 'ignored':
      return { state: 'ignored' };
    case 'needs-code':
      return { state: 'needs-allow', folder: r.folder };
    case 'error':
      return { state: 'error', error: r.error };
    default:
      return { state: 'none' };
  }
}

/**
 * The status bar item: shown only when the user can act on it (allow the
 * project's linter, or see why it failed). Checked files say so through
 * their problems.
 */
export function lintStatusView(name: string, s: LintStatus): { label: string; title: string } | null {
  if (s.state === 'needs-allow') {
    return {
      label: `${name}: allow?`,
      title: `This project uses ${name}, which runs its own code. Click to decide whether ${s.folder} may run it.`,
    };
  }
  if (s.state === 'error') return { label: name, title: `${name} could not check this file: ${s.error}. Click to restart ${name}.` };
  return null;
}

/**
 * The one edit that turns `before` into `after`, kept to the part between
 * their common start and end, so Fix All leaves the cursor and the rest of
 * the file alone. Offsets are into `before`.
 */
export function minimalEdit(before: string, after: string): { start: number; end: number; text: string } | null {
  if (before === after) return null;
  let start = 0;
  const max = Math.min(before.length, after.length);
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let tail = 0;
  while (tail < max - start && before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)) tail++;
  return { start, end: before.length - tail, text: after.slice(start, after.length - tail) };
}
