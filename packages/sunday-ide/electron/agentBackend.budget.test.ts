/**
 * The desktop IDE charges budgets by the model requests a turn really makes
 * (counted from the daemon's chat events by the shared TurnSpendFeed), not
 * by an estimate made before the turn. Failed turns are charged too, and a
 * turn that crosses a hard limit is cancelled in the daemon.
 *
 * daemonClient is mocked; the budget tracker, ledger and feed are real.
 * SUNDAY_IDE_DIR points at a temp folder so nothing touches the real home.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

// Each test reloads the whole agent backend (vi.resetModules): about a
// second alone, several when the full suite runs in parallel. The default 5 s
// limit then fails the test on load, not on logic, and a timed-out test keeps
// using the next test's daemon stand-in. Give the reload room.
vi.setConfig({ testTimeout: 30_000 });

type ChatEvent = { type: string; [k: string]: unknown };
type ChatHandler = (ev: ChatEvent) => void;
type RpcImpl = (method: string, params: unknown) => Promise<unknown>;

vi.mock('./daemonClient.js', () => ({
  daemonRpc: vi.fn(),
  addChatEventHandler: vi.fn(),
  removeChatEventHandler: vi.fn(),
}));

const realIdeDir = process.env.SUNDAY_IDE_DIR;
const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sunday-budget-'));

afterEach(() => {
  for (const f of fs.readdirSync(fakeHome)) fs.rmSync(path.join(fakeHome, f), { recursive: true, force: true });
});
afterAll(() => {
  if (realIdeDir === undefined) delete process.env.SUNDAY_IDE_DIR;
  else process.env.SUNDAY_IDE_DIR = realIdeDir;
  fs.rmSync(fakeHome, { recursive: true, force: true });
});

interface Harness {
  backend: typeof import('./agentBackend.js');
  rpc: { method: string; params: unknown }[];
  emit(ev: ChatEvent): void;
  waitForHandler(): Promise<void>;
}

async function load(budgets?: unknown): Promise<Harness> {
  const dir = fs.mkdtempSync(path.join(fakeHome, 'ide-'));
  if (budgets !== undefined) fs.writeFileSync(path.join(dir, 'budgets.json'), JSON.stringify(budgets));
  process.env.SUNDAY_IDE_DIR = dir;
  vi.resetModules();
  const dc = await import('./daemonClient.js');
  const handlers = new Set<ChatHandler>();
  const rpc: { method: string; params: unknown }[] = [];
  let turns = 0;
  const impl: RpcImpl = async (method, params) => {
    rpc.push({ method, params });
    if (method === 'session/create') return { id: 'sess-1' };
    if (method === 'chat/send') return { turnId: `turn-${++turns}` };
    if (method === 'chat/cancel') return { ok: true };
    throw new Error(`unexpected RPC ${method}`);
  };
  (dc.daemonRpc as unknown as { mockImplementation(fn: RpcImpl): void }).mockImplementation(impl);
  (dc.addChatEventHandler as unknown as { mockImplementation(fn: (h: ChatHandler) => void): void }).mockImplementation((h) => {
    handlers.add(h);
  });
  (dc.removeChatEventHandler as unknown as { mockImplementation(fn: (h: ChatHandler) => void): void }).mockImplementation((h) => {
    handlers.delete(h);
  });
  const backend = await import('./agentBackend.js');
  return {
    backend,
    rpc,
    emit: (ev) => {
      for (const h of [...handlers]) h(ev);
    },
    waitForHandler: async () => {
      for (let i = 0; i < 200 && handlers.size === 0; i++) await new Promise((r) => setTimeout(r, 5));
      if (handlers.size === 0) throw new Error('agent event handler never registered');
    },
  };
}

/** One model request that calls a tool, then one that answers. */
function twoRequestTurn(h: Harness, turnId: string): void {
  h.emit({ type: 'text-delta', turnId, delta: 'Looking. ' });
  h.emit({ type: 'tool-call', turnId, call: { id: 'c1', name: 'read_file', arguments: { path: 'a.ts' } } });
  h.emit({ type: 'usage', turnId, usage: { inputTokens: 10, outputTokens: 5 } });
  h.emit({ type: 'tool-result', turnId, result: { toolCallId: 'c1', content: 'x' } });
  h.emit({ type: 'text-delta', turnId, delta: 'Done.' });
  h.emit({ type: 'usage', turnId, usage: { inputTokens: 20, outputTokens: 3 } });
  h.emit({ type: 'turn-end', turnId, finishReason: 'stop' });
}

