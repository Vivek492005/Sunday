/**
 * Real debugging through Microsoft's js-debug (the DAP server VS Code uses).
 *
 * Flow, checked against js-debug 1.151.0:
 *   1. Start `dapDebugServer.js 0 127.0.0.1` on Electron's Node; it prints
 *      the port it picked.
 *   2. Parent connection: initialize → launch (pwa-node). On `initialized`
 *      send configurationDone.
 *   3. js-debug asks for a child session with a reverse `startDebugging`
 *      request. We open a second connection: initialize → launch with the
 *      configuration it gave us. On the child's first `initialized` we send
 *      the breakpoints, then configurationDone.
 *   4. The child connection carries stopped / continued / output / exited /
 *      terminated; all stepping and inspection requests go to it.
 *
 * Python runs through debugpy instead (`python -m debugpy.adapter`, the
 * user's own install): one DAP connection over the adapter's stdin/stdout
 * that behaves like js-debug's child session (initialized → breakpoints →
 * configurationDone; then stopped / output / exited / terminated).
 *
 * C, C++, Rust and Go run through the debugger already installed (gdb 14+,
 * lldb-dap or Delve, chosen in nativeDebug.ts): one DAP connection over its
 * stdin/stdout (Delve: a TCP port it prints), handled like debugpy's.
 *
 * No Electron imports: main.ts passes in paths and a sink for events, so the
 * live test drives this class against the real js-debug without Electron.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, realpathSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { Duplex } from 'node:stream';
import { DapConnection, DapError, type DapMessage } from './dapConnection.js';
import { nativeStartFailure, type NativeDebugger } from './nativeDebug.js';

export interface DebugFrame {
  id: number;
  name: string;
  path: string | null;
  line: number;
  column: number;
}

export interface DebugVariable {
  name: string;
  value: string;
  type?: string;
  /** > 0 when the value has children (objects, arrays). */
  variablesReference: number;
}

export type DebugEvent =
  | { type: 'output'; category: 'stdout' | 'stderr' | 'console'; text: string }
  | { type: 'stopped'; reason: string; threadId: number; frames: DebugFrame[]; scope: string; variables: DebugVariable[] }
  | { type: 'continued' }
  | { type: 'exited'; exitCode: number }
  | { type: 'terminated'; error?: string };

export interface BreakpointSet {
  path: string;
  lines: number[];
  /** Per-line options; lines listed here but not in `lines` are still set. */
  specs?: BreakpointSpec[];
}

/** One breakpoint. A condition pauses only when true; a log message prints instead of pausing. */
export interface BreakpointSpec {
  line: number;
  condition?: string;
  logMessage?: string;
}

const MAX_BP_TEXT = 1000;
/**
 * How long to keep the parent connection open after the child reports
 * 'terminated'. The program's stdout travels on the parent connection, so
 * its last lines can still be in flight when the child says it is done.
 */
const OUTPUT_DRAIN_MS = 1000;

/**
 * Breakpoints from the renderer (untrusted IPC input) as clean specs:
 * positive whole lines, trimmed text capped at 1000 characters, one per line
 * (a later entry for the same line wins), sorted.
 */
export function normalizeBreakpoints(input: unknown): BreakpointSpec[] {
  const byLine = new Map<number, BreakpointSpec>();
  for (const raw of Array.isArray(input) ? input : []) {
    const o = typeof raw === 'number' ? { line: raw } : (raw as Partial<BreakpointSpec> | null);
    const line = Number(o?.line);
    if (!Number.isInteger(line) || line < 1 || line > 10_000_000) continue;
    const spec: BreakpointSpec = { line };
    const text = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, MAX_BP_TEXT) : '');
    const condition = text(o?.condition);
    const logMessage = text(o?.logMessage);
    if (condition) spec.condition = condition;
    if (logMessage) spec.logMessage = logMessage;
    byLine.set(line, spec);
  }
  return [...byLine.values()].sort((a, b) => a.line - b.line);
}

/** The breakpoints of one launch set: plain lines plus per-line options. */
export function specsOf(set: BreakpointSet): BreakpointSpec[] {
  return normalizeBreakpoints([...(set.lines ?? []), ...(set.specs ?? [])]);
}

