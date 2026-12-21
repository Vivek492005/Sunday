/**
 * ESLint in the editor, the parts with no Monaco in them: problems as
 * markers, the status shown in the status bar, and the comment that turns a
 * rule off for one line. eslintEditor.ts wires them into Monaco.
 */
import type { EslintProblem, EslintResult } from '../../electron/preload';

/** Monaco language ids ESLint checks (.jsx and .tsx open as javascript and typescript). */
export const ESLINT_LANGUAGES = ['javascript', 'typescript', 'vue', 'svelte'] as const;

/** Languages where `// eslint-disable-next-line` is valid on any line. */
export const LINE_COMMENT_LANGUAGES = ['javascript', 'typescript'];

/** Monaco's MarkerSeverity values (kept here so tests need no Monaco). */
export const MARKER_ERROR = 8;
export const MARKER_WARNING = 4;

export interface EslintMarker {
  severity: number;
  message: string;
  source: 'eslint';
  code?: string;
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

/** A problem as a Monaco marker (ESLint's lines and columns are 1-based too). */
export function problemMarker(p: EslintProblem): EslintMarker {
  const endLine = p.endLine ?? p.line;
  return {
    severity: p.severity === 2 ? MARKER_ERROR : MARKER_WARNING,
    message: p.message,
    source: 'eslint',
    ...(p.ruleId ? { code: p.ruleId } : {}),
    startLineNumber: p.line,
    startColumn: p.column,
    endLineNumber: endLine,
    endColumn: p.endLine ? (p.endColumn ?? p.column) : p.column,
  };
}

/** The problem a marker from problemMarker came from (Monaco hands code actions only the marker). */
export function problemForMarker(
  problems: readonly EslintProblem[],
  m: { startLineNumber: number; startColumn: number; message: string; code?: string | { value: string } },
): EslintProblem | undefined {
  const code = typeof m.code === 'string' ? m.code : m.code?.value;
  return problems.find(
    (p) => p.line === m.startLineNumber && p.column === m.startColumn && p.message === m.message && (p.ruleId ?? undefined) === (code || undefined),
  );
}

/** The comment line that turns `ruleId` off for the line below it, with that line's indent. */
export function disableNextLineComment(lineText: string, ruleId: string): string {
  const indent = /^\s*/.exec(lineText)?.[0] ?? '';
  return `${indent}// eslint-disable-next-line ${ruleId}`;
}

export type EslintStatus =
  /** Not a file ESLint checks, or ESLint is turned off. */
  | { state: 'none' }
  | { state: 'ok'; version: string }
  | { state: 'ignored' }
  | { state: 'needs-allow'; folder: string }
  | { state: 'error'; error: string };

export function statusFromResult(r: EslintResult): EslintStatus {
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
 * project's ESLint, or see why it failed). Checked files say so through
 * their problems.
 */
export function eslintStatusView(s: EslintStatus): { label: string; title: string } | null {
  if (s.state === 'needs-allow') {
    return {
      label: 'ESLint: allow?',
      title: `This project uses ESLint, which runs its own code. Click to decide whether ${s.folder} may run it.`,
    };
  }
  if (s.state === 'error') return { label: 'ESLint', title: `ESLint could not check this file: ${s.error}. Click to restart ESLint.` };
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
