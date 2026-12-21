/**
 * Built-in Prettier for Format Document and format-on-save (JavaScript,
 * TypeScript, CSS, HTML, JSON, Markdown, YAML and more), as VS Code's
 * Prettier extension gives, with nothing to install.
 *
 * Sunday ships Prettier in resources/lang-servers (scripts/fetch-lang-servers.mjs).
 * It runs in a worker process (prettierWorker.ts), so a slow file never
 * blocks the IDE: each request has a time limit, after which the worker is
 * stopped and the next request starts a fresh one.
 *
 * Project code runs only with permission. A project whose Prettier setup
 * runs code (a script config, a shared config package, plugins) gets a
 * one-time question per folder; the answer is kept in the user's data folder
 * and "Prettier: Forget Folders Allowed to Run Code" clears it.
 */
import type { PrettierFormatResult } from './prettierRunner.js';
import { FolderPermissions, WorkerClient, type SpawnWorker } from './toolWorker.js';

export type { PrettierFormatResult } from './prettierRunner.js';
export { isInside, parseAllowedFolders } from './toolWorker.js';

/** How long one format may take before the worker is stopped. */
export const PRETTIER_TIMEOUT_MS = 10_000;
/** A worker with nothing to do for this long is stopped (it starts again on demand). */
export const PRETTIER_IDLE_MS = 5 * 60_000;

export interface PrettierServiceOptions {
  /** dist-electron/prettier-worker.cjs. */
  workerPath: string;
  /** The bundled Prettier's entry, or null when it is missing from this build. */
  bundledPrettier: string | null;
  /** Where the allowed folders are kept (userData/prettier-allowed-folders.json). */
  allowedFile: string;
  execPath?: string;
  spawn?: SpawnWorker;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  idleMs?: number;
  platform?: NodeJS.Platform;
}

export class PrettierService {
  private readonly worker: WorkerClient<PrettierFormatResult>;
  private readonly permissions: FolderPermissions;

  constructor(private readonly o: PrettierServiceOptions) {
    this.permissions = new FolderPermissions(o.allowedFile, o.platform);
    this.worker = new WorkerClient<PrettierFormatResult>({
      name: 'Prettier',
      workerPath: o.workerPath,
      errorResult: (error) => ({ kind: 'error', error }),
      timeoutMessage: 'Prettier took too long to format this file',
      timeoutMs: o.timeoutMs ?? PRETTIER_TIMEOUT_MS,
      idleMs: o.idleMs ?? PRETTIER_IDLE_MS,
      execPath: o.execPath,
      spawn: o.spawn,
      env: o.env,
    });
  }

  /** The folders allowed to run code, as saved. */
  allowedFolders(): string[] {
    return this.permissions.list();
  }

  isAllowed(filePath: string): boolean {
    return this.permissions.isAllowed(filePath);
  }

  /** Lets this folder's Prettier setup run code from now on (and remembers it). */
  allow(folder: string): void {
    this.permissions.allow(folder);
  }

  /** Forgets every allowed folder; the worker restarts so no loaded project code stays. */
  forget(): void {
    this.permissions.forget();
    this.worker.stop('Prettier restarted');
  }

  /** Formats `text` as the file at `filePath`. Always resolves. */
  format(filePath: string, text: string): Promise<PrettierFormatResult> {
    if (!this.o.bundledPrettier) return Promise.resolve({ kind: 'unsupported' });
    return this.worker.request({ filePath, text, bundled: this.o.bundledPrettier, allowCode: this.isAllowed(filePath) });
  }

  dispose(): void {
    this.worker.dispose();
  }
}
