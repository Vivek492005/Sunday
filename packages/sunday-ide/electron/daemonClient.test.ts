/**
 * daemonClient regression tests — a fake daemon process speaks NDJSON
 * JSON-RPC over stdio. These guard two shipped bugs that made EVERY
 * daemon-backed IDE feature fail:
 *  1. ensureDaemon's handshake ping re-entered daemonRpc before
 *     daemonReady was assigned → recursive spawns → circuit breaker.
 *  2. onDaemonData read id/method off parseMessage's {kind, message}
 *     wrapper instead of .message → all responses/notifications dropped.
 */
import { EventEmitter } from 'node:events';
import { beforeAll, describe, expect, it, vi } from 'vitest';

class FakeStdin extends EventEmitter {
  lines: string[] = [];
  constructor(private readonly onLine: (line: string) => void) {
    super();
  }
  write(chunk: string): boolean {
    this.lines.push(chunk);
    for (const line of chunk.split('\n')) {
      if (line.trim()) this.onLine(line);
    }
    return true;
  }
}

class FakeDaemonProc extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  stdin: FakeStdin;
  killed = false;

  constructor() {
    super();
    this.stdin = new FakeStdin((line) => this.handle(line));
  }

  private emitLine(obj: unknown): void {
    queueMicrotask(() => {
      this.stdout.emit('data', Buffer.from(JSON.stringify(obj) + '\n', 'utf8'));
    });
  }

  private handle(line: string): void {
    let req: { id?: number; method?: string };
    try {
      req = JSON.parse(line) as { id?: number; method?: string };
    } catch {
      return;
    }
    if (req.id === undefined || !req.method) return;
    if (req.method === 'test/notify-then-respond') {
      // Envelope shape exactly as sundayd sends it: ids on the
      // notification, the event nested under `event`.
      this.emitLine({
        jsonrpc: '2.0',
        method: 'chat/event',
        params: {
          turnId: 'turn-42',
          sessionId: 'sess-7',
          event: { type: 'text-delta', delta: 'hello' },
        },
      });
      this.emitLine({
        jsonrpc: '2.0',
        method: 'orchestrate/event',
        params: { runId: 'run-1', unitId: 'u1', phase: 'started' },
      });
    }
    const result =
      req.method === 'sunday/ping' ? { ok: true, time: 'now' } : { echoed: req.method };
    this.emitLine({ jsonrpc: '2.0', id: req.id, result });
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

const fakeProc = new FakeDaemonProc();
const spawnMock = vi.fn(() => fakeProc);

vi.mock('node:child_process', () => ({ spawn: spawnMock }));

const { daemonRpc, addChatEventHandler, removeChatEventHandler, addNotificationHandler, removeNotificationHandler } =
  await import('./daemonClient.js');

describe('daemonClient (fake daemon)', () => {
  beforeAll(() => {
    delete process.env.SUNDAY_DAEMON_UNAVAILABLE;
  });

  it('resolves an RPC with the daemon result (response unwrapping)', async () => {
    const res = (await daemonRpc('session/list', {})) as { echoed?: string };
    expect(res.echoed).toBe('session/list');
  });

  it('spawns the daemon exactly once across sequential RPCs (no handshake recursion)', async () => {
    await daemonRpc('sunday/ping', {});
    await daemonRpc('session/list', {});
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it('delivers chat/event notifications with turnId/sessionId merged from the envelope', async () => {
    const seen: unknown[] = [];
    addChatEventHandler((ev) => seen.push(ev));
    await daemonRpc('test/notify-then-respond', {});
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      type: 'text-delta',
      delta: 'hello',
      turnId: 'turn-42',
      sessionId: 'sess-7',
    });
  });

  it('routes generic notifications (orchestrate/event) to registered handlers', async () => {
    const seen: unknown[] = [];
    addNotificationHandler('orchestrate/event', (p) => seen.push(p));
    await daemonRpc('test/notify-then-respond', {});
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ runId: 'run-1', unitId: 'u1', phase: 'started' });
  });

  it('a throwing notification handler is isolated: logged, swallowed, others still run (audit H2)', async () => {
    // Dispatch runs inside the daemon stdout 'data' callback — a throw
    // escaping it is an uncaught exception in the main process. The H2
    // chain was: missions.json save throws EPERM/ENOSPC mid-run → app
    // death. Handlers must be individually wrapped.
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const chatThrower = (): void => {
      throw new Error('simulated save failure');
    };
    const genericThrower = (): void => {
      throw new Error('simulated generic failure');
    };
    const chatSeen: unknown[] = [];
    const genericSeen: unknown[] = [];
    const chatRecorder = (ev: unknown): void => {
      chatSeen.push(ev);
    };
    const genericRecorder = (p: unknown): void => {
      genericSeen.push(p);
    };
    // Throwers registered FIRST: on the pre-fix code the first throw
    // aborted the whole dispatch loop and the recorders never ran.
    addChatEventHandler(chatThrower);
    addChatEventHandler(chatRecorder);
    addNotificationHandler('orchestrate/event', genericThrower);
    addNotificationHandler('orchestrate/event', genericRecorder);
    try {
      const res = (await daemonRpc('test/notify-then-respond', {})) as { echoed?: string };
      expect(res.echoed).toBe('test/notify-then-respond');
      expect(chatSeen).toHaveLength(1);
      expect(genericSeen).toHaveLength(1);
      expect(errSpy).toHaveBeenCalled();
    } finally {
      removeChatEventHandler(chatThrower);
      removeChatEventHandler(chatRecorder);
      removeNotificationHandler('orchestrate/event', genericThrower);
      removeNotificationHandler('orchestrate/event', genericRecorder);
      errSpy.mockRestore();
    }
  });
});

