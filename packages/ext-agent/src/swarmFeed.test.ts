// The Swarm board used to stay empty: nothing fed it and "Stop all" did
// nothing. These tests drive SwarmFeed with orchestrator events and the
// provider with a fake webview.
import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({}));

import type { OrchestrationEvent } from '@sunday/protocol';
import { SwarmFeed, SwarmViewProvider, type SwarmEvent } from './swarmWebview.js';

function fakeBridge(titles: Record<string, string> | 'fail', delayMs = 0) {
  const listeners = new Set<(n: OrchestrationEvent) => void>();
  const status = vi.fn(async (runId: string) => {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (titles === 'fail') throw new Error('daemon gone');
    return {
      runId,
      status: 'running',
      units: Object.entries(titles).map(([id, title]) => ({ id, title, status: 'queued' })),
    };
  });
  return {
    bridge: {
      onOrchestrateEvent: (l: (n: OrchestrationEvent) => void) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      orchestrateStatus: status as never,
    },
    emit: (n: OrchestrationEvent) => listeners.forEach((l) => l(n)),
    listenerCount: () => listeners.size,
    status,
  };
}

describe('SwarmFeed', () => {
  it('turns orchestrator events into board cards with unit titles, in order', async () => {
    const pushed: SwarmEvent[] = [];
    const feed = new SwarmFeed((e) => pushed.push(e));
    const b = fakeBridge({ u1: 'Add login form', u2: 'Write tests' }, 20);
    feed.attach(b.bridge);
    b.emit({ runId: 'r1', unitId: 'u1', phase: 'queued' });
    b.emit({ runId: 'r1', unitId: 'u1', phase: 'started' });
    b.emit({ runId: 'r1', unitId: 'u2', phase: 'verifying', detail: 'running tests' });
    b.emit({ runId: 'r1', unitId: 'u1', phase: 'merged' });
    await feed.settled();
    expect(pushed.map((e) => [e.unitId, e.title, e.status])).toEqual([
      ['r1/u1', 'Add login form', 'queued'],
      ['r1/u1', 'Add login form', 'running'],
      ['r1/u2', 'Write tests', 'review'],
      ['r1/u1', 'Add login form', 'merged'],
    ]);
    expect(pushed[2].detail).toBe('running tests');
    expect(b.status).toHaveBeenCalledTimes(1);
  });

  it('ignores run-level events and falls back to unit ids without status', async () => {
    const pushed: SwarmEvent[] = [];
    const feed = new SwarmFeed((e) => pushed.push(e));
    const b = fakeBridge('fail');
    feed.attach(b.bridge);
    b.emit({ runId: 'r1', unitId: '', phase: 'planned' });
    b.emit({ runId: 'r1', unitId: 'u9', phase: 'conflicted' });
    b.emit({ runId: 'r1', unitId: 'u9', phase: 'failed', detail: 'tests failed' });
    await feed.settled();
    expect(pushed).toEqual([{ unitId: 'r1/u9', title: 'u9', status: 'failed', detail: 'tests failed' }]);
  });

  it('listens to one bridge at a time', () => {
    const feed = new SwarmFeed(() => undefined);
    const a = fakeBridge({});
    const b = fakeBridge({});
    feed.attach(a.bridge);
    feed.attach(b.bridge);
    expect(a.listenerCount()).toBe(0);
    expect(b.listenerCount()).toBe(1);
    feed.dispose();
    expect(b.listenerCount()).toBe(0);
  });
});

describe('SwarmViewProvider', () => {
  function fakeView() {
    let onMessage: (m: unknown) => void = () => undefined;
    const posted: unknown[] = [];
    const view = {
      webview: {
        options: {},
        html: '',
        cspSource: 'x',
        asWebviewUri: (u: unknown) => u,
        postMessage: async (m: unknown) => {
          posted.push(m);
          return true;
        },
        onDidReceiveMessage: (cb: (m: unknown) => void) => {
          onMessage = cb;
          return { dispose: () => undefined };
        },
      },
      onDidDispose: () => ({ dispose: () => undefined }),
    };
    return { view, posted, send: (m: unknown) => onMessage(m) };
  }

  it('replays cards that arrived while the board was closed', () => {
    const p = new SwarmViewProvider({ onStopAll: () => undefined });
    p.pushSwarmEvent({ unitId: 'r1/u1', title: 'Add login form', status: 'running' });
    const v = fakeView();
    p.resolveWebviewView(v.view as never);
    v.send({ command: 'ready' });
    expect(v.posted).toEqual([
      { type: 'sunday/swarm/event', event: { unitId: 'r1/u1', title: 'Add login form', status: 'running', detail: undefined } },
    ]);
  });

  it('"Stop all" calls the stop handler', () => {
    const onStopAll = vi.fn();
    const p = new SwarmViewProvider({ onStopAll });
    const v = fakeView();
    p.resolveWebviewView(v.view as never);
    v.send({ command: 'stopAll' });
    expect(onStopAll).toHaveBeenCalledTimes(1);
  });
});
