/**
 * LSP server manager — spawns language servers (user-configured commands,
 * e.g. pyright-langserver, rust-analyzer, typescript-language-server) and
 * relays Content-Length framed JSON-RPC between them and the renderer.
 *
 * Safety: circuit breaker per language (max 3 crashes/60s; a server Sunday
 * stops on purpose does not count), 10MB frame cap, servers are killed on
 * stop/exit. A dead server never affects the IDE.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { SpawnBreaker } from './spawnBreaker.js';

interface ServerProc {
  proc: ChildProcess;
  buffer: Buffer;
  /** Started through cmd.exe: stopping must end the whole process tree. */
  viaShell: boolean;
  /** When it was started, to forgive the start if Sunday stops it. */
  startedAt: number;
}

const servers = new Map<string, ServerProc>();
/** Servers Sunday has stopped, until each has really ended. */
const stopping = new Set<Promise<void>>();
const breaker = new SpawnBreaker();
let messageListener: ((language: string, payload: string) => void) | null = null;

export function setLspMessageListener(fn: (language: string, payload: string) => void): void {
  messageListener = fn;
}

const MAX_FRAME = 10 * 1024 * 1024;

function frame(msg: string): string {
  return `Content-Length: ${Buffer.byteLength(msg, 'utf-8')}\r\n\r\n${msg}`;
}

export function startLspServer(
  language: string,
  command: string,
  args: string[],
  cwd: string,
  extraEnv: Record<string, string> = {},
  opts: {
    windowsVerbatimArguments?: boolean;
    /** The environment to start from instead of Sunday's own (one without credentials). */
    baseEnv?: Record<string, string>;
  } = {},
): { ok: boolean; error?: string } {
  if (servers.has(language)) return { ok: true };
  if (!breaker.allow(language)) {
    return { ok: false, error: `language server for ${language} crashed repeatedly — circuit breaker (restart Sunday)` };
  }
  const startedAt = breaker.record(language);
  try {
    const proc = spawn(command, args, {
      cwd: cwd || undefined,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...(opts.baseEnv ?? process.env), ...extraEnv },
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: opts.windowsVerbatimArguments === true,
    });
    const entry: ServerProc = { proc, buffer: Buffer.alloc(0), viaShell: opts.windowsVerbatimArguments === true, startedAt };
    servers.set(language, entry);
    proc.stdout.on('data', (chunk: Buffer) => {
      entry.buffer = Buffer.concat([entry.buffer, chunk]);
      // Parse Content-Length framed messages; cap runaway buffers.
      for (;;) {
        const headerEnd = entry.buffer.indexOf('\r\n\r\n');
        if (headerEnd < 0) break;
        const header = entry.buffer.subarray(0, headerEnd).toString('utf-8');
        const m = /Content-Length:\s*(\d+)/i.exec(header);
        if (!m) {
          entry.buffer = Buffer.alloc(0);
          break;
        }
        const len = parseInt(m[1], 10);
        if (len > MAX_FRAME) {
          entry.buffer = Buffer.alloc(0);
          break;
        }
        const start = headerEnd + 4;
        if (entry.buffer.length < start + len) break;
        const payload = entry.buffer.subarray(start, start + len).toString('utf-8');
        entry.buffer = entry.buffer.subarray(start + len);
        messageListener?.(language, payload);
      }
      // Cap on an incomplete frame / headerless garbage (audit M2):
      // drop it rather than letting the buffer grow without bound.
      if (entry.buffer.length > MAX_FRAME) {
        console.error(
          `[sunday] LSP buffer for '${language}' exceeded ${MAX_FRAME} bytes without a complete frame — dropping`,
        );
        entry.buffer = Buffer.alloc(0);
      }
    });
    proc.stdin?.on('error', () => {
      // EPIPE class (audit L2): the server died mid-write; the exit/error
      // handlers own cleanup — an unhandled stdin 'error' would throw.
    });
    proc.stderr.on('data', () => {
      // server logs — ignored in normal operation
    });
    proc.on('exit', () => {
      if (servers.get(language) === entry) servers.delete(language);
    });
    proc.on('error', () => {
      if (servers.get(language) === entry) servers.delete(language);
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function sendLspMessage(language: string, json: string): boolean {
  const entry = servers.get(language);
  if (!entry?.proc.stdin) return false;
  try {
    entry.proc.stdin.write(frame(json));
    return true;
  } catch {
    // Server died between the liveness check and the write (audit L2).
    return false;
  }
}

export function stopLspServer(language: string): void {
  const entry = servers.get(language);
  if (!entry) return;
  servers.delete(language);
  // Stopped on purpose (folders or settings changed): not a crash.
  breaker.forgive(language, entry.startedAt);
  const ended = endServer(entry);
  stopping.add(ended);
  void ended.finally(() => stopping.delete(ended));
}

function killQuietly(proc: ChildProcess): void {
  try {
    proc.kill();
  } catch {
    // already dead
  }
}

/** Stop one server; resolves once it (and, through cmd.exe, the server cmd.exe started) has ended. */
function endServer(entry: ServerProc): Promise<void> {
  const { proc } = entry;
  const exited = new Promise<void>((resolve) => {
    if (proc.exitCode !== null || proc.signalCode !== null) resolve();
    else proc.once('exit', () => resolve());
  });
  if (!(entry.viaShell && process.platform === 'win32' && proc.pid)) {
    // A server Sunday started itself: Windows ends the helpers it started
    // (typescript-language-server's tsserver) together with it.
    killQuietly(proc);
    return exited;
  }
  // cmd.exe does not pass a kill on to the server it started, so end the
  // whole tree with taskkill. taskkill finds the tree through cmd.exe, so
  // cmd.exe must still be running: killing it first leaves the server running.
  const treeEnded = new Promise<void>((resolve) => {
    const killer = spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', () => {
      killQuietly(proc);
      resolve();
    });
    killer.on('exit', (code) => {
      if (code !== 0) killQuietly(proc);
      resolve();
    });
  });
  return Promise.all([exited, treeEnded]).then(() => undefined);
}

/**
 * Resolves true once every server Sunday stopped has ended, or false after
 * timeoutMs. Windows will not remove a folder that a running process works
 * in, so wait for this before deleting a folder a server was started in (and
 * still retry briefly: Windows lets go of it a moment after the process ends).
 */
export async function whenLspServersStopped(timeoutMs = 10_000): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([Promise.all([...stopping]).then(() => true), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

export function stopAllLspServers(): void {
  for (const lang of [...servers.keys()]) stopLspServer(lang);
}
