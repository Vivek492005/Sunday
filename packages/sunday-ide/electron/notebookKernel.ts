/**
 * Notebook kernels: one Python process per open notebook, running cells for
 * the notebook editor (src/components/Notebook). The program is Sunday's own
 * (electron/notebookKernelSource.ts, standard library only), run with the
 * Python on PATH, so nothing is downloaded and Jupyter is not needed. Cells
 * run one at a time, in the notebook's folder; names a cell defines stay for
 * the next, as in Jupyter.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { KERNEL_SOURCE } from './notebookKernelSource.js';

/** Every reply line from the kernel starts with this. */
export const KERNEL_MARK = '\u001eSUNDAY-KERNEL ';

export const NO_PYTHON =
  'Sunday runs notebook cells with the Python on your PATH, and none was found. Install Python 3 (python.org, with "Add python.exe to PATH"), then run the cell again.';

/** An output of a cell, as nbformat stores it. */
export type KernelOutput =
  | { output_type: 'stream'; name: 'stdout' | 'stderr'; text: string }
  | { output_type: 'execute_result'; execution_count: number | null; data: Record<string, unknown>; metadata: Record<string, unknown> }
  | { output_type: 'display_data'; data: Record<string, unknown>; metadata: Record<string, unknown> }
  | { output_type: 'error'; ename: string; evalue: string; traceback: string[] };

export type KernelReply =
  | { type: 'ready'; python: string; executable: string }
  | { type: 'stream'; id: number; name: 'stdout' | 'stderr'; text: string }
  | { type: 'execute_result'; id: number; execution_count: number; data: Record<string, unknown> }
  | { type: 'display_data'; id: number; data: Record<string, unknown> }
  | { type: 'error'; id: number; ename: string; evalue: string; traceback: string[] }
  | { type: 'done'; id: number; status: 'ok' | 'error'; execution_count: number };

/** Text on the kernel's stdout that is not a reply: a child process's output. */
export interface RawOutput {
  type: 'raw';
  text: string;
}

/**
 * Reads the kernel's stdout. A line that starts with the mark is a reply;
 * any other text is output of something the cell started. A child that ends
 * without a newline leaves its text in front of the next reply on the same
 * line, so the mark is looked for anywhere in a line.
 */
export class KernelReader {
  private buf = '';

  push(chunk: string): Array<KernelReply | RawOutput> {
    this.buf += chunk;
    const out: Array<KernelReply | RawOutput> = [];
    let nl: number;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).replace(/\r$/, '');
      this.buf = this.buf.slice(nl + 1);
      const at = line.indexOf(KERNEL_MARK);
      if (at < 0) {
        out.push({ type: 'raw', text: line + '\n' });
        continue;
      }
      if (at > 0) out.push({ type: 'raw', text: line.slice(0, at) });
      try {
        out.push(JSON.parse(line.slice(at + KERNEL_MARK.length)) as KernelReply);
      } catch {
        out.push({ type: 'raw', text: line.slice(at) + '\n' });
      }
    }
    return out;
  }
}

/** A reply as the output nbformat stores, or null for one that is not output. */
export function replyToOutput(reply: KernelReply | RawOutput): KernelOutput | null {
  switch (reply.type) {
    case 'raw':
      return { output_type: 'stream', name: 'stdout', text: reply.text };
    case 'stream':
      return { output_type: 'stream', name: reply.name === 'stderr' ? 'stderr' : 'stdout', text: reply.text };
    case 'execute_result':
      return { output_type: 'execute_result', execution_count: reply.execution_count ?? null, data: reply.data, metadata: {} };
    case 'display_data':
      return { output_type: 'display_data', data: reply.data, metadata: {} };
    case 'error':
      return { output_type: 'error', ename: reply.ename, evalue: reply.evalue, traceback: reply.traceback };
    default:
      return null;
  }
}

/** JSON with every non-ASCII character escaped, so the pipe's encoding never matters. */
export function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

export interface PythonCommand {
  command: string;
  args: string[];
}

/** The Python to run cells with: on Windows `python`, then the `py` launcher; elsewhere `python3`, then `python`. */
export function pythonCommand(which: (name: string) => string | null, platform: NodeJS.Platform): PythonCommand | null {
  const names = platform === 'win32' ? ['python', 'py'] : ['python3', 'python'];
  for (const name of names) {
    const exe = which(name);
    if (exe) return { command: exe, args: name === 'py' ? ['-3'] : [] };
  }
  return null;
}

