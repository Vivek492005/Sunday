/**
 * A project's own linter in the editor (ESLint, Stylelint), as VS Code's
 * extensions for them give: Sunday ships none of them and runs the project's
 * own (resolved from the file), in a worker process with a time limit per
 * request, so a slow config never blocks the IDE.
 *
 * A project's linter and its config are code, so nothing runs until the user
 * allows the folder, in a dialog the main process shows. The answer is kept
 * in the user's data folder, one list per linter; the linter's "Forget
 * Folders Allowed to Run …" command clears it.
 */
import type { LintResult } from './lintTypes.js';
import { FolderPermissions, WorkerClient, type SpawnWorker } from './toolWorker.js';

export interface LinterServiceOptions {
  /** dist-electron/<linter>-worker.cjs. */
  workerPath: string;
  /** Where the allowed folders are kept (userData/<linter>-allowed-folders.json). */
  allowedFile: string;
  execPath?: string;
  spawn?: SpawnWorker;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  idleMs?: number;
  platform?: NodeJS.Platform;
}

export interface LinterIdentity {
  /** "ESLint": in messages and the worker's errors. */
  name: string;
  timeoutMs: number;
  idleMs: number;
}

export class LinterService {
  private readonly worker: WorkerClient<LintResult>;
  private readonly permissions: FolderPermissions;
  private readonly name: string;

  constructor(o: LinterServiceOptions, id: LinterIdentity) {
    this.name = id.name;
    this.permissions = new FolderPermissions(o.allowedFile, o.platform);
    this.worker = new WorkerClient<LintResult>({
      name: id.name,
      workerPath: o.workerPath,
      errorResult: (error) => ({ kind: 'error', error }),
      timeoutMessage: `${id.name} took too long to check this file`,
      timeoutMs: o.timeoutMs ?? id.timeoutMs,
      idleMs: o.idleMs ?? id.idleMs,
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
    this.worker.stop(`${this.name} restarted`);
  }

  /** A new worker, so a changed config (or a file it imports) is read again. */
  restart(): void {
    this.worker.stop(`${this.name} restarted`);
  }

  /** Lints `text` as the file at `filePath` (or applies every auto-fix). Always resolves. */
  lint(filePath: string, text: string, fix: boolean): Promise<LintResult> {
    return this.worker.request({ filePath, text, fix, allowCode: this.isAllowed(filePath) });
  }

  dispose(): void {
    this.worker.dispose();
  }
}
