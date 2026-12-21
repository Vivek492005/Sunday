/**
 * One ESLint request (lint or fix), as the ESLint worker (eslintWorker.ts)
 * runs it. Kept apart from the worker's stdin loop so tests can drive it with
 * a real ESLint.
 *
 * ESLint is the project's own (Node resolution from the file), as VS Code's
 * ESLint extension does: Sunday ships no ESLint. Its config is a script
 * (eslint.config.js) or loads plugins, so ESLint always runs project code:
 * without the user's permission for the folder (`allowCode`) the request stops
 * before anything is imported.
 */
import { createRequire } from 'node:module';
import path from 'node:path';

/** Flat configs (ESLint 9+, and 8.57 with the flag) and the older eslintrc files. */
export const ESLINT_CONFIG_FILES = [
  'eslint.config.js',
  'eslint.config.mjs',
  'eslint.config.cjs',
  'eslint.config.ts',
  'eslint.config.mts',
  'eslint.config.cts',
  '.eslintrc.js',
  '.eslintrc.cjs',
  '.eslintrc.yaml',
  '.eslintrc.yml',
  '.eslintrc.json',
  '.eslintrc',
];

export interface EslintFix {
  /** UTF-16 offsets into the text that was linted. */
  range: [number, number];
  text: string;
}

export interface EslintProblem {
  ruleId: string | null;
  /** 1 = warning, 2 = error. */
  severity: 1 | 2;
  message: string;
  /** 1-based, as ESLint gives them. */
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  fix?: EslintFix;
  suggestions?: { desc: string; fix: EslintFix }[];
}

export type EslintResult =
  | { kind: 'linted'; problems: EslintProblem[]; version: string }
  | { kind: 'fixed'; text: string; version: string }
  /** The project ignores this file. */
  | { kind: 'ignored' }
  /** No ESLint or no ESLint config for this file: nothing to do. */
  | { kind: 'none' }
  /** The project's ESLint runs code, and the folder is not allowed yet. */
  | { kind: 'needs-code'; folder: string }
  | { kind: 'error'; error: string };

export interface EslintRequest {
  filePath: string;
  text: string;
  /** Return the text with every auto-fix applied instead of the problems. */
  fix: boolean;
  /** The user allowed this folder's ESLint to run. */
  allowCode: boolean;
}

/** The part of ESLint's API Sunday uses (ESLint 8.57 and later). */
export interface EslintInstance {
  lintText(
    text: string,
    options: { filePath: string; warnIgnored?: boolean },
  ): Promise<{ messages: EslintProblem[]; output?: string; fatalErrorCount?: number }[]>;
}
export interface EslintModule {
  loadESLint?(options: { cwd: string }): Promise<new (options: Record<string, unknown>) => EslintInstance>;
  ESLint?: (new (options: Record<string, unknown>) => EslintInstance) & { version?: string };
}

export interface EslintRunDeps {
  load(modulePath: string): Promise<EslintModule>;
  exists(file: string): boolean;
  /** The project's ESLint entry from a file (Node resolution), or null. */
  resolveProjectEslint?(fromFile: string): string | null;
  /**
   * ESLint instances kept between requests (ESLint caches the config it
   * loaded), and what tells when a folder's config changed (its config files'
   * modification times): a changed stamp makes a new instance.
   */
  cache?: Map<string, { stamp: string; eslint: EslintInstance }>;
  stamp?(folder: string): string;
}

/** The nearest folder at or above the file's that holds an ESLint config. */
export function findConfigFolder(filePath: string, exists: (file: string) => boolean): string | null {
  let dir = path.dirname(filePath);
  for (;;) {
    if (ESLINT_CONFIG_FILES.some((name) => exists(path.join(dir, name)))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function resolveProjectEslint(fromFile: string): string | null {
  try {
    return createRequire(fromFile).resolve('eslint');
  } catch {
    return null;
  }
}

function firstLine(err: unknown): string {
  const text = String((err as Error)?.message ?? err ?? 'ESLint failed');
  return text.split('\n').find((l) => l.trim())?.trim() ?? 'ESLint failed';
}

export async function runEslint(req: EslintRequest, deps: EslintRunDeps): Promise<EslintResult> {
  const folder = findConfigFolder(req.filePath, deps.exists);
  if (!folder) return { kind: 'none' };
  const entry = (deps.resolveProjectEslint ?? resolveProjectEslint)(req.filePath);
  if (!entry) return { kind: 'none' };
  if (!req.allowCode) return { kind: 'needs-code', folder };
  try {
    const mod = await deps.load(entry);
    const Eslint = mod.loadESLint ? await mod.loadESLint({ cwd: folder }) : mod.ESLint;
    if (!Eslint) return { kind: 'error', error: 'this ESLint is too old for Sunday (8.57 or later is needed)' };
    const version = (Eslint as { version?: string }).version ?? mod.ESLint?.version ?? '';
    const key = `${entry}\n${folder}\n${req.fix ? 'fix' : 'lint'}`;
    const stamp = deps.stamp?.(folder) ?? '';
    let kept = deps.cache?.get(key);
    if (!kept || kept.stamp !== stamp) {
      kept = { stamp, eslint: new Eslint({ cwd: folder, fix: req.fix }) };
      deps.cache?.set(key, kept);
    }
    const eslint = kept.eslint;
    const [result] = await eslint.lintText(req.text, { filePath: req.filePath, warnIgnored: false });
    // With warnIgnored off, a file the config ignores gives no result at all.
    if (!result) return { kind: 'ignored' };
    if (req.fix) return { kind: 'fixed', text: result.output ?? req.text, version };
    return {
      kind: 'linted',
      version,
      problems: result.messages.map((m) => ({
        ruleId: m.ruleId ?? null,
        severity: m.severity === 2 ? 2 : 1,
        message: m.message,
        line: m.line || 1,
        column: m.column || 1,
        ...(m.endLine ? { endLine: m.endLine, endColumn: m.endColumn } : {}),
        ...(m.fix ? { fix: { range: m.fix.range, text: m.fix.text } } : {}),
        ...(m.suggestions?.length ? { suggestions: m.suggestions.map((s) => ({ desc: s.desc, fix: { range: s.fix.range, text: s.fix.text } })) } : {}),
      })),
    };
  } catch (err) {
    return { kind: 'error', error: firstLine(err) };
  }
}
