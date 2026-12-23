/**
 * One markdownlint run, as the markdownlint worker (markdownlintWorker.ts)
 * does it, with markdownlint (MIT, by David Anson) from the lang-servers
 * folder Sunday ships: the engine of VS Code's markdownlint extension. The
 * configuration comes in the request as data (markdownlintService.ts reads a
 * project's .markdownlint.json(c)); no custom rule or other project code runs.
 */
import { firstErrorLine } from './lintTypes.js';

/** One problem, as markdownlint reports it. */
export interface MarkdownlintError {
  lineNumber: number;
  ruleNames: string[];
  ruleDescription: string;
  ruleInformation: string | null;
  errorDetail: string | null;
  errorContext: string | null;
  /** [column, length], 1-based. */
  errorRange: [number, number] | null;
  fixInfo: { lineNumber?: number; editColumn?: number; deleteCount?: number; insertText?: string } | null;
}

export interface MarkdownlintRequest {
  /** markdownlint's lib/markdownlint.mjs, chosen by the main process (never the renderer). */
  lib: string;
  text: string;
  config: Record<string, unknown>;
  /** Return the text with every fix applied instead of the problems. */
  fix: boolean;
}

export type MarkdownlintResult =
  | { kind: 'linted'; errors: MarkdownlintError[] }
  | { kind: 'fixed'; text: string }
  | { kind: 'error'; error: string };

/** The part of markdownlint Sunday uses. */
export interface MarkdownlintLib {
  lintSync(options: { strings: Record<string, string>; config: Record<string, unknown> }): Record<string, MarkdownlintError[]>;
  applyFixes(input: string, errors: MarkdownlintError[]): string;
}

export async function runMarkdownlint(req: MarkdownlintRequest, deps: { load(lib: string): Promise<MarkdownlintLib> }): Promise<MarkdownlintResult> {
  try {
    const md = await deps.load(req.lib);
    const errors = md.lintSync({ strings: { doc: req.text }, config: req.config }).doc ?? [];
    if (req.fix) return { kind: 'fixed', text: md.applyFixes(req.text, errors) };
    return {
      kind: 'linted',
      errors: errors.map((e) => ({
        lineNumber: e.lineNumber,
        ruleNames: e.ruleNames,
        ruleDescription: e.ruleDescription,
        ruleInformation: e.ruleInformation ?? null,
        errorDetail: e.errorDetail ?? null,
        errorContext: e.errorContext ?? null,
        errorRange: e.errorRange ?? null,
        fixInfo: e.fixInfo ?? null,
      })),
    };
  } catch (err) {
    return { kind: 'error', error: firstErrorLine(err, 'markdownlint failed') };
  }
}
