// A turn that stops part way through a batch of tool calls must not leave
// calls without results: OpenAI, Anthropic and most providers reject such a
// history, so every later turn in the session would fail.
import { describe, expect, it } from 'vitest';
import { toolDefinitionSchema, type ChatEvent } from '@sunday/protocol';
import {
  MockChatProvider,
  ProviderRegistry,
  type ChatChunk,
  type ChatRequest,
  type ProviderMessage,
} from '@sunday/gateway';
import { ToolRegistry, type Tool } from '@sunday/tools';
import { AgentLoop } from './loop.js';
import { PolicyGate } from './policy.js';
import type { StoredSession } from './sessions.js';
import { closeUnansweredToolCalls, NOT_RUN_TEXT } from './tool-history.js';

/** Like a real provider: refuses a history with an unanswered tool call. */
class StrictProvider extends MockChatProvider {
  readonly seen: ProviderMessage[][] = [];
  override async *chat(req: ChatRequest): AsyncIterable<ChatChunk> {
    this.seen.push(structuredClone(req.messages));
    const problem = unanswered(req.messages);
    if (problem) throw new Error(`400: tool call ${problem} has no tool result`);
    yield* super.chat(req);
  }
}

/** Id of the first tool call with no tool message right after its batch. */
function unanswered(messages: ProviderMessage[]): string | undefined {
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role !== 'assistant' || !m.toolCalls?.length) continue;
    const answered = new Set<string>();
    for (let j = i + 1; j < messages.length && messages[j].role === 'tool'; j++) {
      answered.add((messages[j] as { toolCallId: string }).toolCallId);
    }
    const missing = m.toolCalls.find((c) => !answered.has(c.id));
    if (missing) return missing.id;
  }
  return undefined;
}

const call = (id: string, name = 'read_file'): ChatChunk => ({
  type: 'tool-call',
  call: { id, name, arguments: { path: `/${id}.ts` } },
});
const done: ChatChunk = { type: 'done', finishReason: 'stop' };
const say = (delta: string): ChatChunk => ({ type: 'text-delta', delta });

function newSession(): StoredSession {
  const now = new Date().toISOString();
  return { id: 's1', title: 't', createdAt: now, updatedAt: now, messages: [] };
}

function setup(scripts: ChatChunk[][], onExecute?: (name: string) => void) {
  const reg = new ToolRegistry();
  const executed: string[] = [];
  for (const name of ['read_file', 'list_dir']) {
    const tool: Tool = {
      definition: toolDefinitionSchema.parse({
        name,
        description: `${name} (test double)`,
        parameters: { type: 'object', properties: {}, additionalProperties: true },
      }),
      execute: async () => {
        executed.push(name);
        onExecute?.(name);
        return { output: `${name} ok` };
      },
    };
    reg.register(tool);
  }
  const provider = new StrictProvider({ scripts, id: 'mock' });
  const providers = new ProviderRegistry();
  providers.register(provider);
  const events: ChatEvent[] = [];
  return { reg, providers, provider, events, executed };
}

describe('closeUnansweredToolCalls', () => {
  it('adds a "not run" result for each call without one, after the answered ones', () => {
    const messages: ProviderMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'go' }] },
      {
        role: 'assistant',
        content: [],
        toolCalls: [
          { id: 'a', name: 'read_file', arguments: {} },
          { id: 'b', name: 'read_file', arguments: {} },
          { id: 'c', name: 'list_dir', arguments: {} },
        ],
      },
      { role: 'tool', toolCallId: 'a', content: [{ type: 'text', text: 'ok' }] },
      { role: 'user', content: [{ type: 'text', text: 'next' }] },
    ];
    expect(closeUnansweredToolCalls(messages)).toBe(2);
    expect(messages.map((m) => (m.role === 'tool' ? `tool:${m.toolCallId}` : m.role))).toEqual([
      'user',
      'assistant',
      'tool:a',
      'tool:b',
      'tool:c',
      'user',
    ]);
    expect(messages[3]).toEqual({ role: 'tool', toolCallId: 'b', content: [{ type: 'text', text: NOT_RUN_TEXT }] });
    expect(unanswered(messages)).toBeUndefined();
  });

  it('repairs every broken batch and leaves complete ones alone', () => {
    const batch = (ids: string[]): ProviderMessage => ({
      role: 'assistant',
      content: [],
      toolCalls: ids.map((id) => ({ id, name: 'read_file', arguments: {} })),
    });
    const result = (id: string): ProviderMessage => ({ role: 'tool', toolCallId: id, content: [{ type: 'text', text: 'ok' }] });
    const messages: ProviderMessage[] = [batch(['x']), batch(['y1', 'y2']), result('y1'), result('y2'), batch(['z'])];
    expect(closeUnansweredToolCalls(messages)).toBe(2);
    expect(messages).toHaveLength(7);
    expect(unanswered(messages)).toBeUndefined();
    expect(closeUnansweredToolCalls(messages)).toBe(0);
  });
});