/**
 * One variables list from several scopes, innermost first: a name in an
 * inner scope hides the same name further out (as in JavaScript), and the
 * label lists the scope names without repeats ("Block · Local").
 */
export function mergeScopes(scopes: Array<{ name: string; variables: DebugVariable[] }>): { scope: string; variables: DebugVariable[] } {
  const names: string[] = [];
  const seen = new Set<string>();
  const variables: DebugVariable[] = [];
  for (const s of scopes) {
    if (s.name && !names.includes(s.name)) names.push(s.name);
    for (const v of s.variables) {
      if (seen.has(v.name)) continue;
      seen.add(v.name);
      variables.push(v);
    }
  }
  return { scope: names.join(' · '), variables };
}

export type EvaluateResult =
  | { ok: true; result: string; type?: string; variablesReference: number }
  | { ok: false; error: string };

export interface DebugLaunchOptions {
  /** Which debugger runs the program: js-debug (default), debugpy for Python, or an installed native debugger. */
  adapter?: 'js-debug' | 'debugpy' | 'native';
  /** adapter 'native': the debugger found and its launch arguments (nativeDebug.ts). */
  native?: { debugger: NativeDebugger; launch: Record<string, unknown> };
  /** Python interpreter with debugpy installed (adapter 'debugpy'). */
  python?: string;
  /** js-debug's src/dapDebugServer.js. */
  serverEntry: string;
  /** Executable that runs the server (Electron with ELECTRON_RUN_AS_NODE, or node). */
  serverRuntime: string;
  program: string;
  cwd?: string;
  args?: string[];
  breakpoints?: BreakpointSet[];
  /** Node used for the debuggee; default is js-debug's own choice (`node` on PATH). */
  runtimeExecutable?: string;
  /** Extra environment for the debuggee. A null value removes the variable. */
  runtimeEnv?: Record<string, string | null>;
  noDebug?: boolean;
}

export type DebugControl = 'continue' | 'next' | 'stepIn' | 'stepOut' | 'pause';

/** Windows drive letters come back lower-case from js-debug; editors use upper. */
export function normalizeDebugPath(p: string | undefined | null): string | null {
  if (!p) return null;
  return /^[a-z]:[\\/]/.test(p) ? p[0].toUpperCase() + p.slice(1) : p;
}

/**
 * js-debug reports real paths (macOS /var is /private/var; a folder opened
 * through a symlink or junction resolves too). Map a path under the real
 * folder back to the folder as the editor opened it.
 */
export function toOpenedPath(p: string | null, realRoot: string, openedRoot: string): string | null {
  if (!p || !realRoot || realRoot === openedRoot) return p;
  const win = /^[a-zA-Z]:[\\/]/.test(realRoot);
  const norm = (s: string): string => (win ? s.replace(/\//g, '\\').toLowerCase() : s);
  const base = norm(realRoot).replace(/[\\/]+$/, '');
  const cand = norm(p);
  if (cand !== base && !cand.startsWith(base + (win ? '\\' : '/'))) return p;
  return openedRoot.replace(/[\\/]+$/, '') + p.slice(base.length);
}

/**
 * The reverse of toOpenedPath: a path under the folder as opened, rewritten
 * under its real location. Node runs the real file, so the program and the
 * breakpoints go to js-debug in that form (a link or a Windows 8.3 short
 * name in the opened path would otherwise leave breakpoints unbound).
 */
export function toRealPath(p: string, openedRoot: string, realRoot: string): string {
  return toOpenedPath(p, openedRoot, realRoot) ?? p;
}

/**
 * Finds an executable on PATH without running a shell. Returns null when it
 * is not there (common on machines without Node installed).
 */
export function findOnPath(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = existsSync,
): string | null {
  const sep = platform === 'win32' ? ';' : ':';
  const dirs = (env.PATH ?? env.Path ?? '').split(sep).filter(Boolean);
  const exts = platform === 'win32' ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean) : [''];
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir.replace(/^"|"$/g, ''), name + ext.toLowerCase());
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

const LISTENING = /Debug server listening at ([\d.]+):(\d+)/;

/** The error line js-debug printed before it died, if any. */
export function serverErrorMessage(stderr: string): string | null {
  const m = /Error\]?:\s*([^\r\n]+)/.exec(stderr);
  return m ? m[1].trim() : null;
}

