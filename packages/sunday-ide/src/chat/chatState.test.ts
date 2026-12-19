import { describe, expect, it } from 'vitest';
import { INITIAL_CHAT, chatModelOptions, chatReducer, type ChatAction, type ChatState } from './chatState';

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
  const labels = [{ id: 'auto', label: 'Recommended model' }, { id: 'llama-3.1-8b', label: 'Llama 3.1 8B (fast)' }];

  it('offers cloud models with their names, then local ones', () => {
    const opts = chatModelOptions({ cloud: ['auto', 'llama-3.1-8b'], local: [{ id: 'ollama:qwen', label: 'Qwen' }], localOnly: false }, labels);
    expect(opts.map((o) => o.label)).toEqual(['Recommended model', 'Llama 3.1 8B (fast)', 'Qwen (local)']);
  });

  it('Local-only offers local models only', () => {
    const opts = chatModelOptions({ cloud: ['auto'], local: [{ id: 'ollama:qwen', label: 'Qwen' }], localOnly: true }, labels);
    expect(opts.map((o) => o.id)).toEqual(['ollama:qwen']);
    expect(chatModelOptions({ cloud: ['auto'], local: [], localOnly: true }, labels)).toEqual([]);
  });
});
