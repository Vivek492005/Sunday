/**
 * What Sunday's project tools (Prettier, ESLint) share in the main process:
 *
 * - A worker process on Electron's own Node (ELECTRON_RUN_AS_NODE=1), started
 *   on the first request and kept for the next ones. One JSON request per
 *   stdin line, one JSON reply per stdout line, matched by id. Each request has
 *   a time limit, after which the worker is stopped (the next request starts a
 *   fresh one), so the IDE never waits on a stuck tool. An idle worker stops.
 * - The folders whose own code the user allowed the tool to run, kept in a
 *   JSON file in the user's data folder.
 */
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { formatterEnv } from './ruffFormat.js';

export function pathFor(platform: NodeJS.Platform): typeof path.posix {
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

/** Folders whose own code a tool may run, as the user allowed them. */
export class FolderPermissions {
  private folders: string[];

  constructor(
    private readonly file: string,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {
    let saved: string | null = null;
    try {
      saved = fs.readFileSync(file, 'utf8');
    } catch {
      /* none saved yet */
    }
    this.folders = parseAllowedFolders(saved);
  }

  list(): string[] {
    return [...this.folders];
  }

  isAllowed(filePath: string): boolean {
    return this.folders.some((folder) => isInside(filePath, folder, this.platform));
  }

  allow(folder: string): void {
    const p = this.platform;
    if (!this.folders.some((f) => isInside(folder, f, p) && isInside(f, folder, p))) {
      this.folders.push(pathFor(p).resolve(folder));
    }
    this.save();
  }

  forget(): void {
    this.folders = [];
    this.save();
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, `${JSON.stringify({ folders: this.folders }, null, 2)}\n`);
    } catch {
      /* kept in memory for this session */
    }
  }
}

export type SpawnWorker = (
  command: string,
  args: string[],
  options: { env: Record<string, string>; windowsHide: boolean; stdio: ['pipe', 'pipe', 'pipe'] },
) => ChildProcess;

export interface WorkerClientOptions<R> {
  /** The tool's name in messages ("Prettier", "ESLint"). */
  name: string;
  /** The built worker script (dist-electron/<tool>-worker.cjs). */
  workerPath: string;
  /** What the tool answers when Sunday cannot get its answer. */
  errorResult: (error: string) => R;
  /** The message when a request runs out of time. */
  timeoutMessage: string;
  timeoutMs: number;
  idleMs: number;
  execPath?: string;
  spawn?: SpawnWorker;
  env?: NodeJS.ProcessEnv;
}

interface Pending<R> {
  resolve: (r: R) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class WorkerClient<R> {
  private child: ChildProcess | null = null;
  private buffer = '';
  private nextId = 1;
  private readonly pending = new Map<number, Pending<R>>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly o: WorkerClientOptions<R>) {}

  /** Sends one request (an id is added). Always resolves. */
  request(payload: Record<string, unknown>): Promise<R> {
    const child = this.ensureWorker();
    if (!child) return Promise.resolve(this.o.errorResult(`${this.o.name} could not start`));
    const id = this.nextId++;
    return new Promise<R>((resolve) => {
      const timer = setTimeout(() => {
        // A stuck request would hold every later one: stop this worker.
        this.pending.delete(id);
        resolve(this.o.errorResult(this.o.timeoutMessage));
        this.stop(this.o.timeoutMessage);
      }, this.o.timeoutMs);
      this.pending.set(id, { resolve, timer });
      this.clearIdle();
      try {
        child.stdin?.write(`${JSON.stringify({ ...payload, id })}\n`);
      } catch {
        this.settle(id, this.o.errorResult(`${this.o.name} stopped`));
      }
    });
  }

  /** Stops the worker (pending requests get an error); the next request starts a new one. */
  stop(why: string): void {
    const child = this.child;
    if (!child) return;
    this.onExit(child, why);
    try {
      child.kill();
    } catch {
      /* already gone */
    }
  }

  dispose(): void {
    this.stop('Sunday is closing');
  }

  private settle(id: number, result: R): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    p.resolve(result);
    if (this.pending.size === 0) this.armIdle();
  }

  private ensureWorker(): ChildProcess | null {
    if (this.child) return this.child;
    const spawn: SpawnWorker = this.o.spawn ?? ((c, a, opts) => nodeSpawn(c, a, opts));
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
    child.on('error', () => this.onExit(child, `${this.o.name} could not start`));
    child.on('exit', () => this.onExit(child, `${this.o.name} stopped`));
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
        const msg = JSON.parse(line) as { id?: unknown; result?: R };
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
    for (const id of [...this.pending.keys()]) this.settle(id, this.o.errorResult(why));
  }

  private armIdle(): void {
    this.clearIdle();
    if (!this.child) return;
    this.idleTimer = setTimeout(() => this.stop(`${this.o.name} was idle`), this.o.idleMs);
    this.idleTimer.unref?.();
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }
}

