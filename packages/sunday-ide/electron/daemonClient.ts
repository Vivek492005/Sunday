/**
 * Sunday IDE — daemonClient.ts
 *
 * Lightweight JSON-RPC client for the sundayd daemon (spawned over stdio).
 *
 * Extracted from agentBackend.ts so that modules needing ONLY the daemon RPC
 * (e.g. opsBackend.ts) don't pull the entire agent backend dependency graph
 * (ext-agent, @sunday/context, @sunday/orchestrator, ...) into their import
 * chain. That chain OOM-kills vitest on memory-constrained machines.
 *
 * Only dependency: @sunday/protocol (message parsing — tiny).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseMessage, createRequest, DAEMON_BOOT_TOKEN_ENV } from '@sunday/protocol';

/**
 * This IDE run's secret for the daemon's sensitive calls (approving a tool).
 * Given to the daemon at spawn; the daemon drops it from what it starts.
 */
const BOOT_TOKEN = randomUUID();
export function daemonBootToken(): string {
  return BOOT_TOKEN;
}

interface PendingRpc {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

let daemonProc: ChildProcess | null = null;
let daemonReady: Promise<void> | null = null;
let rpcId = 1;
const pending = new Map<number | string, PendingRpc>();
let rpcBuffer = '';

/** Cap on a single newline-free partial line from the daemon (audit M2). */
const MAX_RPC_BUFFER = 16 * 1024 * 1024;

function daemonBin(): string {
  // 1. Packaged app: dist-electron/sundayd.cjs (bundled by build-electron.mjs).
  const bundled = path.resolve(__dirname, 'sundayd.cjs');
  if (fs.existsSync(bundled)) return bundled;
  // 2. Dev: packages/sundayd/dist/cli.js
  // packages/sunday-ide/electron -> packages/sundayd/dist/cli.js
  return path.resolve(__dirname, '..', '..', 'sundayd', 'dist', 'cli.js');
}

/**
 * Environment for the sundayd child. The IDE has no workspace-trust prompt,
 * so it never lets an inherited SUNDAY_WORKSPACE_TRUSTED=1 through: the
 * daemon then ignores every project's .sunday/mcp.json (fail closed) and a
 * cloned repository cannot start MCP server processes on its own.
 */
/**
 * The "Agent browser" setting, as the next daemon starts with it. main.ts sets
 * it from settings; a running daemon is told through daemon/configure.
 */
let daemonBrowserEnabled = false;

/** Records the setting; true when a daemon is running (or starting) and must be told too. */
export function setDaemonBrowserEnabled(on: boolean): boolean {
  daemonBrowserEnabled = on;
  return daemonProc !== null;
}

export function daemonEnv(base: NodeJS.ProcessEnv, browserEnabled = false): NodeJS.ProcessEnv {
  const env = { ...base };
  delete env.SUNDAY_WORKSPACE_TRUSTED;
  // The agent browser follows Sunday's own setting only, never a value
  // inherited from whatever started the IDE.
  delete env.SUNDAY_BROWSER_ENABLED;
  if (browserEnabled) env.SUNDAY_BROWSER_ENABLED = '1';
  // Run the bundle as plain Node. In Electron's own main process (Electron
  // 45, Windows) piped stdin never delivers data and ends at once, so the
  // daemon saw "IDE closed the pipe" and exited before the first request:
  // the agent was unavailable. The daemon drops this again for what it starts.
  env.ELECTRON_RUN_AS_NODE = '1';
  return env;
}

export type ChatEventHandler = (event: { type: string; [k: string]: unknown }) => void;
const chatEventHandlers = new Set<ChatEventHandler>();

export function addChatEventHandler(h: ChatEventHandler): void {
  chatEventHandlers.add(h);
}

export function removeChatEventHandler(h: ChatEventHandler): void {
  chatEventHandlers.delete(h);
}

/** Generic daemon-notification handlers, keyed by JSON-RPC method name. */
export type NotificationHandler = (params: unknown) => void;
const notificationHandlers = new Map<string, Set<NotificationHandler>>();

export function addNotificationHandler(method: string, h: NotificationHandler): void {
  let set = notificationHandlers.get(method);
  if (!set) {
    set = new Set();
    notificationHandlers.set(method, set);
  }
  set.add(h);
}

export function removeNotificationHandler(method: string, h: NotificationHandler): void {
  notificationHandlers.get(method)?.delete(h);
}

/**
 * Invoke one notification handler in isolation (audit H2). Dispatch runs
 * inside the daemon stdout 'data' callback: a handler that throws (e.g. a
 * disk error while persisting mission state) would otherwise escape as an
 * uncaught exception in the main process and kill the app mid-run — and
 * abort delivery to every remaining handler. Log with the full stack and
 * keep dispatching.
 */
function safeNotify(method: string, run: () => void): void {
  try {
    run();
  } catch (e) {
    console.error(`[sunday] daemon notification handler for '${method}' threw:`, e);
  }
}

function dispatchDaemonNotification(method: string, params: unknown): void {
  if (method === 'chat/event') {
    const p = params as {
      event?: { type: string; [k: string]: unknown };
      turnId?: string;
      sessionId?: string;
      via?: string;
      relay?: unknown;
    };
    const ev = p.event;
    if (ev) {
      // Merge the envelope ids into the delivered event: handlers (e.g.
      // agentBackend.realAgentSend) correlate by turnId, and the daemon puts
      // turnId/sessionId on the NOTIFICATION, not inside the event itself.
      // Without this merge every handler's turnId filter drops all events.
      const merged = {
        ...ev,
        ...(p.turnId ? { turnId: p.turnId } : {}),
        ...(p.sessionId ? { sessionId: p.sessionId } : {}),
        ...(p.via ? { via: p.via } : {}),
        ...(p.relay ? { relay: p.relay } : {}),
      };
      for (const h of chatEventHandlers) safeNotify(method, () => h(merged));
    }
  }
  const generic = notificationHandlers.get(method);
  if (generic) for (const h of generic) safeNotify(method, () => h(params));
}

function onDaemonData(chunk: Buffer): void {
  rpcBuffer += chunk.toString('utf8');
  let nl: number;
  while ((nl = rpcBuffer.indexOf('\n')) >= 0) {
    const line = rpcBuffer.slice(0, nl).trim();
    rpcBuffer = rpcBuffer.slice(nl + 1);
    if (!line) continue;
    try {
      // parseMessage returns a { kind, message } WRAPPER — the payload
      // fields live on .message. (Reading them off the wrapper directly
      // silently dropped every response and notification.)
      const parsed = parseMessage(line);
      if (parsed.kind === 'response') {
        const msg = parsed.message as {
          id?: number | string;
          result?: unknown;
          error?: { message?: string };
        };
        if (msg.id !== undefined) {
          const p = pending.get(msg.id);
          if (p) {
            pending.delete(msg.id);
            if (msg.error) p.reject(new Error(msg.error.message ?? 'daemon RPC error'));
            else p.resolve(msg.result);
          }
        }
      } else if (parsed.kind === 'notification') {
        const msg = parsed.message as { method?: string; params?: unknown };
        dispatchDaemonNotification(msg.method ?? '', msg.params);
      }
    } catch {
      // Non-JSONRPC line (daemon logs go to stderr; ignore stdout noise)
    }
  }
  // SAFETY (audit M2): complete lines are drained above, so whatever
  // remains is ONE partial line. A peer streaming newline-free data
  // (buggy daemon build, stdout noise loop) would otherwise grow this
  // buffer without bound — drop it instead of eating main-process RAM.
  if (rpcBuffer.length > MAX_RPC_BUFFER) {
    console.error(
      `[sunday] daemon RPC buffer exceeded ${MAX_RPC_BUFFER} bytes without a newline — dropping partial line`,
    );
    rpcBuffer = '';
  }
}

let daemonSpawnAttempts: number[] = [];

/**
 * Circuit breaker: if the daemon keeps dying on startup, don't respawn in a
 * hot loop (each spawn is a full Electron process). Max 3 attempts per 60s;
 * after that fail fast until the window slides past.
 */
function daemonSpawnAllowed(): boolean {
  const now = Date.now();
  daemonSpawnAttempts = daemonSpawnAttempts.filter((t) => now - t < 60_000);
  return daemonSpawnAttempts.length < 3;
}

function ensureDaemon(): Promise<void> {
  if (daemonReady) return daemonReady;
  if (!daemonSpawnAllowed()) {
    return Promise.reject(
      new Error('sundayd failed to start repeatedly — giving up for now (circuit breaker). Restart Sunday to retry.'),
    );
  }
  daemonSpawnAttempts.push(Date.now());
  daemonReady = new Promise<void>((resolve, reject) => {
    const bin = daemonBin();
    if (!fs.existsSync(bin)) {
      reject(new Error(`sundayd not built at ${bin} — run pnpm --filter @sunday/sundayd build`));
      return;
    }
    // Spawn via the Electron binary with --sundayd-daemon: main.ts detects the
    // flag and runs the daemon bundle instead of creating IDE windows.
    // (Never spawn the binary WITHOUT the flag — that would launch another
    // full IDE, which spawns another, infinitely: the 100+ windows bug.)
    const proc = spawn(process.execPath, [bin, '--sundayd-daemon'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...daemonEnv(process.env, daemonBrowserEnabled), [DAEMON_BOOT_TOKEN_ENV]: BOOT_TOKEN },
    });
    daemonProc = proc;
    proc.stdout.on('data', onDaemonData);
    // Daemon logs go to stderr: kept (last 4 KB) so an unexpected exit says why.
    let stderrTail = '';
    proc.stderr.on('data', (d: Buffer) => {
      stderrTail = (stderrTail + d.toString('utf8')).slice(-4096);
    });
    proc.stdin.on('error', () => {
      // EPIPE class (audit L2): the daemon died mid-write. The exit/error
      // handlers own cleanup; an unhandled stdin 'error' would throw.
    });
    proc.on('error', (e) => {
      // Identity guard: a stale process must not clear the state of a
      // newer daemon that has already replaced it.
      if (daemonProc === proc) {
        daemonProc = null;
        daemonReady = null;
      }
      reject(e);
    });
    proc.on('exit', (code, signal) => {
      if (daemonProc === proc) {
        daemonProc = null;
        daemonReady = null;
        if (pending.size > 0 || code !== 0) {
          console.error(`[sundayd] exited (code ${code}, signal ${signal}); last output:\n${stderrTail.trim().split('\n').slice(-12).join('\n')}`);
        }
        for (const [, p] of pending) p.reject(new Error(`daemon exited (code ${code ?? signal})`));
        pending.clear();
      }
    });
    // Handshake: sunday/ping proves the daemon is up and speaking JSON-RPC.
    // The ping is written DIRECTLY onto the pending-RPC machinery — it must
    // NOT go through daemonRpc(): this executor runs synchronously BEFORE
    // `daemonReady` is assigned, so daemonRpc → ensureDaemon() would see
    // daemonReady === null, spawn again, and recurse until the spawn
    // circuit breaker rejected every daemon call (the daemon was
    // unreachable from the IDE because of exactly that).
    const pingId = rpcId++;
    const timeout = setTimeout(() => {
      pending.delete(pingId);
      // Hung-but-alive daemon (audit M1): the rejection used to stay
      // cached in daemonReady forever and the zombie process was never
      // killed, so every later RPC instantly failed until IDE restart.
      // Clear the cached state and kill the child — the next RPC then
      // respawns a fresh daemon (subject to the spawn circuit breaker).
      if (daemonProc === proc) {
        daemonProc = null;
        daemonReady = null;
      }
      for (const [, p] of pending) p.reject(new Error('daemon ping timeout'));
      pending.clear();
      try {
        proc.kill();
      } catch {
        // already dead
      }
      reject(new Error('daemon ping timeout'));
    }, 15000);
    pending.set(pingId, {
      resolve: () => {
        clearTimeout(timeout);
        resolve();
      },
      reject: (e) => {
        clearTimeout(timeout);
        reject(e);
      },
    });
    try {
      proc.stdin.write(JSON.stringify(createRequest(pingId, 'sunday/ping', {})) + '\n');
    } catch (e) {
      clearTimeout(timeout);
      pending.delete(pingId);
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  });
  return daemonReady;
}

/** Raw JSON-RPC call to the sundayd daemon. Rejects honestly when the daemon is down. */
export function daemonRpc(method: string, params: unknown, timeoutMs = 60000): Promise<unknown> {
  // Test hook: simulate "daemon unavailable" without spawning anything.
  // (The test asserts the honest-unavailable shape, not daemon behavior.)
  if (process.env.SUNDAY_DAEMON_UNAVAILABLE === '1') {
    return Promise.reject(new Error('daemon unavailable (SUNDAY_DAEMON_UNAVAILABLE=1)'));
  }
  return ensureDaemon().then(
    () =>
      new Promise<unknown>((resolve, reject) => {
        if (!daemonProc?.stdin) {
          reject(new Error('daemon not running'));
          return;
        }
        // SAFETY: cap in-flight RPCs — an unresponsive daemon must not let
        // the pending map (and its timers) grow without bound.
        if (pending.size >= 100) {
          reject(new Error('too many pending daemon RPCs — daemon overloaded'));
          return;
        }
        const id = rpcId++;
        pending.set(id, { resolve, reject });
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`daemon RPC timeout: ${method}`));
        }, timeoutMs);
        const origResolve = resolve;
        const origReject = reject;
        pending.set(id, {
          resolve: (v) => {
            clearTimeout(timer);
            origResolve(v);
          },
          reject: (e) => {
            clearTimeout(timer);
            origReject(e);
          },
        });
        daemonProc.stdin.write(JSON.stringify(createRequest(id, method, params)) + '\n');
      }),
  );
}
