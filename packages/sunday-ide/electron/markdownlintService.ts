/**
 * markdownlint, as VS Code's markdownlint extension gives: Sunday's own copy
 * in a worker process (markdownlintWorker.ts), so a long file never blocks
 * the IDE. It needs no permission: the project's .markdownlint.jsonc or
 * .markdownlint.json is read here as JSON (comments allowed); a JavaScript
 * config, custom rules and `extends` are never loaded.
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripJsonc } from '../src/services/launchConfig.js';
import type { MarkdownlintResult } from './markdownlintRunner.js';
import { isInside, WorkerClient, type SpawnWorker } from './toolWorker.js';

export type { MarkdownlintResult, MarkdownlintError } from './markdownlintRunner.js';

export const MARKDOWNLINT_TIMEOUT_MS = 10_000;
export const MARKDOWNLINT_IDLE_MS = 10 * 60_000;

/** The project files Sunday reads, first found wins (data only). */
export const MARKDOWNLINT_CONFIG_FILES = ['.markdownlint.jsonc', '.markdownlint.json'];

/**
 * Sunday's own defaults, for a project without a config: every rule on except
 * MD013 (line length), since long prose lines are normal in notes.
 */
export const DEFAULT_MARKDOWNLINT_CONFIG: Readonly<Record<string, unknown>> = { default: true, MD013: false };

/**
 * The folders whose config can apply to a file, nearest first: its own
 * folder up to the workspace folder (as markdownlint-cli2 looks). A file
 * outside the workspace gets the workspace folder's config only.
 */
export function configFolders(filePath: string, root: string | undefined, platform: NodeJS.Platform = process.platform): string[] {
  if (!root) return [];
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (!isInside(filePath, root, platform)) return [root];
  const out: string[] = [];
  let d = p.dirname(filePath);
  for (;;) {
    out.push(d);
    if (!isInside(d, root, platform) || p.relative(root, d) === '') break;
    const up = p.dirname(d);
    if (up === d) break;
    d = up;
  }
  return out;
}

/**
 * The configuration for files in the first of `folders` that has one: the project's file, which replaces
 * Sunday's defaults (as in VS Code's extension), or the defaults. A file that
 * is not a JSON object is skipped. `extends` is dropped: it names other files
 * or packages, and Sunday reads only the one file.
 */
export function readMarkdownlintConfig(
  folders: readonly string[],
  readText: (file: string) => string | null,
): { config: Record<string, unknown>; source: string | null } {
  for (const folder of folders) {
    for (const name of MARKDOWNLINT_CONFIG_FILES) {
      const file = path.join(folder, name);
      const text = readText(file);
      if (text === null) continue;
      try {
        const parsed: unknown = JSON.parse(stripJsonc(text));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
        // `extends` would load another file and `$schema` is only for editors: neither reaches markdownlint.
        const config: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
        delete config.extends;
        delete config.$schema;
        return { config, source: file };
      } catch {
        continue;
      }
    }
  }
  return { config: { ...DEFAULT_MARKDOWNLINT_CONFIG }, source: null };
}

export interface MarkdownlintServiceOptions {
  /** dist-electron/markdownlint-worker.cjs. */
  workerPath: string;
  /** markdownlint's lib/markdownlint.mjs in the lang-servers folder. */
  libPath: string;
  execPath?: string;
  spawn?: SpawnWorker;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  idleMs?: number;
  readText?: (file: string) => string | null;
}

export class MarkdownlintService {
  private readonly worker: WorkerClient<MarkdownlintResult>;
  private readonly readText: (file: string) => string | null;

  constructor(private readonly o: MarkdownlintServiceOptions) {
    this.readText =
      o.readText ??
      ((file) => {
        try {
          return fs.readFileSync(file, 'utf8');
        } catch {
          return null;
        }
      });
    this.worker = new WorkerClient<MarkdownlintResult>({
      name: 'markdownlint',
      workerPath: o.workerPath,
      errorResult: (error) => ({ kind: 'error', error }),
      timeoutMessage: 'markdownlint took too long on this file',
      timeoutMs: o.timeoutMs ?? MARKDOWNLINT_TIMEOUT_MS,
      idleMs: o.idleMs ?? MARKDOWNLINT_IDLE_MS,
      execPath: o.execPath,
      spawn: o.spawn,
      env: o.env,
    });
  }

  /** Always resolves. */
  lint(text: string, filePath: string, root: string | undefined, fix: boolean): Promise<MarkdownlintResult> {
    const { config } = readMarkdownlintConfig(configFolders(filePath, root), this.readText);
    return this.worker.request({ lib: this.o.libPath, text, config, fix });
  }

  dispose(): void {
    this.worker.dispose();
  }
}