describe('daemonEnv', () => {
  it('never passes workspace trust to the daemon, keeps everything else', async () => {
    const { daemonEnv } = await import('./daemonClient.js');
    const env = daemonEnv({ PATH: '/bin', SUNDAY_WORKSPACE_TRUSTED: '1', HOME: '/h' });
    expect(env.SUNDAY_WORKSPACE_TRUSTED).toBeUndefined();
    expect(env.PATH).toBe('/bin');
    expect(env.HOME).toBe('/h');
  });

  it('runs the daemon bundle as plain Node (Electron main stdin is unusable)', async () => {
    const { daemonEnv } = await import('./daemonClient.js');
    expect(daemonEnv({ PATH: '/bin' }).ELECTRON_RUN_AS_NODE).toBe('1');
  });

  it('turns the agent browser on only from Sunday\'s setting, never from an inherited variable', async () => {
    const { daemonEnv } = await import('./daemonClient.js');
    expect(daemonEnv({ PATH: '/bin', SUNDAY_BROWSER_ENABLED: '1' }).SUNDAY_BROWSER_ENABLED).toBeUndefined();
    expect(daemonEnv({ PATH: '/bin', SUNDAY_BROWSER_ENABLED: '1' }, false).SUNDAY_BROWSER_ENABLED).toBeUndefined();
    expect(daemonEnv({ PATH: '/bin' }, true).SUNDAY_BROWSER_ENABLED).toBe('1');
  });

  it('started the daemon with the browser off, and says the running daemon must be told of a change', async () => {
    const { setDaemonBrowserEnabled } = await import('./daemonClient.js');
    const opts = (spawnMock.mock.calls[0] as unknown[] | undefined)?.[2] as { env?: NodeJS.ProcessEnv } | undefined;
    expect(opts?.env).toBeDefined();
    expect(opts?.env?.SUNDAY_BROWSER_ENABLED).toBeUndefined();
    // The fake daemon from the tests above is still running.
    expect(setDaemonBrowserEnabled(true)).toBe(true);
    expect(setDaemonBrowserEnabled(false)).toBe(true);
  });
});
