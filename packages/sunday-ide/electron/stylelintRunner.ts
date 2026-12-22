/**
 * One Stylelint request (lint or fix), as the Stylelint worker
 * (stylelintWorker.ts) runs it. Kept apart from the worker's stdin loop so
 * tests can drive it with a real Stylelint.
 *
 * Stylelint is the project's own (Node resolution from the file), as VS Code's
 * Stylelint extension does: Sunday ships no Stylelint. Stylelint, its shared
 * configs and plugins are the project's code, so without the user's
 * permission for the folder (`allowCode`) the request stops before anything is
 * imported.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { firstErrorLine, type LintProblem, type LintRequest, type LintResult } from './lintTypes.js';

/** Where Stylelint looks for its config (besides a "stylelint" key in package.json). */
export const STYLELINT_CONFIG_FILES = [
  '.stylelintrc',
  '.stylelintrc.cjs',
  '.stylelintrc.mjs',
  '.stylelintrc.js',
  '.stylelintrc.ts',
  '.stylelintrc.json',
  '.stylelintrc.yaml',
  '.stylelintrc.yml',
  'stylelint.config.cjs',
  'stylelint.config.mjs',
  'stylelint.config.js',
  'stylelint.config.ts',
];

/** The part of Stylelint's report Sunday uses (Stylelint 15 and later). */
export interface StylelintReport {
  /** The fixed text, when `code` and `fix` were given (16 and later). */
  code?: string;
  /** The same in Stylelint 15. */
  output?: string;
  results: {
    ignored?: boolean;
    warnings: { line: number; column: number; endLine?: number; endColumn?: number; rule: string; severity: string; text: string }[];
    invalidOptionWarnings?: { text: string }[];
  }[];
  ruleMetadata?: Record<string, { fixable?: boolean } | undefined>;
}
export interface StylelintApi {
  lint(options: Record<string, unknown>): Promise<StylelintReport>;
}

export interface StylelintRunDeps {
  load(modulePath: string): Promise<StylelintApi>;
  exists(file: string): boolean;
  /** A file's text, or null when it cannot be read. */
  readText(file: string): string | null;
  /** The project's Stylelint entry from a file (Node resolution), or null. */
  resolveProjectStylelint?(fromFile: string): string | null;
}

function hasPackageConfig(dir: string, deps: Pick<StylelintRunDeps, 'readText'>): boolean {
  const text = deps.readText(path.join(dir, 'package.json'));
  if (text === null) return false;
  try {
    const pkg = JSON.parse(text) as unknown;
    return typeof pkg === 'object' && pkg !== null && 'stylelint' in pkg;
  } catch {
    return false;
  }
}

type ConfigLookup = Pick<StylelintRunDeps, 'exists' | 'readText'>;

/** The nearest folder at or above the file's that holds a Stylelint config. */
export function findConfigFolder(filePath: string, deps: ConfigLookup): string | null {
  let dir = path.dirname(filePath);
  for (;;) {
    if (STYLELINT_CONFIG_FILES.some((name) => deps.exists(path.join(dir, name))) || hasPackageConfig(dir, deps)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Configs Node imports (and then keeps): the ones a worker must be restarted for. */
const SCRIPT_CONFIG = /\.[cm]?[jt]s$/;

/**
 * The folder of a file's Stylelint config, and the modification times of its
 * script configs: a change means a new worker (linterService.ts). JSON and
 * YAML configs are read on every check anyway.
 */
export function stylelintConfigStamp(
  filePath: string,
  deps: ConfigLookup & { mtime(file: string): number | null },
): { folder: string; stamp: string } | null {
  const folder = findConfigFolder(filePath, deps);
  if (!folder) return null;
  const stamp = STYLELINT_CONFIG_FILES.filter((n) => SCRIPT_CONFIG.test(n))
    .map((n) => deps.mtime(path.join(folder, n)) ?? '-')
    .join('|');
  return { folder, stamp };
}

export function resolveProjectStylelint(fromFile: string): string | null {
  try {
    return createRequire(fromFile).resolve('stylelint');
  } catch {
    return null;
  }
}

/** The version of the Stylelint package an entry file belongs to ('' when not found). */
export function stylelintVersion(entry: string, deps: StylelintRunDeps): string {
  let dir = path.dirname(entry);
  for (;;) {
    const text = deps.readText(path.join(dir, 'package.json'));
    if (text !== null) {
      try {
        const pkg = JSON.parse(text) as { name?: string; version?: string };
        if (pkg.name === 'stylelint') return pkg.version ?? '';
      } catch {
        // not this one
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return '';
    dir = parent;
  }
}

/** Stylelint ends each message with " (rule-name)"; the marker shows the rule already. */
export function messageWithoutRule(text: string, rule: string): string {
  const suffix = ` (${rule})`;
  return text.endsWith(suffix) ? text.slice(0, -suffix.length) : text;
}

export async function runStylelint(req: LintRequest, deps: StylelintRunDeps): Promise<LintResult> {
  const folder = findConfigFolder(req.filePath, deps);
  if (!folder) return { kind: 'none' };
  const entry = (deps.resolveProjectStylelint ?? resolveProjectStylelint)(req.filePath);
  if (!entry) return { kind: 'none' };
  if (!req.allowCode) return { kind: 'needs-code', folder };
  try {
    const stylelint = await deps.load(entry);
    const version = stylelintVersion(entry, deps);
    const report = await stylelint.lint({ code: req.text, codeFilename: req.filePath, cwd: folder, fix: req.fix, allowEmptyInput: true });
    const [result] = report.results;
    if (!result || result.ignored) return { kind: 'ignored' };
    if (req.fix) return { kind: 'fixed', text: report.code ?? report.output ?? req.text, version };
    const problems: LintProblem[] = (result.invalidOptionWarnings ?? []).map((w) => ({
      ruleId: null,
      severity: 2,
      message: `Stylelint config: ${w.text}`,
      line: 1,
      column: 1,
    }));
    for (const w of result.warnings) {
      // A parse error is reported as rule "CssSyntaxError": no comment turns it off.
      const ruleId = w.rule && w.rule !== 'CssSyntaxError' ? w.rule : null;
      problems.push({
        ruleId,
        severity: w.severity === 'error' ? 2 : 1,
        message: messageWithoutRule(w.text, w.rule),
        line: w.line || 1,
        column: w.column || 1,
        ...(w.endLine ? { endLine: w.endLine, endColumn: w.endColumn } : {}),
        ...(ruleId && report.ruleMetadata?.[ruleId]?.fixable ? { fixable: true } : {}),
      });
    }
    return { kind: 'linted', version, problems };
  } catch (err) {
    return { kind: 'error', error: firstErrorLine(err, 'Stylelint failed') };
  }
}
