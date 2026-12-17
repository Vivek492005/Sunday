import { describe, expect, it, vi } from 'vitest';
import type { ChatEventNotification } from '@sunday/protocol';
import { formatChatPrompt, streamBridgeChat, type ChatBridge } from './bridgeChat.js';

type Ev = ChatEventNotification['event'];

/** A fake daemon: plays `script` for each sent message, some events before chatSend resolves. */
function fakeBridge(script: Ev[], opts: { early?: number } = {}) {
  const listeners = new Set<(n: ChatEventNotification) => void>();
  const emit = (sessionId: string, event: Ev) => {
    for (const l of [...listeners]) l({ turnId: 'turn-1', sessionId, event });
  };
  const bridge = {
    sessionCreate: vi.fn(async () => ({ session: { id: 'sess-new' } })),
    sessionClose: vi.fn(async () => ({ ok: true })),
    chatCancel: vi.fn(async () => ({ ok: true })),
    onChatEvent: vi.fn((l: (n: ChatEventNotification) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    }),
    chatSend: vi.fn(async (p: { sessionId: string }) => {
      // Another session's events must be ignored.
      emit('other-session', { type: 'text-delta', delta: 'WRONG' });
      const early = opts.early ?? 0;
      for (const e of script.slice(0, early)) emit(p.sessionId, e);
      setTimeout(() => {
        for (const e of script.slice(early)) emit(p.sessionId, e);
      }, 5);
      return { turnId: 'turn-1' };
    }),
    listeners,
  };
  return bridge;
}

async function collect(it: AsyncIterable<string>): Promise<string> {
  let s = '';
  for await (const c of it) s += c;
  return s;
}

describe('formatChatPrompt', () => {
  it('sends a lone question as is', () => {
    expect(formatChatPrompt([{ role: 'user', content: ' What is 2+2? ' }])).toBe('What is 2+2?');
  });

  it('quotes earlier turns above the last user message', () => {
    const p = formatChatPrompt([
      { role: 'user', content: 'name a fruit' },
      { role: 'assistant', content: 'mango' },
      { role: 'user', content: 'its colour?' },
    ]);
    expect(p).toBe(
      'Earlier in this conversation:\n\nUser: name a fruit\n\nAssistant: mango\n\nAnswer this message:\n\nits colour?',
    );
  });

  it('refuses a conversation with no user message', () => {
    expect(() => formatChatPrompt([{ role: 'assistant', content: 'hi' }])).toThrow(/No user message/);
  });
});

describe('streamBridgeChat', () => {
  const done: Ev = { type: 'turn-end', finishReason: 'stop' };

  it('streams the answer in read-only mode and closes the session', async () => {
    const b = fakeBridge([{ type: 'text-delta', delta: 'Hello' }, { type: 'text-delta', delta: ' there' }, done]);
    const text = await collect(
      streamBridgeChat(b as unknown as ChatBridge, {
        cwd: '/ws',
        model: 'groq:llama',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    );
    expect(text).toBe('Hello there');
    expect(b.sessionCreate).toHaveBeenCalledWith({ cwd: '/ws' });
    expect(b.chatSend).toHaveBeenCalledWith({
      sessionId: 'sess-new',
      message: [{ type: 'text', text: 'hi' }],
      mode: 'architect',
      model: 'groq:llama',
    });
    expect(b.sessionClose).toHaveBeenCalledWith('sess-new');
    expect(b.chatCancel).not.toHaveBeenCalled();
    expect(b.listeners.size).toBe(0);
  });

  it('keeps events that arrive before chatSend returns', async () => {
    const b = fakeBridge([{ type: 'text-delta', delta: 'fast ' }, { type: 'text-delta', delta: 'reply' }, done], {
      early: 1,
    });
    const text = await collect(streamBridgeChat(b as unknown as ChatBridge, { cwd: '/ws', messages: [{ role: 'user', content: 'q' }] }));
    expect(text).toBe('fast reply');
  });

  it('throws the daemon error and still closes the session', async () => {
    const b = fakeBridge([{ type: 'text-delta', delta: 'part' }, { type: 'turn-error', code: 500, message: 'model down' }]);
    await expect(
      collect(streamBridgeChat(b as unknown as ChatBridge, { cwd: '/ws', messages: [{ role: 'user', content: 'q' }] })),
    ).rejects.toThrow('model down');
    expect(b.sessionClose).toHaveBeenCalledWith('sess-new');
    expect(b.listeners.size).toBe(0);
  });

  it('stops the turn when cancelled, and closes the session', async () => {
    const b = fakeBridge([{ type: 'text-delta', delta: 'a' }]); // never ends
    let cancelled = false;
    const chunks: string[] = [];
    for await (const c of streamBridgeChat(b as unknown as ChatBridge, {
      cwd: '/ws',
      messages: [{ role: 'user', content: 'q' }],
      isCancelled: () => cancelled,
    })) {
      chunks.push(c);
      cancelled = true;
    }
    expect(chunks).toEqual(['a']);
    expect(b.chatCancel).toHaveBeenCalledWith('turn-1');
    expect(b.sessionClose).toHaveBeenCalledWith('sess-new');
  });

  it('stops the turn when the caller breaks out early', async () => {
    const b = fakeBridge([{ type: 'text-delta', delta: 'a' }, { type: 'text-delta', delta: 'b' }]);
    for await (const _c of streamBridgeChat(b as unknown as ChatBridge, { cwd: '/ws', messages: [{ role: 'user', content: 'q' }] })) {
      break;
    }
    expect(b.chatCancel).toHaveBeenCalledWith('turn-1');
    expect(b.listeners.size).toBe(0);
  });

  it('shows a loop-guard stop as text', async () => {
    const b = fakeBridge([
      {
        type: 'loop-guard-paused',
        kind: 'repeated-failure',
        count: 3,
        message: 'the same command failed 3 times',
        action: 'pause',
        suggestedActions: [],
      },
      done,
    ]);
    const text = await collect(streamBridgeChat(b as unknown as ChatBridge, { cwd: '/ws', messages: [{ role: 'user', content: 'q' }] }));
    expect(text).toBe('\n\n**Sunday stopped this turn:** the same command failed 3 times');
  });
});
