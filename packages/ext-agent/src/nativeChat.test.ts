// @sunday chat participant and the vscode.lm model provider, driven through a
// mocked `vscode` against a fake daemon bridge.
import { describe, expect, it, vi } from 'vitest';
import type { ChatEventNotification } from '@sunday/protocol';

// The chat participant's request handler, as the extension registers it.
type ChatHandler = (...args: any[]) => unknown;
const captured: { participant?: ChatHandler; lm?: any } = {};

vi.mock('vscode', () => {
  class LanguageModelTextPart {
    constructor(public value: string) {}
  }
  class ChatRequestTurn {
    constructor(public prompt: string) {}
  }
  class ChatResponseMarkdownPart {
    constructor(public value: { value: string }) {}
  }
  class ChatResponseTurn {
    constructor(public response: ChatResponseMarkdownPart[]) {}
  }
  return {
    Uri: { joinPath: () => ({ fsPath: '/icon.svg' }) },
    chat: {
      createChatParticipant: (_id: string, handler: ChatHandler) => {
        captured.participant = handler;
        return { dispose() {} };
      },
    },
    lm: {
      registerLanguageModelChatProvider: (_vendor: string, provider: unknown) => {
        captured.lm = provider;
        return { dispose() {} };
      },
    },
    LanguageModelTextPart,
    LanguageModelChatMessageRole: { User: 1, Assistant: 2 },
    ChatRequestTurn,
    ChatResponseTurn,
    ChatResponseMarkdownPart,
  };
});

import * as vscode from 'vscode';
import { registerSundayChatParticipant } from './lmProvider.js';
import { registerSundayModelProvider } from './sundayModelProvider.js';

function fakeBridge(reply: string[]) {
  const listeners = new Set<(n: ChatEventNotification) => void>();
  const emit = (event: ChatEventNotification['event']) => {
    for (const l of [...listeners]) l({ turnId: 't1', sessionId: 's1', event });
  };
  return {
    sessionCreate: vi.fn(async () => ({ session: { id: 's1' } })),
    sessionClose: vi.fn(async () => ({ ok: true })),
    chatCancel: vi.fn(async () => ({ ok: true })),
    onChatEvent: (l: (n: ChatEventNotification) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    chatSend: vi.fn(async (_params: unknown) => {
      setTimeout(() => {
        for (const d of reply) emit({ type: 'text-delta', delta: d });
        emit({ type: 'turn-end', finishReason: 'stop' });
      }, 1);
      return { turnId: 't1' };
    }),
  };
}

const context = { extensionUri: {}, subscriptions: [] as unknown[] } as unknown as vscode.ExtensionContext;
const token = { isCancellationRequested: false } as vscode.CancellationToken;

describe('@sunday chat participant', () => {
  it('answers through the daemon, read-only, with earlier turns as context', async () => {
    const bridge = fakeBridge(['Mango ', 'is yellow.']);
    registerSundayChatParticipant(context, {
      ensureBridge: async () => bridge,
      getCwd: () => '/ws',
      getSelectedModel: () => 'auto',
      log: () => undefined,
    });
    const md: string[] = [];
    const stream = { markdown: (s: string) => md.push(s), progress: vi.fn() };
    const v = vscode as any;
    const history = [
      new v.ChatRequestTurn('name a fruit'),
      new v.ChatResponseTurn([new v.ChatResponseMarkdownPart({ value: 'mango' })]),
    ];
    await captured.participant!({ prompt: 'its colour?', command: undefined }, { history }, stream, token);
    expect(md.join('')).toBe('Mango is yellow.');
    const sent = bridge.chatSend.mock.calls[0]![0] as any;
    expect(sent.mode).toBe('architect');
    expect(sent.model).toBeUndefined(); // Auto = the daemon's default
    expect(sent.message[0].text).toContain('Assistant: mango');
    expect(sent.message[0].text).toMatch(/its colour\?$/);
    expect(bridge.sessionClose).toHaveBeenCalledWith('s1');
  });

  it('says why when the agent cannot start', async () => {
    registerSundayChatParticipant(context, {
      ensureBridge: async () => {
        throw new Error('sundayd not found');
      },
      getCwd: () => '/ws',
      getSelectedModel: () => 'auto',
      log: () => undefined,
    });
    const md: string[] = [];
    await captured.participant!({ prompt: 'hi' }, { history: [] }, { markdown: (s: string) => md.push(s), progress: vi.fn() }, token);
    expect(md.join('')).toMatch(/sundayd not found/);
    expect(md.join('')).not.toMatch(/starting up/);
  });
});

describe('Sunday vscode.lm model provider', () => {
  it('streams the reply as text parts, read-only, with the chosen model', async () => {
    const bridge = fakeBridge(['4']);
    registerSundayModelProvider(context, { ensureBridge: async () => bridge, getCwd: () => '/ws', log: () => undefined });
    const parts: string[] = [];
    const v = vscode as any;
    await captured.lm.provideLanguageModelChatResponse(
      { id: 'qwen-2.5-coder-32b' },
      [{ role: v.LanguageModelChatMessageRole.User, content: [new v.LanguageModelTextPart('2+2?')] }],
      {},
      { report: (p: { value: string }) => parts.push(p.value) },
      token,
    );
    expect(parts.join('')).toBe('4');
    const sent = bridge.chatSend.mock.calls[0]![0] as any;
    expect(sent.mode).toBe('architect');
    expect(sent.model).toBe('openrouter:qwen/qwen-2.5-coder-32b-instruct');
    expect(sent.message[0].text).toBe('2+2?');
  });
});

describe('extension wiring (source check: extension.ts needs VS Code to load)', () => {
  it('gives native chat a real bridge and Mission Control the browser panel sessions', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('./extension.ts', import.meta.url), 'utf8');
    // The old casts promised a chat() method HostBridge never had.
    expect(src).not.toMatch(/as unknown as \{ chat/);
    expect(src).toMatch(/registerSundayChatParticipant\(context, \{\s*ensureBridge,\s*getCwd: nativeChatCwd,/);
    expect(src).toMatch(/registerSundayModelProvider\(context, \{\s*ensureBridge,\s*getCwd: nativeChatCwd,/);
    expect(src).toMatch(/getBrowserSessions: \(\) => browserProvider\?\.sessions\(\) \?\? \[\],/);
    expect(src).toMatch(/await browserProvider\?\.closeSession\(\);/);
  });
});
