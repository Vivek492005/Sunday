/**
 * ESLint in the editor, the parts with no Monaco in them that are ESLint's
 * own: the languages it checks and the comment that turns a rule off for one
 * line. What every project linter shares is in lintProblems.ts.
 */
import type { EslintProblem } from '../../electron/preload';
import { lintStatusView, problemMarker as lintProblemMarker, type LintMarker, type LintStatus } from './lintProblems';

export { MARKER_ERROR, MARKER_WARNING, minimalEdit, problemForMarker, statusFromResult } from './lintProblems';
export type EslintStatus = LintStatus;
export type EslintMarker = LintMarker;

/** Monaco language ids ESLint checks (.jsx and .tsx open as javascript and typescript). */
export const ESLINT_LANGUAGES = ['javascript', 'typescript', 'vue', 'svelte'] as const;

/** Languages where `// eslint-disable-next-line` is valid on any line. */
export const LINE_COMMENT_LANGUAGES = ['javascript', 'typescript'];

/** A problem as a Monaco marker, from ESLint. */
export function problemMarker(p: EslintProblem): LintMarker {
  return lintProblemMarker(p, 'eslint');
}

/** The comment line that turns `ruleId` off for the line below it, with that line's indent. */
export function disableNextLineComment(lineText: string, ruleId: string): string {
  const indent = /^\s*/.exec(lineText)?.[0] ?? '';
  return `${indent}// eslint-disable-next-line ${ruleId}`;
}

export function eslintStatusView(s: EslintStatus): { label: string; title: string } | null {
  return lintStatusView('ESLint', s);
}
