/**
 * markdownlint (MIT, by David Anson), the engine of VS Code's markdownlint
 * extension, built into Sunday: its results as editor problems, and its fix
 * information as edits. Pure: no Monaco, no file access. markdownlint itself
 * runs in the main process (electron/markdownlintService.ts).
 */

import type { MarkdownlintError } from '../../electron/preload';

export type { MarkdownlintError } from '../../electron/preload';

export interface MarkdownProblem {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
  /** "MD009/no-trailing-spaces: Trailing spaces [Expected: 0 or 2; Actual: 3]" */
  message: string;
  /** The rule's short name, MD009. */
  code: string;
  /** The rule's documentation. */
  link: string | null;
  fixable: boolean;
  /** Its result's place in the list markdownlint returned (for the fix). */
  index: number;
}

export interface TextEdit {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
  text: string;
}

/** Results as problems, in line order; a result without a range covers its whole line. */
export function lintProblems(results: readonly MarkdownlintError[], lines: string[]): MarkdownProblem[] {
  return results
    .map((r, index) => {
      const line = Math.min(Math.max(r.lineNumber, 1), Math.max(lines.length, 1));
      const text = lines[line - 1] ?? '';
      const [col, len] = r.errorRange ?? [1, Math.max(text.length, 1)];
      const detail = r.errorDetail ? ` [${r.errorDetail}]` : '';
      return {
        startLineNumber: line,
        startColumn: col,
        endLineNumber: line,
        endColumn: Math.max(col + len, col + 1),
        // The rule id is the diagnostic code (shown as markdownlint(MD018)); the message
        // names the rule once more by its alias only, so the id is not said twice.
        message: `${r.ruleNames[1] ? `${r.ruleNames[1]}: ` : ''}${r.ruleDescription}${detail}`,
        code: r.ruleNames[0],
        link: r.ruleInformation,
        fixable: !!r.fixInfo,
        index,
      };
    })
    .sort((a, b) => a.startLineNumber - b.startLineNumber || a.startColumn - b.startColumn);
}

/**
 * The edit a result's fixInfo describes: insert or delete on its line, or
 * (deleteCount -1) remove the whole line. `eol` replaces "\n" in inserted text.
 */
export function fixEdit(r: MarkdownlintError, lines: string[], eol: string): TextEdit | null {
  const f = r.fixInfo;
  if (!f) return null;
  const line = f.lineNumber ?? r.lineNumber;
  if (line < 1 || line > lines.length) return null;
  if (f.deleteCount === -1) {
    if (line < lines.length) return { startLineNumber: line, startColumn: 1, endLineNumber: line + 1, endColumn: 1, text: '' };
    if (line === 1) return { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: lines[0].length + 1, text: '' };
    return { startLineNumber: line - 1, startColumn: lines[line - 2].length + 1, endLineNumber: line, endColumn: lines[line - 1].length + 1, text: '' };
  }
  const col = Math.min(Math.max(f.editColumn ?? 1, 1), lines[line - 1].length + 1);
  const del = Math.max(f.deleteCount ?? 0, 0);
  return {
    startLineNumber: line,
    startColumn: col,
    endLineNumber: line,
    endColumn: Math.min(col + del, lines[line - 1].length + 1),
    text: (f.insertText ?? '').replace(/\n/g, eol),
  };
}
