import { describe, expect, it } from 'vitest';
import type { ChatEventNotification } from '@sunday/protocol';
import { BudgetTracker, type BudgetEvent, type BudgetLimit, type BudgetScope } from './budgetStore.js';
import { TaskLedger, type TaskRecord } from './ledger.js';
import { TurnSpendFeed, budgetPausedMessage } from './turnSpend.js';

type Ev = ChatEventNotification['event'];
const n = (turnId: string, event: Ev): ChatEventNotification => ({ turnId, sessionId: 's1', event });
const text: Ev = { type: 'text-delta', delta: 'hi' };
const call: Ev = { type: 'tool-call', call: { id: 'c1', name: 'read_file', arguments: {} } };
const result: Ev = {
  type: 'tool-result',
  result: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] },
} as Ev;
const usage: Ev = { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } };
const end = (finishReason: 'stop' | 'cancelled' | 'error' | 'max-steps' = 'stop'): Ev => ({
  type: 'turn-end',
  finishReason,
});

function setup(limits: Partial<Record<BudgetScope, BudgetLimit>> = {}) {
  const tracker = new BudgetTracker(limits);
  const ledger = new TaskLedger();
  const records: TaskRecord[] = [];
  const shown: BudgetEvent[] = [];
  const cancelled: string[] = [];
  const feed = new TurnSpendFeed({
    recordSpend: (k) => tracker.recordSpend(k),
    resetTask: () => tracker.reset('task'),
    recordTask: (r) => {
      records.push(r);
      ledger.record(r);
    },
    onBudgetEvents: (evs) => shown.push(...evs),
    cancelTurn: (id) => cancelled.push(id),
    getModel: () => 'sunday-free',
    now: () => 42,
  });
  return { tracker, ledger, records, shown, cancelled, feed };
}

describe('TurnSpendFeed', () => {
  it('counts one request for a plain answer and records the task', () => {
    const { tracker, records, feed } = setup({ session: { hard: 100 } });
    for (const e of [text, text, usage, end()]) feed.handle(n('t1', e));
    expect(tracker.getSpent('session')).toBe(1);
    expect(records).toEqual([{ id: 't1', model: 'sunday-free', requests: 1, success: true, at: 42 }]);
  });

  it('counts a new request each time the model answers after tool results', () => {
    const { tracker, records, feed } = setup({ day: { hard: 100 } });
    // request 1: tool call; request 2: another tool call; request 3: the answer
    const events = [call, usage, result, call, usage, result, text, usage, end()];
    for (const e of events) feed.handle(n('t1', e));
    expect(tracker.getSpent('day')).toBe(3);
    expect(records[0]?.requests).toBe(3);
  });

  it('still separates requests when the provider sends no usage events', () => {
    const { tracker, feed } = setup({ session: { hard: 100 } });
    for (const e of [call, result, call, result, text, end()]) feed.handle(n('t1', e));
    expect(tracker.getSpent('session')).toBe(3);
  });

  it('counts a model call that follows another without tool results (hook feedback)', () => {
    const { tracker, feed } = setup({ session: { hard: 100 } });
    for (const e of [text, usage, text, usage, end()]) feed.handle(n('t1', e));
    expect(tracker.getSpent('session')).toBe(2);
  });

  it('shows a soft warning once the soft limit is reached', () => {
    const { shown, cancelled, feed } = setup({ session: { soft: 2, hard: 10 } });
    for (const e of [call, usage, result, text, usage, end()]) feed.handle(n('t1', e));
    expect(shown).toEqual([{ type: 'soft-warning', scope: 'session', spent: 2, limit: 2 }]);
    expect(cancelled).toEqual([]);
  });

  it('stops the turn when it reaches a hard limit, and only once', () => {
    const { tracker, shown, cancelled, feed } = setup({ session: { hard: 2 } });
    for (const e of [call, usage, result, call, usage, result, text]) feed.handle(n('t1', e));
    expect(cancelled).toEqual(['t1']);
    expect(shown.filter((e) => e.type === 'hard-pause')).toHaveLength(1);
    expect(tracker.pausedScopes()).toEqual(['session']);
  });

  it('gives every turn a fresh task limit, so a task pause does not block the next task', () => {
    const { tracker, cancelled, feed } = setup({ task: { hard: 2 } });
    for (const e of [call, usage, result, call, usage, result]) feed.handle(n('t1', e));
    expect(cancelled).toEqual(['t1']);
    feed.handle(n('t1', end('cancelled')));
    expect(tracker.pausedScopes()).toEqual([]);
    feed.handle(n('t2', text));
    expect(tracker.getSpent('task')).toBe(1);
  });

  it('keeps a session pause after the turn ends, so the next send is refused', () => {
    const { tracker, feed } = setup({ session: { hard: 1 } });
    for (const e of [text, usage, end()]) feed.handle(n('t1', e));
    expect(tracker.pausedScopes()).toEqual(['session']);
    expect(budgetPausedMessage(tracker.pausedScopes())).toMatch(/budget paused \(session\).*Continue Budget/);
  });

  it('records failed and cancelled turns as unsuccessful', () => {
    const { records, feed } = setup();
    for (const e of [text, end('cancelled')]) feed.handle(n('a', e));
    feed.handle(n('b', text));
    feed.handle(n('b', { type: 'turn-error', code: 500, message: 'boom' }));
    expect(records.map((r) => [r.id, r.requests, r.success])).toEqual([
      ['a', 1, false],
      ['b', 1, false],
    ]);
  });

  it('tracks two turns at once without mixing their counts', () => {
    const { records, feed } = setup();
    feed.handle(n('a', call));
    feed.handle(n('b', text));
    feed.handle(n('a', result));
    feed.handle(n('a', text));
    feed.handle(n('b', end()));
    feed.handle(n('a', end()));
    expect(records.map((r) => [r.id, r.requests])).toEqual([
      ['b', 1],
      ['a', 2],
    ]);
  });

  it('listens to the bridge it is attached to, and stops when detached', () => {
    const { tracker, feed } = setup({ session: { hard: 100 } });
    const listeners = new Set<(x: ChatEventNotification) => void>();
    const bridge = {
      onChatEvent(l: (x: ChatEventNotification) => void) {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    };
    feed.attach(bridge);
    for (const l of listeners) l(n('t1', text));
    expect(tracker.getSpent('session')).toBe(1);
    // Re-attaching the same bridge (every sidecar status change does) keeps the turn.
    feed.attach(bridge);
    expect(listeners.size).toBe(1);
    expect(feed.requestsFor('t1')).toBe(1);
    feed.attach(undefined);
    expect(listeners.size).toBe(0);
  });
});

describe('extension wiring (source check: extension.ts needs VS Code to load)', () => {
  it('feeds every bridge to the spend feed, from one attach path, and gates the chat view', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../extension.ts', import.meta.url), 'utf8');
    // One place creates bridges, so no start path skips the feeds or the hosted token.
    expect(src.match(/new HostBridge\(/g)).toHaveLength(1);
    expect(src).toMatch(/return bridge \?\? attachBridge\(rpc\);/);
    expect(src).toMatch(/spendFeed\.attach\(bridge\);/);
    expect(src).toMatch(/getPausedScopes: \(\) => budgetTracker\.pausedScopes\(\),\s*log,\s*\}\);/);
  });
});