function startServer(runtime: string, entry: string): Promise<{ proc: ChildProcess; port: number }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(runtime, [entry, '0', '127.0.0.1'], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    const timer = setTimeout(() => fail(new Error('js-debug did not start within 15 s')), 15_000);
    const fail = (err: Error): void => {
      clearTimeout(timer);
      try {
        proc.kill();
      } catch {
        // already gone
      }
      reject(err);
    };
    proc.stdout?.on('data', (d: Buffer) => {
      out += d.toString('utf8');
      const m = LISTENING.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve({ proc, port: Number(m[2]) });
      }
    });
    proc.stderr?.on('data', (d: Buffer) => {
      out += d.toString('utf8');
    });
    proc.on('error', (err) => fail(err));
    proc.on('exit', (code) => fail(new Error(`js-debug exited (${code}) before listening: ${out.trim().slice(0, 300)}`)));
  });
}

/** Delve prints "DAP server listening at: 127.0.0.1:PORT" once it is ready. */
export const DELVE_LISTENING = /listening at:?\s*\[?[\d.:a-f]*\]?:(\d+)/i;

function portFromOutput(proc: ChildProcess, kind: string): Promise<number> {
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`${kind} did not start listening within 30 s`)), 30_000);
    proc.stdout?.on('data', (d: Buffer) => {
      out = (out + d.toString('utf8')).slice(-4000);
      const m = DELVE_LISTENING.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    proc.once('exit', () => {
      clearTimeout(timer);
      reject(new Error(`${kind} exited before listening: ${out.trim().slice(0, 300)}`));
    });
  });
}

function connect(port: number): Promise<DapConnection> {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    sock.once('connect', () => resolve(new DapConnection(sock)));
    sock.once('error', reject);
  });
}

const INITIALIZE_ARGS = {
  clientID: 'sunday',
  clientName: 'Sunday',
  adapterID: 'pwa-node',
  pathFormat: 'path',
  linesStartAt1: true,
  columnsStartAt1: true,
  supportsVariableType: true,
  supportsRunInTerminalRequest: false,
  supportsStartDebuggingRequest: true,
  locale: 'en',
};

/**
 * One debugging run. Emits 'event' (DebugEvent). After 'terminated' the
 * session is finished and every method is a no-op.
 */
export class DebugSession extends EventEmitter {
  private server: ChildProcess | null = null;
  private parent: DapConnection | null = null;
  private child: DapConnection | null = null;
  private breakpoints = new Map<string, BreakpointSpec[]>();
  private threadId = 0;
  private stoppedFrame: number | null = null;
  private finished = false;
  private stopping = false;
  private draining: ReturnType<typeof setTimeout> | null = null;
  private serverStderr = '';
  /** Breakpoints wait for this on 'initialized': until 'launch' has been sent. */
  private configureGate: Promise<void> = Promise.resolve();
  private readonly openedRoot: string;
  private readonly realRoot: string;

  constructor(private readonly opts: DebugLaunchOptions) {
    super();
    for (const bp of opts.breakpoints ?? []) this.breakpoints.set(path.normalize(bp.path), specsOf(bp));
    this.openedRoot = path.resolve(opts.cwd || path.dirname(path.resolve(opts.program)));
    let real = this.openedRoot;
    try {
      real = realpathSync.native(this.openedRoot);
    } catch {
      // folder gone: keep paths as they are
    }
    this.realRoot = real;
  }

  get isRunning(): boolean {
    return !this.finished;
  }

