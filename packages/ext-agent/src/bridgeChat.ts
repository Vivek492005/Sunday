// sunday-agent — one-shot chat replies over the daemon's chat protocol.
//
// VS Code's native chat (`@sunday`) and the `vscode.lm` model provider both
// need "send these messages, stream back the answer". The daemon speaks
// sessions and turns instead, so this module creates a fresh session, sends
// one message, streams the turn's text, and closes the session again.
//
// Both callers run the turn in read-only `architect` mode: another extension
// that calls Sunday as a language model must never write files or run
// commands through it. vscode-free and unit-tested.

import type { ChatEventNotification, ContentPart } from '@sunday/protocol';

/** The part of HostBridge this module uses. */
export interface ChatBridge {
  sessionCreate(params: { cwd: string }): Promise<{ session: { id: string } }>;
  sessionClose(sessionId: string): Promise<unknown>;
  chatSend(params: {
    sessionId: string;
    message: ContentPart[];
    model?: string;
    mode?: 'auto' | 'architect' | 'implementer' | 'reviewer';
  }): Promise<{ turnId: string }>;
  chatCancel(turnId: string): Promise<unknown>;
  onChatEvent(listener: (n: ChatEventNotification) => void): () => void;
}

export interface ChatTurnMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface BridgeChatRequest {
  /** Workspace folder the session reads from. */
  cwd: string;
  /** Daemon model ref; omitted = the daemon's default. */
  model?: string;
  /** The conversation so far; the last user message is the one answered. */
  messages: readonly ChatTurnMessage[];
  /** Polled between events; true stops the turn. */
  isCancelled?: () => boolean;
}

/**
 * One message for a fresh session: the last user message, with any earlier
 * turns quoted above it so the model keeps the thread.
 */
export function formatChatPrompt(messages: readonly ChatTurnMessage[]): string {
  const turns = messages.filter((m) => m.content.trim() !== '');
  let last = -1;
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i]!.role === 'user') {
      last = i;
      break;
    }
  }
  if (last < 0) throw new Error('No user message to answer.');
  const question = turns[last]!.content.trim();
  const earlier = turns.slice(0, last);
  if (earlier.length === 0) return question;
  const history = earlier
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.trim()}`)
    .join('\n\n');
  return `Earlier in this conversation:\n\n${history}\n\nAnswer this message:\n\n${question}`;
}

/**
 * Stream the answer to `req` as text chunks. Throws when the turn fails.
 * Always closes the session it created, including on cancel and error.
 */
export async function* streamBridgeChat(
  bridge: ChatBridge,
  req: BridgeChatRequest,
): AsyncGenerator<string, void, undefined> {
  const prompt = formatChatPrompt(req.messages);
  const { session } = await bridge.sessionCreate({ cwd: req.cwd });
  const sessionId = session.id;

  // Events can arrive before chatSend resolves, so listen first and queue
  // everything for this (brand-new) session.
  const queue: ChatEventNotification['event'][] = [];
  let wake: (() => void) | undefined;
  const unsubscribe = bridge.onChatEvent((n) => {
    if (n.sessionId !== sessionId) return;
    queue.push(n.event);
    wake?.();
  });

  let turnId: string | undefined;
  let finished = false;
  try {
    ({ turnId } = await bridge.chatSend({
      sessionId,
      message: [{ type: 'text', text: prompt }],
      mode: 'architect',
      ...(req.model ? { model: req.model } : {}),
    }));
    for (;;) {
      if (req.isCancelled?.()) return;
      const event = queue.shift();
      if (!event) {
        await new Promise<void>((resolve) => {
          wake = resolve;
          // Re-check cancellation even when no event comes.
          setTimeout(resolve, 250);
        });
        wake = undefined;
        continue;
      }
      if (event.type === 'text-delta') {
        if (event.delta) yield event.delta;
      } else if (event.type === 'loop-guard-paused') {
        yield `\n\n**Sunday stopped this turn:** ${event.message}`;
      } else if (event.type === 'turn-error') {
        finished = true;
        throw new Error(event.message);
      } else if (event.type === 'turn-end') {
        finished = true;
        return;
      }
    }
  } finally {
    unsubscribe();
    if (turnId && !finished) await bridge.chatCancel(turnId).catch(() => undefined);
    await bridge.sessionClose(sessionId).catch(() => undefined);
  }
}
