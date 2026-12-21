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
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { PrettierFormatResult } from './prettierRunner.js';
import { formatterEnv } from './ruffFormat.js';

export type { PrettierFormatResult } from './prettierRunner.js';

/** How long one format may take before the worker is stopped. */
export const PRETTIER_TIMEOUT_MS = 10_000;
/** A worker with nothing to do for this long is stopped (it starts again on demand). */
export const PRETTIER_IDLE_MS = 5 * 60_000;

function pathFor(platform: NodeJS.Platform): typeof path.posix {
  return platform === 'win32' ? path.win32 : path.posix;
}

/** True when `file` is `folder` or inside it (case-insensitive on Windows). */
export function isInside(file: string, folder: string, platform: NodeJS.Platform = process.platform): boolean {
  const p = pathFor(platform);
  const norm = (s: string): string => {
    const r = p.resolve(s);
    return platform === 'win32' ? r.toLowerCase() : r;
  };
  const f = norm(file);
  const d = norm(folder);
  if (f === d) return true;
  return f.startsWith(d.endsWith(p.sep) ? d : d + p.sep);
}

/** The allowed folders in the saved file; anything unreadable counts as none. */
export function parseAllowedFolders(text: string | null): string[] {
  if (!text) return [];
  try {
    const data = JSON.parse(text) as { folders?: unknown };
    return Array.isArray(data.folders) ? data.folders.filter((f): f is string => typeof f === 'string' && f !== '') : [];
  } catch {
    return [];
  }
}

export interface PrettierServiceOptions {
  /** dist-electron/prettier-worker.cjs. */
  workerPath: string;
  /** The bundled Prettier's entry, or null when it is missing from this build. */
  bundledPrettier: string | null;
  /** Where the allowed folders are kept (userData/prettier-allowed-folders.json). */
  allowedFile: string;
  execPath?: string;
  spawn?: (command: string, args: string[], options: { env: Record<string, string>; windowsHide: boolean; stdio: ['pipe', 'pipe', 'pipe'] }) => ChildProcess;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  idleMs?: number;
  platform?: NodeJS.Platform;
}

interface Pending {
  resolve: (r: PrettierFormatResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class PrettierService {
  private child: ChildProcess | null = null;
  private buffer = '';
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private allowed: string[];

  constructor(private readonly o: PrettierServiceOptions) {
    let saved: string | null = null;
    try {
      saved = fs.readFileSync(o.allowedFile, 'utf8');
    } catch {
      /* none saved yet */
    }
    this.allowed = parseAllowedFolders(saved);
  }

  /** The folders allowed to run code, as saved. */
  allowedFolders(): string[] {
    return [...this.allowed];
  }

  isAllowed(filePath: string): boolean {
    return this.allowed.some((folder) => isInside(filePath, folder, this.o.platform));
  }

  /** Lets this folder's Prettier setup run code from now on (and remembers it). */
  allow(folder: string): void {
    const platform = this.o.platform ?? process.platform;
    if (!this.allowed.some((f) => isInside(folder, f, platform) && isInside(f, folder, platform))) {
      this.allowed.push(pathFor(platform).resolve(folder));
    }
    this.save();
  }

  /** Forgets every allowed folder; the worker restarts so no loaded project code stays. */
  forget(): void {
    this.allowed = [];
    this.save();
    this.stopWorker('Prettier restarted');
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.o.allowedFile), { recursive: true });
      fs.writeFileSync(this.o.allowedFile, `${JSON.stringify({ folders: this.allowed }, null, 2)}\n`);
    } catch {
      /* kept in memory for this session */
    }
  }

  /** Formats `text` as the file at `filePath`. Always resolves. */
  format(filePath: string, text: string): Promise<PrettierFormatResult> {
    if (!this.o.bundledPrettier) return Promise.resolve({ kind: 'unsupported' });
    const child = this.ensureWorker();
    if (!child) return Promise.resolve({ kind: 'error', error: 'Prettier could not start' });
    const id = this.nextId++;
    const request = { id, filePath, text, bundled: this.o.bundledPrettier, allowCode: this.isAllowed(filePath) };
    return new Promise<PrettierFormatResult>((resolve) => {
      const timer = setTimeout(() => {
        // A stuck format would hold every later one: stop this worker.
        this.pending.delete(id);
        resolve({ kind: 'error', error: 'Prettier took too long to format this file' });
        this.stopWorker('Prettier took too long to format this file');
      }, this.o.timeoutMs ?? PRETTIER_TIMEOUT_MS);
      this.pending.set(id, { resolve, timer });
      this.clearIdle();
      try {
        child.stdin?.write(`${JSON.stringify(request)}\n`);
      } catch {
        this.settle(id, { kind: 'error', error: 'Prettier stopped' });
      }
    });
  }

  private settle(id: number, result: PrettierFormatResult): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    p.resolve(result);
    if (this.pending.size === 0) this.armIdle();
  }

  private ensureWorker(): ChildProcess | null {
    if (this.child) return this.child;
    const spawn = this.o.spawn ?? ((c, a, opts) => nodeSpawn(c, a, opts));
    let child: ChildProcess;
    try {
      child = spawn(this.o.execPath ?? process.execPath, [this.o.workerPath], {
        // Electron runs as plain Node; credentials and Sunday's own variables stay out.
        env: { ...formatterEnv(this.o.env ?? process.env), ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch {
      return null;
    }
    this.child = child;
    this.buffer = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => this.onData(chunk));
    child.stderr?.on('data', () => undefined); // drained, so the pipe never fills
    child.on('error', () => this.onExit(child, 'Prettier could not start'));
    child.on('exit', () => this.onExit(child, 'Prettier stopped'));
    return child;
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let nl = this.buffer.indexOf('\n');
    while (nl >= 0) {
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      nl = this.buffer.indexOf('\n');
      try {
        const msg = JSON.parse(line) as { id?: unknown; result?: PrettierFormatResult };
        if (typeof msg.id === 'number' && msg.result) this.settle(msg.id, msg.result);
      } catch {
        /* not a reply */
      }
    }
  }

  private onExit(child: ChildProcess, why: string): void {
    if (this.child !== child) return;
    this.child = null;
    this.clearIdle();
    for (const id of [...this.pending.keys()]) this.settle(id, { kind: 'error', error: why });
  }

  private stopWorker(why: string): void {
    const child = this.child;
    if (!child) return;
    this.onExit(child, why);
    try {
      child.kill();
    } catch {
      /* already gone */
    }
  }

  private armIdle(): void {
    this.clearIdle();
    if (!this.child) return;
    this.idleTimer = setTimeout(() => this.stopWorker('Prettier was idle'), this.o.idleMs ?? PRETTIER_IDLE_MS);
    this.idleTimer.unref?.();
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  dispose(): void {
    this.stopWorker('Sunday is closing');
  }
}