export interface KernelChild {
  stdout: Readable;
  stderr: Readable;
  stdin: Writable;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: 'exit', cb: (code: number | null) => void): unknown;
  on(event: 'error', cb: (err: Error) => void): unknown;
}

export interface KernelDeps {
  which(name: string): string | null;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  spawn?: (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => KernelChild;
  readyTimeoutMs?: number;
}

export type KernelState = 'starting' | 'idle' | 'busy' | 'stopped';

export type KernelEvent =
  | { type: 'output'; cellId: string; output: KernelOutput }
  | { type: 'state'; state: KernelState; python?: string; error?: string };

export type StartResult = { ok: true; python: string; executable: string } | { ok: false; error: string };

export interface RunResult {
  status: 'ok' | 'error' | 'stopped';
  executionCount: number | null;
  /** Why the cell did not run (no Python, the kernel stopped). */
  error?: string;
}

export class NotebookKernel {
  private child: KernelChild | null = null;
  private info: { python: string; executable: string } | null = null;
  private starting: Promise<StartResult> | null = null;
  private nextId = 1;
  private current: { id: number; cellId: string; resolve: (r: RunResult) => void } | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;
  /** Set by interrupt() on Windows, where stopping a cell stops the kernel. */
  private interrupted = false;

  constructor(
    readonly notebookPath: string,
    private readonly deps: KernelDeps,
    private readonly emit: (e: KernelEvent) => void,
  ) {}

  get python(): string | null {
    return this.info?.python ?? null;
  }

