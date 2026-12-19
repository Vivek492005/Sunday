/**
 * Sunday Chat sessions in agentBackend: the chat window gets its own daemon
 * session (kind 'chat'), apart from the IDE agent's; its reply streams to the
 * window as it is written; New chat starts over; Stop cancels the running turn.
 * daemonClient is mocked; the rest of agentBackend is the real code.
 */
import { describe, expect, it, vi } from 'vitest';

// Each test reloads the whole agent backend (vi.resetModules): about a
// second alone, several when the full suite runs in parallel. The default 5 s
// limit then fails the test on load, not on logic, and a timed-out test keeps
// using the next test's daemon stand-in. Give the reload room.
vi.setConfig({ testTimeout: 30_000 });

type ChatHandler = (ev: { type: string; [k: string]: unknown }) => void;
type RpcImpl = (method: string, params: unknown) => Promise<unknown>;

vi.mock('./daemonClient.js', () => ({
  daemonRpc: vi.fn(),
  addChatEventHandler: vi.fn(),
  removeChatEventHandler: vi.fn(),
}));

interface Harness {
  backend: typeof import('./agentBackend.js');
  emit(ev: { type: string; [k: string]: unknown }): void;
  handlerCount(): number;
}

async function loadBackend(rpcImpl: RpcImpl): Promise<Harness> {
  vi.resetModules();
  const dc = await import('./daemonClient.js');
  const handlers = new Set<ChatHandler>();
  const rpcMock = dc.daemonRpc as unknown as {
    mockImplementation: (fn: RpcImpl) => void;
  };
  rpcMock.mockImplementation(rpcImpl);
  const addMock = dc.addChatEventHandler as unknown as {
    mockImplementation: (fn: (h: ChatHandler) => void) => void;
  };
  addMock.mockImplementation((h) => {
    handlers.add(h);
  });
  const removeMock = dc.removeChatEventHandler as unknown as {
    mockImplementation: (fn: (h: ChatHandler) => void) => void;
  };
  removeMock.mockImplementation((h) => {
    handlers.delete(h);
  });
  const backend = await import('./agentBackend.js');
  return {
    backend,
    emit: (ev) => {
      for (const h of [...handlers]) h(ev);
    },
    handlerCount: () => handlers.size,
  };
}

async function waitForHandler(h: Harness): Promise<void> {
  for (let i = 0; i < 200 && h.handlerCount() === 0; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  if (h.handlerCount() === 0) throw new Error('agent event handler never registered');
}


describe('Sunday Chat sessions', () => {
  function rpcLog() {
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    let creates = 0;
    let turns = 0;
    const impl: RpcImpl = async (method, params) => {
      calls.push({ method, params: params as Record<string, unknown> });
      if (method === 'session/create') return { id: `sess-${++creates}` };
      if (method === 'chat/send') return { turnId: `turn-${++turns}` };
      if (method === 'chat/cancel') return {};
      throw new Error(`unexpected RPC ${method}`);
    };
    return { calls, impl };
  }

  it('uses its own chat session, streams the reply, and stays out of the IDE trace', async () => {
    const log = rpcLog();
    const h = await loadBackend(log.impl);
    const deltas: string[] = [];
    const p = h.backend.realAgentSend({ message: 'hi', mode: 'auto', model: 'auto', kind: 'chat', onDelta: (d) => deltas.push(d) });
    await waitForHandler(h);
    h.emit({ type: 'text-delta', turnId: 'turn-1', delta: 'Hel' });
    h.emit({ type: 'text-delta', turnId: 'turn-1', delta: 'lo' });
    h.emit({ type: 'turn-end', turnId: 'turn-1' });
    const r = await p;
    expect(r.content).toBe('Hello');
    expect(deltas).toEqual(['Hel', 'lo']);
    expect(log.calls.find((c) => c.method === 'session/create')?.params.kind).toBe('chat');
    expect(h.backend.getAgentTrace().turns).toHaveLength(0);

    // The IDE agent then gets a separate session, made without kind.
    const p2 = h.backend.realAgentSend({ message: 'fix it', mode: 'auto', model: 'auto' });
    await waitForHandler(h);
    h.emit({ type: 'turn-end', turnId: 'turn-2' });
    const r2 = await p2;
    expect(r2.sessionId).toBe('sess-2');
    const creates = log.calls.filter((c) => c.method === 'session/create');
    expect(creates[1].params.kind).toBeUndefined();
    expect(h.backend.getAgentTrace().turns).toHaveLength(1);
  });

  it('New chat starts a fresh chat session; the IDE session is kept', async () => {
    const log = rpcLog();
    const h = await loadBackend(log.impl);
    const turn = async (kind: 'chat' | undefined, turnId: string) => {
      const p = h.backend.realAgentSend({ message: 'x', mode: 'auto', model: 'auto', ...(kind ? { kind } : {}) });
      await waitForHandler(h);
      h.emit({ type: 'turn-end', turnId });
      return (await p).sessionId;
    };
    expect(await turn('chat', 'turn-1')).toBe('sess-1');
    expect(await turn(undefined, 'turn-2')).toBe('sess-2');
    expect(await turn('chat', 'turn-3')).toBe('sess-1');
    h.backend.resetChatSession();
    expect(await turn('chat', 'turn-4')).toBe('sess-3');
    expect(await turn(undefined, 'turn-5')).toBe('sess-2');
  });

  it('Stop cancels the running chat turn, and nothing once it has ended', async () => {
    const log = rpcLog();
    const h = await loadBackend(log.impl);
    const p = h.backend.realAgentSend({ message: 'long', mode: 'auto', model: 'auto', kind: 'chat' });
    await waitForHandler(h);
    await h.backend.cancelChatTurn();
    expect(log.calls.filter((c) => c.method === 'chat/cancel').map((c) => c.params.turnId)).toEqual(['turn-1']);
    h.emit({ type: 'turn-error', turnId: 'turn-1', message: 'cancelled' });
    await expect(p).rejects.toThrow('cancelled');
    await h.backend.cancelChatTurn();
    expect(log.calls.filter((c) => c.method === 'chat/cancel')).toHaveLength(1);
  });
});