  async start(): Promise<void> {
    const { opts } = this;
    if (opts.adapter === 'debugpy') return this.startDebugpy();
    if (opts.adapter === 'native') return this.startNative();
    if (!existsSync(opts.serverEntry)) throw new Error(`js-debug is not installed (${opts.serverEntry} missing)`);
    const { proc, port } = await startServer(opts.serverRuntime, opts.serverEntry);
    this.server = proc;
    proc.stderr?.on('data', (d: Buffer) => {
      this.serverStderr = (this.serverStderr + d.toString('utf8')).slice(-4000);
    });
    proc.on('exit', () => this.finishUnexpected());

    const parent = await connect(port);
    this.parent = parent;
    parent.on('event', (e: DapMessage) => {
      // The program's own stdout/stderr arrive on the parent connection
      // (js-debug owns the process); console API output on the child.
      if (e.event === 'output') this.onOutput(e);
      if (e.event === 'initialized') void parent.request('configurationDone').catch(() => undefined);
      if (e.event === 'terminated' && (!this.child || this.draining)) this.finish();
    });
    parent.on('close', () => {
      if (!this.child) this.finishUnexpected();
      else if (this.draining) this.finish();
    });
    parent.onReverseRequest('startDebugging', async (args) => {
      await this.openChild(port, (args.configuration ?? {}) as Record<string, unknown>);
      return {};
    });

    await parent.request('initialize', INITIALIZE_ARGS);
    const config: Record<string, unknown> = {
      type: 'pwa-node',
      request: 'launch',
      name: 'Sunday',
      program: this.real(path.resolve(opts.cwd ?? '.', opts.program)),
      cwd: this.real(opts.cwd || path.dirname(path.resolve(opts.program))),
      args: opts.args ?? [],
      console: 'internalConsole',
      outputCapture: 'std',
      noDebug: !!opts.noDebug,
      skipFiles: ['<node_internals>/**'],
    };
    if (opts.runtimeExecutable) config.runtimeExecutable = opts.runtimeExecutable;
    if (opts.runtimeEnv) config.env = opts.runtimeEnv;
    // The launch response only arrives once the child session is set up, so
    // do not await it here: a stuck launch must not block stop().
    parent.request('launch', config, 60_000).catch((err: Error) => this.finishUnexpected(err.message));
  }

  /** Python: one stdio connection to debugpy's adapter carries everything. */
  private async startDebugpy(): Promise<void> {
    const { opts } = this;
    if (!opts.python) throw new Error('No Python interpreter to run debugpy with');
    // The program inherits the adapter's environment, so runtimeEnv applies here.
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const [k, v] of Object.entries(opts.runtimeEnv ?? {})) {
      if (v === null) delete env[k];
      else env[k] = v;
    }
    const proc = spawn(opts.python, ['-m', 'debugpy.adapter'], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.server = proc;
    proc.stderr?.on('data', (d: Buffer) => {
      this.serverStderr = (this.serverStderr + d.toString('utf8')).slice(-4000);
    });
    proc.on('error', (err) => this.finishUnexpected(err.message));
    proc.on('exit', () => this.finishUnexpected());
    const conn = new DapConnection(Duplex.from({ readable: proc.stdout!, writable: proc.stdin! }));
    this.child = conn;
    let configured = false;
    conn.on('event', (e: DapMessage) => void this.onChildEvent(conn, e, () => {
      if (configured) return false;
      configured = true;
      return true;
    }));
    conn.on('close', () => this.finishUnexpected());

    await conn.request('initialize', { ...INITIALIZE_ARGS, adapterID: 'debugpy', supportsStartDebuggingRequest: false });
    const config: Record<string, unknown> = {
      type: 'debugpy',
      request: 'launch',
      name: 'Sunday',
      program: this.real(path.resolve(opts.cwd ?? '.', opts.program)),
      cwd: this.real(opts.cwd || path.dirname(path.resolve(opts.program))),
      args: opts.args ?? [],
      console: 'internalConsole',
      justMyCode: true,
      noDebug: !!opts.noDebug,
    };
    // The launch response comes after configurationDone; do not block on it.
    conn.request('launch', config, 60_000).catch((err: Error) => this.finishUnexpected(err.message));
  }