  start(): Promise<StartResult> {
    if (this.child && this.info) return Promise.resolve({ ok: true, ...this.info });
    this.starting ??= this.spawnKernel().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private spawnKernel(): Promise<StartResult> {
    const py = pythonCommand((n) => this.deps.which(n), this.deps.platform);
    if (!py) return Promise.resolve({ ok: false, error: NO_PYTHON });
    this.emit({ type: 'state', state: 'starting' });
    const spawn = this.deps.spawn ?? ((c, a, o) => nodeSpawn(c, a, { ...o, windowsHide: true }) as unknown as KernelChild);
    return new Promise<StartResult>((resolve) => {
      let settled = false;
      let stderr = '';
      const finish = (r: StartResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!r.ok) this.emit({ type: 'state', state: 'stopped', error: r.error });
        resolve(r);
      };
      let child: KernelChild;
      try {
        // MPLBACKEND=Agg: matplotlib draws off screen; the kernel shows the
        // figures under the cell, as Jupyter's inline backend does.
        child = spawn(py.command, [...py.args, '-u', '-c', KERNEL_SOURCE], {
          cwd: path.dirname(this.notebookPath),
          env: { ...this.deps.env, MPLBACKEND: 'Agg', PYTHONUNBUFFERED: '1' },
        });
      } catch (err) {
        resolve({ ok: false, error: `Could not start Python (${py.command}): ${err instanceof Error ? err.message : String(err)}` });
        return;
      }
      const timer = setTimeout(() => {
        finish({ ok: false, error: `Python (${py.command}) did not start within ${Math.round((this.deps.readyTimeoutMs ?? 20_000) / 1000)} s.` });
        child.kill();
      }, this.deps.readyTimeoutMs ?? 20_000);
      this.child = child;
      const reader = new KernelReader();
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        if (this.child !== child) return; // a kernel that was restarted
        for (const reply of reader.push(chunk)) {
          if (reply.type === 'ready') {
            this.info = { python: reply.python, executable: reply.executable };
            this.emit({ type: 'state', state: 'idle', python: reply.python });
            finish({ ok: true, ...this.info });
          } else this.onReply(reply);
        }
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-4000);
        // A program the cell started writing to the console's error stream.
        if (this.child === child && this.current) this.emit({ type: 'output', cellId: this.current.cellId, output: { output_type: 'stream', name: 'stderr', text: chunk } });
      });
      child.on('error', (err) => finish({ ok: false, error: `Could not start Python (${py.command}): ${err.message}` }));
      child.on('exit', (code) => {
        finish({ ok: false, error: stderr.trim().split('\n').slice(-3).join('\n') || `Python exited (code ${code}) before it was ready.` });
        // A kernel Sunday stopped on purpose (restart, close) is already forgotten.
        if (this.child !== child) return;
        this.child = null;
        this.info = null;
        const stopped = this.interrupted;
        this.interrupted = false;
        this.endCurrent({
          status: 'stopped',
          executionCount: null,
          error: stopped
            ? 'Stopped. On Windows stopping a cell stops Python, so its variables were cleared; the next run starts it again.'
            : 'Python stopped, and its variables were cleared. The next run starts it again.',
        });
        if (!this.disposed) this.emit({ type: 'state', state: 'stopped' });
      });
    });
  }

  private onReply(reply: KernelReply | RawOutput): void {
    const cur = this.current;
    if (!cur) return;
    if (reply.type !== 'raw' && 'id' in reply && reply.id !== cur.id) return;
    if (reply.type === 'done') {
      this.endCurrent({ status: reply.status === 'ok' ? 'ok' : 'error', executionCount: reply.execution_count });
      this.emit({ type: 'state', state: 'idle', python: this.info?.python });
      return;
    }
    const output = replyToOutput(reply);
    if (output) this.emit({ type: 'output', cellId: cur.cellId, output });
  }

  private endCurrent(result: RunResult): void {
    const cur = this.current;
    this.current = null;
    cur?.resolve(result);
  }

  /** Runs one cell after any already waiting; resolves when it has finished. */
  run(cellId: string, code: string): Promise<RunResult> {
    const job = this.queue.then(async (): Promise<RunResult> => {
      if (this.disposed) return { status: 'stopped', executionCount: null, error: 'The notebook was closed.' };
      const started = await this.start();
      if (!started.ok) return { status: 'error', executionCount: null, error: started.error };
      const child = this.child;
      if (!child) return { status: 'stopped', executionCount: null, error: 'The kernel stopped.' };
      const id = this.nextId++;
      return new Promise<RunResult>((resolve) => {
        this.current = { id, cellId, resolve };
        this.emit({ type: 'state', state: 'busy', python: this.info?.python });
        child.stdin.write(asciiJson({ id, code }) + '\n');
      });
    });
    this.queue = job.catch(() => undefined);
    return job;
  }

  /**
   * Stops the running cell. Elsewhere Python gets Ctrl+C (KeyboardInterrupt)
   * and keeps its variables; on Windows a pipe cannot deliver Ctrl+C, so the
   * kernel is stopped and starts again on the next run.
   */
  interrupt(): { restarted: boolean } {
    if (!this.child) return { restarted: false };
    if (this.deps.platform !== 'win32') {
      this.child.kill('SIGINT');
      return { restarted: false };
    }
    this.interrupted = true;
    this.child.kill();
    return { restarted: true };
  }

  /** A fresh kernel: every name defined so far is gone. */
  async restart(): Promise<StartResult> {
    this.stopChild();
    return this.start();
  }

  dispose(): void {
    this.disposed = true;
    this.stopChild();
  }

  private stopChild(): void {
    const child = this.child;
    this.child = null;
    this.info = null;
    if (child) child.kill();
    this.endCurrent({ status: 'stopped', executionCount: null, error: 'The kernel was restarted: variables were cleared.' });
  }
}

/** The kernels of the open notebooks, by path. */
export class NotebookKernels {
  private kernels = new Map<string, NotebookKernel>();

  constructor(
    private readonly deps: () => Promise<KernelDeps> | KernelDeps,
    private readonly emit: (notebookPath: string, e: KernelEvent) => void,
  ) {}

  private key(p: string): string {
    return process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
  }

  async get(notebookPath: string): Promise<NotebookKernel> {
    const k = this.key(notebookPath);
    let kernel = this.kernels.get(k);
    if (!kernel) {
      kernel = new NotebookKernel(notebookPath, await this.deps(), (e) => this.emit(notebookPath, e));
      this.kernels.set(k, kernel);
    }
    return kernel;
  }

  existing(notebookPath: string): NotebookKernel | undefined {
    return this.kernels.get(this.key(notebookPath));
  }

  shutdown(notebookPath: string): void {
    const k = this.key(notebookPath);
    this.kernels.get(k)?.dispose();
    this.kernels.delete(k);
  }

  shutdownAll(): void {
    for (const kernel of this.kernels.values()) kernel.dispose();
    this.kernels.clear();
  }
}
