/**
 * ESLint in the editor (problems as you type, quick fixes, Fix all), as VS
 * Code's ESLint extension gives. Sunday ships no ESLint: it runs the
 * project's own (resolved from the file), in a worker process
 * (eslintWorker.ts) with a time limit per request, so a slow config never
 * blocks the IDE.
 *
 * A project's ESLint and its config are code, so nothing runs until the user
 * allows the folder, in a dialog the main process shows. The answer is kept
 * in the user's data folder; "ESLint: Forget Folders Allowed to Run ESLint"
 * clears it.
 */
import type { EslintResult } from './eslintRunner.js';
import { FolderPermissions, WorkerClient, type SpawnWorker } from './toolWorker.js';

export type { EslintResult } from './eslintRunner.js';

/** How long one lint may take (a first lint loads the config and its plugins). */
export const ESLINT_TIMEOUT_MS = 20_000;
/** A worker with nothing to do for this long is stopped (it starts again on demand). */
export const ESLINT_IDLE_MS = 10 * 60_000;

export interface EslintServiceOptions {
  /** dist-electron/eslint-worker.cjs. */
  workerPath: string;
  /** Where the allowed folders are kept (userData/eslint-allowed-folders.json). */
  allowedFile: string;
  execPath?: string;
  spawn?: SpawnWorker;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  idleMs?: number;
  platform?: NodeJS.Platform;
}

export class EslintService {
  private readonly worker: WorkerClient<EslintResult>;
  private readonly permissions: FolderPermissions;

  constructor(o: EslintServiceOptions) {
    this.permissions = new FolderPermissions(o.allowedFile, o.platform);
    this.worker = new WorkerClient<EslintResult>({
      name: 'ESLint',
      workerPath: o.workerPath,
      errorResult: (error) => ({ kind: 'error', error }),
      timeoutMessage: 'ESLint took too long to check this file',
      timeoutMs: o.timeoutMs ?? ESLINT_TIMEOUT_MS,
      idleMs: o.idleMs ?? ESLINT_IDLE_MS,
      execPath: o.execPath,
      spawn: o.spawn,
      env: o.env,
    });
  }

  allowedFolders(): string[] {
    return this.permissions.list();
  }

  isAllowed(filePath: string): boolean {
    return this.permissions.isAllowed(filePath);
  }

  allow(folder: string): void {
    this.permissions.allow(folder);
  }

  /** Forgets every allowed folder; the worker restarts so no loaded project code stays. */
  forget(): void {
    this.permissions.forget();
    this.worker.stop('ESLint restarted');
  }

  /** A new worker, so a changed config (or a file it imports) is read again. */
  restart(): void {
    this.worker.stop('ESLint restarted');
  }

  /** Lints `text` as the file at `filePath` (or applies every auto-fix). Always resolves. */
  lint(filePath: string, text: string, fix: boolean): Promise<EslintResult> {
    return this.worker.request({ filePath, text, fix, allowCode: this.isAllowed(filePath) });
  }

  dispose(): void {
    this.worker.dispose();
  }
}