  /**
   * gdb, lldb-dap or Delve: one connection, like debugpy's. gdb sends
   * 'initialized' before it answers 'initialize', and answers 'launch' only
   * after configurationDone: breakpoints and configurationDone wait until
   * 'launch' has been sent, never for its answer (that would deadlock).
   */
  private async startNative(): Promise<void> {
    const native = this.opts.native;
    if (!native) throw new Error('No debugger to run the program with');
    const dbg = native.debugger;
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const [k, v] of Object.entries(this.opts.runtimeEnv ?? {})) {
      if (v === null) delete env[k];
      else env[k] = v;
    }
    const proc = spawn(dbg.command, dbg.args, {
      env,
      cwd: typeof native.launch.cwd === 'string' ? native.launch.cwd : undefined,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.server = proc;
    let exitCode: number | null | undefined;
    const exited = new Promise<void>((resolve) => proc.once('exit', (code) => {
      exitCode = code;
      resolve();
    }));
    const failure = async (err: unknown): Promise<Error> => {
      // An adapter that dies at once (a missing DLL, an old gdb) closes its
      // pipes first; wait briefly for its exit code to say why.
      await Promise.race([exited, new Promise((r) => setTimeout(r, 1_000))]);
      return exitCode === undefined ? (err instanceof Error ? err : new Error(String(err))) : new Error(nativeStartFailure(dbg.kind, exitCode, this.serverStderr));
    };
    proc.stderr?.on('data', (d: Buffer) => {
      this.serverStderr = (this.serverStderr + d.toString('utf8')).slice(-4000);
    });
    proc.on('error', (err) => this.finishUnexpected(err.message));
    proc.on('exit', () => this.finishUnexpected());
    let conn: DapConnection;
    try {
      conn = dbg.transport === 'tcp' ? await connect(await portFromOutput(proc, dbg.kind)) : new DapConnection(Duplex.from({ readable: proc.stdout!, writable: proc.stdin! }));
    } catch (err) {
      throw await failure(err);
    }
    this.child = conn;
    let release!: () => void;
    this.configureGate = new Promise<void>((resolve) => (release = resolve));
    let configured = false;
    conn.on('event', (e: DapMessage) => void this.onChildEvent(conn, e, () => {
      if (configured) return false;
      configured = true;
      return true;
    }));
    conn.on('close', () => this.finishUnexpected());
    try {
      await conn.request('initialize', { ...INITIALIZE_ARGS, adapterID: dbg.kind, supportsStartDebuggingRequest: false });
    } catch (err) {
      throw await failure(err);
    }
    const launched = conn.request('launch', native.launch, 120_000);
    release();
    launched.catch((err: Error) => this.finishUnexpected(err.message));
  }

  private async openChild(port: number, configuration: Record<string, unknown>): Promise<void> {
    const child = await connect(port);
    this.child = child;
    let configured = false;
    child.on('event', (e: DapMessage) => void this.onChildEvent(child, e, () => {
      if (configured) return false;
      configured = true;
      return true;
    }));
    child.on('close', () => this.finishUnexpected());
    await child.request('initialize', INITIALIZE_ARGS);
    child.request('launch', configuration, 60_000).catch((err: Error) => this.finishUnexpected(err.message));
  }

  private async onChildEvent(child: DapConnection, e: DapMessage, firstInit: () => boolean): Promise<void> {
    const body = (e.body ?? {}) as Record<string, unknown>;
    switch (e.event) {
      case 'initialized':
        // js-debug sends this twice; configure once.
        if (!firstInit()) return;
        await this.configureGate;
        for (const [file, specs] of this.breakpoints) await this.sendBreakpoints(child, file, specs);
        await child.request('configurationDone').catch(() => undefined);
        return;
      case 'output':
        this.onOutput(e);
        return;
      case 'stopped':
        await this.onStopped(child, String(body.reason ?? 'pause'), Number(body.threadId ?? 0));
        return;
      case 'continued':
        this.stoppedFrame = null;
        this.emitEvent({ type: 'continued' });
        return;
      case 'exited':
        this.emitEvent({ type: 'exited', exitCode: Number(body.exitCode ?? 0) });
        return;
      case 'terminated':
        this.drainThenFinish();
        return;
      default:
    }
  }

  private onOutput(e: DapMessage): void {
    const body = (e.body ?? {}) as Record<string, unknown>;
    const category = String(body.category ?? 'console');
    if (category === 'telemetry') return;
    const text = String(body.output ?? '');
    if (!text) return;
    this.emitEvent({ type: 'output', category: category === 'stdout' || category === 'stderr' ? category : 'console', text });
  }

  private async onStopped(child: DapConnection, reason: string, threadId: number): Promise<void> {
    this.threadId = threadId;
    try {
      const st = await child.request<{ stackFrames?: Array<Record<string, unknown>> }>('stackTrace', { threadId, startFrame: 0, levels: 30 });
      const frames: DebugFrame[] = (st.stackFrames ?? []).map((f) => ({
        id: Number(f.id),
        name: String(f.name ?? ''),
        path: toOpenedPath(normalizeDebugPath((f.source as { path?: string } | undefined)?.path), normalizeDebugPath(this.realRoot) ?? '', normalizeDebugPath(this.openedRoot) ?? ''),
        line: Number(f.line ?? 0),
        column: Number(f.column ?? 0),
      }));
      const top = frames[0];
      this.stoppedFrame = top ? top.id : null;
      const { scope, variables } = top ? await this.frameVariables(top.id) : { scope: '', variables: [] };
      this.emitEvent({ type: 'stopped', reason, threadId, frames, scope, variables });
    } catch (err) {
      this.emitEvent({ type: 'stopped', reason, threadId, frames: [], scope: '', variables: [] });
      this.emitEvent({ type: 'output', category: 'console', text: `Could not read the paused state: ${String(err)}\n` });
    }
  }

  /**
   * Variables of every cheap scope of a frame (Block, Local, Closure…),
   * merged innermost first. Expensive scopes (Global) are left out, as VS
   * Code leaves them collapsed; if a frame has only those, the first is used.
   */
  async frameVariables(frameId: number): Promise<{ scope: string; variables: DebugVariable[] }> {
    if (!this.child || this.finished) return { scope: '', variables: [] };
    const sc = await this.child.request<{ scopes?: Array<Record<string, unknown>> }>('scopes', { frameId });
    const all = sc.scopes ?? [];
    if (this.opts.adapter === 'native') {
      // gdb and lldb mark Registers (and lldb Globals) as cheap: show locals, then arguments.
      const rank = (s: Record<string, unknown>): number => (s.presentationHint === 'locals' ? 0 : s.presentationHint === 'arguments' ? 1 : 2);
      const mine = all.filter((s) => rank(s) < 2).sort((a, b) => rank(a) - rank(b));
      const lists = await Promise.all(
        mine.map(async (s) => ({ name: String(s.name ?? ''), variables: await this.variables(Number(s.variablesReference)) })),
      );
      return mergeScopes(lists);
    }
    // debugpy marks Globals as cheap too; like VS Code, show Locals only.
    const locals = this.opts.adapter === 'debugpy' ? all.filter((s) => s.presentationHint === 'locals') : [];
    if (locals.length) {
      const variables = await this.variables(Number(locals[0]!.variablesReference));
      return { scope: String(locals[0]!.name ?? 'Locals'), variables };
    }
    const cheap = all.filter((s) => !s.expensive);
    const pick = cheap.length ? cheap : all.slice(0, 1);
    if (!pick.length) return { scope: '', variables: [] };
    const lists = await Promise.all(
      pick.map(async (s) => ({ name: String(s.name ?? ''), variables: await this.variables(Number(s.variablesReference)) })),
    );
    return mergeScopes(lists);
  }

  async variables(variablesReference: number): Promise<DebugVariable[]> {
    if (!this.child || this.finished || !variablesReference) return [];
    const res = await this.child.request<{ variables?: Array<Record<string, unknown>> }>('variables', { variablesReference });
    return (res.variables ?? []).map((v) => ({
      name: String(v.name ?? ''),
      value: String(v.value ?? ''),
      type: v.type === undefined ? undefined : String(v.type),
      variablesReference: Number(v.variablesReference ?? 0),
    }));
  }

  async control(cmd: DebugControl): Promise<void> {
    if (!this.child || this.finished) return;
    try {
      await this.child.request(cmd, { threadId: this.threadId });
    } catch (err) {
      // Continue or a step can run a short program to its end: js-debug then
      // sends 'terminated' and closes the connection before it answers. The
      // command did what was asked, so that is not an error.
      if (this.finished) return;
      throw err;
    }
  }

  /** Replaces the breakpoints of one file; applied live when a session runs. */
  async setBreakpoints(file: string, breakpoints: Array<number | BreakpointSpec>): Promise<void> {
    const key = path.normalize(file);
    const specs = normalizeBreakpoints(breakpoints);
    this.breakpoints.set(key, specs);
    if (this.child && !this.finished) await this.sendBreakpoints(this.child, key, specs);
  }

  /**
   * Evaluates an expression in the paused frame (watch, Debug Console) or,
   * for the console while running, in the program's global scope.
   */
  async evaluate(expression: string, context: 'watch' | 'repl' | 'hover', frameId?: number): Promise<EvaluateResult> {
    const expr = expression.trim();
    if (!expr) return { ok: false, error: 'Nothing to evaluate' };
    if (!this.child || this.finished) return { ok: false, error: 'No debug session is running' };
    const frame = frameId ?? this.stoppedFrame ?? undefined;
    if (context !== 'repl' && frame === undefined) return { ok: false, error: 'not available (program is running)' };
    try {
      const res = await this.child.request<{ result?: string; type?: string; variablesReference?: number }>(
        'evaluate',
        { expression: expr, context, ...(frame !== undefined ? { frameId: frame } : {}) },
        10_000,
      );
      return { ok: true, result: String(res.result ?? ''), type: res.type, variablesReference: Number(res.variablesReference ?? 0) };
    } catch (err) {
      return { ok: false, error: err instanceof DapError ? err.detail : err instanceof Error ? err.message : String(err) };
    }
  }

  private real(p: string): string {
    return toRealPath(p, this.openedRoot, this.realRoot);
  }

  private async sendBreakpoints(conn: DapConnection, file: string, specs: BreakpointSpec[]): Promise<void> {
    await conn
      .request('setBreakpoints', { source: { path: this.real(file) }, breakpoints: specs.map((s) => ({ ...s })), lines: specs.map((s) => s.line) })
      .catch(() => undefined);
  }

  async stop(): Promise<void> {
    if (this.finished) return;
    this.stopping = true;
    const conn = this.child ?? this.parent;
    await conn?.request('disconnect', { terminateDebuggee: true }, 3_000).catch(() => undefined);
    this.finish();
  }

  get pausedFrameId(): number | null {
    return this.stoppedFrame;
  }

  private emitEvent(e: DebugEvent): void {
    if (!this.finished) this.emit('event', e);
  }

  /**
   * A connection or the server went away without a terminated event. Give
   * the server a moment to print why, then end with that as the error.
   */
  /**
   * The child is done, but output it caused may still be on its way over the
   * parent connection. Closing the parent now would drop it (seen on macOS CI
   * as a Run Without Debugging that printed nothing), so wait for the parent
   * to end by itself, or for a short grace period.
   */
  private drainThenFinish(): void {
    if (this.finished || this.draining) return;
    if (this.stopping || !this.parent) {
      this.finish();
      return;
    }
    this.draining = setTimeout(() => this.finish(), OUTPUT_DRAIN_MS);
    this.draining.unref?.();
  }

  private finishUnexpected(fallback?: string): void {
    if (this.draining) return; // the drain timer ends the session
    if (this.finished || this.stopping) {
      this.finish();
      return;
    }
    setTimeout(() => this.finish(serverErrorMessage(this.serverStderr) ?? fallback), 300).unref?.();
  }

  private finish(error?: string): void {
    if (this.finished) return;
    if (this.draining) clearTimeout(this.draining);
    this.draining = null;
    this.emit('event', error ? { type: 'terminated', error } : { type: 'terminated' });
    this.finished = true;
    this.child?.close();
    this.parent?.close();
    try {
      this.server?.kill();
    } catch {
      // already gone
    }
  }
}