describe('IDE budgets charge the requests a turn really makes', () => {
  it('a turn with two model requests is charged 2, whatever the message', async () => {
    const h = await load();
    // A long "refactor ... tests" message: the old estimate charged it several requests.
    const p = h.backend.realAgentSend({ message: 'refactor the auth module and add tests for login and signup', mode: 'auto', model: 'auto' });
    await h.waitForHandler();
    twoRequestTurn(h, 'turn-1');
    const r = await p;
    expect(r.content).toBe('Looking. Done.');
    expect(r.requestsUsed).toBe(2);
    const u = h.backend.getRealUsage();
    expect(u.taskSpend).toBe(2);
    expect(u.used).toBe(2);
    expect(u.costPerSuccessfulTask).toBe(2);
    // The ledger is saved with the real count.
    const saved = JSON.parse(fs.readFileSync(path.join(process.env.SUNDAY_IDE_DIR!, 'ledger.json'), 'utf8'));
    expect(saved).toMatchObject([{ id: 'turn-1', requests: 2, success: true, model: 'auto' }]);
  });

  it('a failed turn is still charged for the requests it made', async () => {
    const h = await load();
    const p = h.backend.realAgentSend({ message: 'hi', mode: 'auto', model: 'auto' });
    await h.waitForHandler();
    h.emit({ type: 'text-delta', turnId: 'turn-1', delta: 'Partial' });
    h.emit({ type: 'turn-error', turnId: 'turn-1', message: 'provider down' });
    await expect(p).rejects.toThrow('provider down');
    const u = h.backend.getRealUsage();
    expect(u.used).toBe(1);
    expect(u.costPerSuccessfulTask).toBeUndefined();
  });

  it('crossing a hard limit cancels the turn in the daemon and pauses the next send', async () => {
    const h = await load({ day: { soft: 1, hard: 2 } });
    const p = h.backend.realAgentSend({ message: 'go', mode: 'auto', model: 'auto' });
    await h.waitForHandler();
    twoRequestTurn(h, 'turn-1');
    const r = await p;
    expect(r.budgetPaused).toBe(true);
    expect(h.rpc.filter((c) => c.method === 'chat/cancel')).toEqual([{ method: 'chat/cancel', params: { turnId: 'turn-1' } }]);
    expect(h.backend.getRealUsage().pausedScopes).toEqual(['day']);
    await expect(h.backend.realAgentSend({ message: 'again', mode: 'auto', model: 'auto' })).rejects.toThrow('budget paused (day)');
    // "Continue" clears it.
    h.backend.continueBudget('day', 5);
    expect(h.backend.getRealUsage().pausedScopes).toEqual([]);
  });

  it('each turn is its own task: a task limit does not carry over to the next turn', async () => {
    // Without a reset per turn, the 4th request (in turn 2) would hit the hard limit.
    const h = await load({ task: { soft: 3, hard: 4 } });
    for (const turnId of ['turn-1', 'turn-2', 'turn-3']) {
      const p = h.backend.realAgentSend({ message: 'go', mode: 'auto', model: 'auto' });
      await h.waitForHandler();
      twoRequestTurn(h, turnId);
      await p;
    }
    // 6 requests in all, but never more than 2 in one task: no pause, no cancel.
    expect(h.backend.getRealUsage().used).toBe(6);
    expect(h.backend.getRealUsage().pausedScopes).toEqual([]);
    expect(h.rpc.some((c) => c.method === 'chat/cancel')).toBe(false);
  });
});
