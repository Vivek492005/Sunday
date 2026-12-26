import { describe, expect, it } from 'vitest';
import { INITIAL_CHAT, chatModelOptions, chatReducer, savableMessages, type ChatAction, type ChatState } from './chatState';

const run = (actions: ChatAction[], from: ChatState = INITIAL_CHAT): ChatState => actions.reduce(chatReducer, from);

describe('chatReducer', () => {
  it('a sent message gets a reply that streams in, then finishes', () => {
    const s = run([{ type: 'send', text: '  Hi there ' }, { type: 'delta', text: 'Hel' }, { type: 'delta', text: 'lo' }]);
    expect(s.busy).toBe(true);
    expect(s.messages.map((m) => [m.role, m.text, m.status])).toEqual([
      ['user', 'Hi there', 'done'],
      ['assistant', 'Hello', 'streaming'],
    ]);
    const done = chatReducer(s, { type: 'done', text: 'Hello!' });
    expect(done.busy).toBe(false);
    expect(done.messages[1]).toMatchObject({ text: 'Hello!', status: 'done' });
  });

  it('ignores empty messages and a second send while a reply is written', () => {
    expect(run([{ type: 'send', text: '   ' }]).messages).toHaveLength(0);
    const s = run([{ type: 'send', text: 'one' }, { type: 'send', text: 'two' }]);
    expect(s.messages.map((m) => m.text)).toEqual(['one', '']);
  });

  it('Stop keeps what came so far and does not show an error', () => {
    const s = run([{ type: 'send', text: 'q' }, { type: 'delta', text: 'partial' }, { type: 'stop' }, { type: 'error', text: 'turn cancelled', kind: 'other' }]);
    expect(s.busy).toBe(false);
    expect(s.messages[1]).toMatchObject({ text: 'partial', status: 'stopped' });
    expect(s.messages[1].errorKind).toBeUndefined();
  });

  it('an error replaces an empty reply, or follows a partial one', () => {
    const empty = run([{ type: 'send', text: 'q' }, { type: 'error', text: 'Sign in to use Sunday', kind: 'signin' }]);
    expect(empty.messages[1]).toMatchObject({ text: 'Sign in to use Sunday', status: 'error', errorKind: 'signin' });
    const partial = run([{ type: 'send', text: 'q' }, { type: 'delta', text: 'Half' }, { type: 'error', text: 'Connection lost.', kind: 'offline' }]);
    expect(partial.messages[1].text).toBe('Half\n\nConnection lost.');
  });

  it('late pieces after the reply ended change nothing; New chat clears', () => {
    const s = run([{ type: 'send', text: 'q' }, { type: 'done', text: 'A' }, { type: 'delta', text: 'late' }]);
    expect(s.messages[1].text).toBe('A');
    const cleared = chatReducer(s, { type: 'reset' });
    expect(cleared.messages).toHaveLength(0);
    expect(cleared.nextId).toBe(s.nextId);
  });
});

describe('chatModelOptions', () => {
  const cloud = [
    { id: 'auto', label: 'Recommended model', group: 'sunday' as const },
    { id: 'openrouter:anthropic/claude-sonnet-5.6', label: 'Claude Sonnet 5.6 · $2 / $10', group: 'openrouter-key' as const },
  ];

  it('offers the cloud models the main process lists, then local ones in their own group', () => {
    const opts = chatModelOptions({ cloud, local: [{ id: 'ollama:qwen', label: 'Qwen' }], localOnly: false });
    expect(opts.map((o) => [o.id, o.group])).toEqual([
      ['auto', 'sunday'],
      ['openrouter:anthropic/claude-sonnet-5.6', 'openrouter-key'],
      ['ollama:qwen', 'local'],
    ]);
    expect(opts.map((o) => o.label)).toEqual(['Recommended model', 'Claude Sonnet 5.6 · $2 / $10', 'Qwen']);
  });

  it('Local-only offers local models only', () => {
    const opts = chatModelOptions({ cloud, local: [{ id: 'ollama:qwen', label: 'Qwen' }], localOnly: true });
    expect(opts.map((o) => o.id)).toEqual(['ollama:qwen']);
    expect(chatModelOptions({ cloud, local: [], localOnly: true })).toEqual([]);
  });
});

describe('saved chats in the chat state', () => {
  it('a loaded chat replaces the conversation, even while a reply was being written', () => {
    const busy = run([{ type: 'send', text: 'old' }, { type: 'delta', text: 'par' }]);
    const s = chatReducer(busy, {
      type: 'load',
      messages: [
        { role: 'user', text: 'Hi' },
        { role: 'assistant', text: 'Hello', status: 'done' },
        { role: 'user', text: 'More' },
        { role: 'assistant', text: 'Half', status: 'stopped' },
      ],
    });
    expect(s.busy).toBe(false);
    expect(s.stopping).toBe(false);
    expect(s.messages.map((m) => [m.role, m.text, m.status])).toEqual([
      ['user', 'Hi', 'done'],
      ['assistant', 'Hello', 'done'],
      ['user', 'More', 'done'],
      ['assistant', 'Half', 'stopped'],
    ]);
    // Ids keep counting up, so React never reuses an old row's key.
    expect(new Set(s.messages.map((m) => m.id)).size).toBe(4);
    expect(Math.min(...s.messages.map((m) => m.id))).toBeGreaterThanOrEqual(busy.nextId);
    // The next message carries on from the loaded ones.
    const next = chatReducer(s, { type: 'send', text: 'Go on' });
    expect(next.messages).toHaveLength(6);
  });

  it('keeps the user messages and finished or stopped replies, not errors or a reply in progress', () => {
    const s = run([
      { type: 'send', text: 'One' },
      { type: 'done', text: 'Reply one' },
      { type: 'send', text: 'Two' },
      { type: 'error', text: 'Sign in first', kind: 'signin' },
      { type: 'send', text: 'Three' },
      { type: 'delta', text: 'Wri' },
      { type: 'stop' },
      { type: 'done', text: 'Writ' },
      { type: 'send', text: 'Four' },
      { type: 'delta', text: 'still going' },
    ]);
    expect(savableMessages(s.messages)).toEqual([
      { role: 'user', text: 'One' },
      { role: 'assistant', text: 'Reply one', status: 'done' },
      { role: 'user', text: 'Two' },
      { role: 'user', text: 'Three' },
      { role: 'assistant', text: 'Writ', status: 'stopped' },
      { role: 'user', text: 'Four' },
    ]);
  });
});