describe('a turn that stops part way keeps the session usable', () => {
  it('cancel during the first of two calls: both get results and the next turn works', async () => {
    const ctl = new AbortController();
    const s = setup(
      [[call('c1'), call('c2', 'list_dir'), done], [say('second turn'), done]],
      () => ctl.abort(),
    );
    const loop = new AgentLoop(
      { tools: s.reg, providers: s.providers },
      { event: (_s, _t, e) => s.events.push(e) },
      { policy: new PolicyGate(), defaultModel: 'mock:mock-model' },
    );
    const session = newSession();
    await loop.runTurn('t1', session, 'go', { model: 'mock:mock-model', signal: ctl.signal });
    expect(s.events.some((e) => e.type === 'turn-error')).toBe(true);
    expect(s.executed).toEqual(['read_file']);
    expect(unanswered(session.messages)).toBeUndefined();

    const events2: ChatEvent[] = [];
    const loop2 = new AgentLoop(
      { tools: s.reg, providers: s.providers },
      { event: (_s, _t, e) => events2.push(e) },
      { policy: new PolicyGate(), defaultModel: 'mock:mock-model' },
    );
    await loop2.runTurn('t2', session, 'again', { model: 'mock:mock-model' });
    expect(events2.find((e) => e.type === 'turn-error')).toBeUndefined();
    expect(events2).toContainEqual({ type: 'text-delta', delta: 'second turn' });
    expect(events2.at(-1)).toMatchObject({ type: 'turn-end' });
  });

  it('loop guard stops a batch: the blocked call gets a result', async () => {
    const same = { type: 'tool-call', call: { id: '', name: 'read_file', arguments: { path: '/stuck.ts' } } };
    const s = setup([
      [{ ...same, call: { ...same.call, id: 'k1' } } as ChatChunk],
      [{ ...same, call: { ...same.call, id: 'k2' } } as ChatChunk],
      [{ ...same, call: { ...same.call, id: 'k3' } } as ChatChunk],
      [done],
    ]);
    const loop = new AgentLoop(
      { tools: s.reg, providers: s.providers },
      { event: (_s, _t, e) => s.events.push(e) },
      { policy: new PolicyGate(), defaultModel: 'mock:mock-model' },
    );
    const session = newSession();
    await loop.runTurn('t1', session, 'go', { model: 'mock:mock-model' });
    expect(s.events.some((e) => e.type === 'loop-guard-paused')).toBe(true);
    expect(unanswered(session.messages)).toBeUndefined();
  });

  it('a session saved broken by an older version is repaired before the next request', async () => {
    const s = setup([[say('fine'), done]]);
    const session = newSession();
    session.messages.push(
      { role: 'user', content: [{ type: 'text', text: 'old turn' }] },
      { role: 'assistant', content: [], toolCalls: [{ id: 'old1', name: 'read_file', arguments: {} }] },
    );
    const loop = new AgentLoop(
      { tools: s.reg, providers: s.providers },
      { event: (_s, _t, e) => s.events.push(e) },
      { policy: new PolicyGate(), defaultModel: 'mock:mock-model' },
    );
    await loop.runTurn('t1', session, 'hello', { model: 'mock:mock-model' });
    expect(s.events.find((e) => e.type === 'turn-error')).toBeUndefined();
    const sent = s.provider.seen[0];
    expect(sent.map((m) => m.role)).toEqual(expect.arrayContaining(['assistant', 'tool', 'user']));
    expect(unanswered(sent)).toBeUndefined();
  });
});
