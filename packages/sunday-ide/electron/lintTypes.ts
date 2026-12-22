/**
 * What a project linter run in a worker (ESLint, Stylelint) gives the editor:
 * one shape for every linter, so the editor side (src/services/linterEditor.ts)
 * is shared.
 */

export interface LintFix {
  /** UTF-16 offsets into the text that was linted. */
  range: [number, number];
  text: string;
}

export interface LintProblem {
  ruleId: string | null;
  /** 1 = warning, 2 = error. */
  severity: 1 | 2;
  message: string;
  /** 1-based, as the linters give them. */
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  fix?: LintFix;
  suggestions?: { desc: string; fix: LintFix }[];
  /**
   * Fix All can fix it, though the problem carries no fix of its own
   * (Stylelint fixes whole files only).
   */
  fixable?: boolean;
}

export type LintResult =
  | { kind: 'linted'; problems: LintProblem[]; version: string }
  | { kind: 'fixed'; text: string; version: string }
  /** The project ignores this file. */
  | { kind: 'ignored' }
  /** No linter or no config for this file: nothing to do. */
  | { kind: 'none' }
  /** The project's linter runs code, and the folder is not allowed yet. */
  | { kind: 'needs-code'; folder: string }
  | { kind: 'error'; error: string };

export interface LintRequest {
  filePath: string;
  text: string;
  /** Return the text with every auto-fix applied instead of the problems. */
  fix: boolean;
  /** The user allowed this folder's linter to run. */
  allowCode: boolean;
}

/** The first non-empty line of an error, for the status bar. */
export function firstErrorLine(err: unknown, fallback: string): string {
  const text = String((err as Error)?.message ?? err ?? fallback);
  return text.split('\n').find((l) => l.trim())?.trim() ?? fallback;
}
