import type { AgentModelOption, PickerOption } from '../services/agentModels';
/**
 * The Sunday Chat window's conversation, as a pure reducer (tested).
 *
 * A reply streams into the last assistant message as it is written. Stop
 * keeps what came so far and marks it stopped; an error replaces an empty
 * reply with its explanation, or follows a partial one.
 */

export type ChatRole = 'user' | 'assistant';
export type ChatStatus = 'streaming' | 'done' | 'stopped' | 'error';

export interface ChatMessage {
  id: number;
  role: ChatRole;
  text: string;
  status: ChatStatus;
  /** For errors: signin | offline | local | budget | ... */
  errorKind?: string;
}

export interface ChatState {
  messages: ChatMessage[];
  /** True from Send until the reply ends. */
  busy: boolean;
  /** Stop was pressed for the reply being written. */
  stopping: boolean;
  nextId: number;
}

export const INITIAL_CHAT: ChatState = { messages: [], busy: false, stopping: false, nextId: 1 };

export type ChatAction =
  | { type: 'send'; text: string }
  | { type: 'delta'; text: string }
  | { type: 'done'; text: string }
  | { type: 'error'; text: string; kind?: string }
  | { type: 'stop' }
  | { type: 'reset' }
  /** Show a saved chat in place of the current one. */
  | { type: 'load'; messages: readonly SavedChatMessage[] };

/** A message as a saved chat keeps it (electron/chatHistory.ts). */
export interface SavedChatMessage {
  role: ChatRole;
  text: string;
  status?: 'done' | 'stopped';
}

function updateLast(state: ChatState, fn: (m: ChatMessage) => ChatMessage): ChatMessage[] {
  const last = state.messages[state.messages.length - 1];
  if (!last || last.role !== 'assistant' || last.status !== 'streaming') return state.messages;
  return [...state.messages.slice(0, -1), fn(last)];
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'send': {
      if (state.busy) return state;
      const text = action.text.trim();
      if (!text) return state;
      const user: ChatMessage = { id: state.nextId, role: 'user', text, status: 'done' };
      const reply: ChatMessage = { id: state.nextId + 1, role: 'assistant', text: '', status: 'streaming' };
      return { messages: [...state.messages, user, reply], busy: true, stopping: false, nextId: state.nextId + 2 };
    }
    case 'delta':
      if (!state.busy) return state;
      return { ...state, messages: updateLast(state, (m) => ({ ...m, text: m.text + action.text })) };
    case 'done':
      if (!state.busy) return state;
      return {
        ...state,
        busy: false,
        stopping: false,
        // The finished reply is the whole text; streamed pieces are only a preview of it.
        messages: updateLast(state, (m) => ({
          ...m,
          text: action.text || m.text,
          status: state.stopping ? 'stopped' : 'done',
        })),
      };
    case 'error':
      if (!state.busy) return state;
      if (state.stopping) {
        // Stopped by the user: keep what came, say nothing went wrong.
        return { ...state, busy: false, stopping: false, messages: updateLast(state, (m) => ({ ...m, status: 'stopped' })) };
      }
      return {
        ...state,
        busy: false,
        stopping: false,
        messages: updateLast(state, (m) =>
          m.text
            ? { ...m, text: `${m.text}\n\n${action.text}`, status: 'error', errorKind: action.kind }
            : { ...m, text: action.text, status: 'error', errorKind: action.kind },
        ),
      };
    case 'stop':
      return state.busy ? { ...state, stopping: true } : state;
    case 'reset':
      return { ...INITIAL_CHAT, nextId: state.nextId };
    case 'load': {
      let nextId = state.nextId;
      const messages: ChatMessage[] = action.messages.map((m) => ({
        id: nextId++,
        role: m.role,
        text: m.text,
        status: m.role === 'assistant' && m.status === 'stopped' ? 'stopped' : 'done',
      }));
      return { messages, busy: false, stopping: false, nextId };
    }
    default:
      return state;
  }
}

/**
 * The model choices to offer, in picker groups: the cloud models the main
 * process lists (free ones, plus paid ones with the user's own keys), then
 * local ones. Local-only offers local models only.
 */
export function chatModelOptions(models: {
  cloud: readonly AgentModelOption[];
  local: readonly { id: string; label: string }[];
  localOnly: boolean;
}): PickerOption[] {
  const local: PickerOption[] = models.local.map((m) => ({ id: m.id, label: m.label, group: 'local' }));
  if (models.localOnly) return local;
  return [...models.cloud.map((m) => ({ ...m })), ...local];
}

/**
 * The part of a conversation worth saving: the user's messages and the
 * replies that finished or were stopped. Errors and a reply still being
 * written are left out (they are not part of the model's conversation).
 */
export function savableMessages(messages: readonly ChatMessage[]): SavedChatMessage[] {
  const out: SavedChatMessage[] = [];
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', text: m.text });
    else if (m.status === 'done' || m.status === 'stopped') out.push({ role: 'assistant', text: m.text, status: m.status });
  }
  return out;
}
