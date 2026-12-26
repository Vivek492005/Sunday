/**
 * Sunday Chat's saved conversations: one JSON file per chat in
 * ~/.sunday-ide/chats, on this computer only. The window lists them in its
 * sidebar (Pinned, then Recents), searches them, and reopens one where it
 * left off: each chat keeps the id of the agent daemon's session that holds
 * the model's side of the conversation.
 *
 * Nothing here is sent anywhere. Ids are generated here and checked on every
 * call, so a renderer-supplied id can never name a file outside the folder.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export type SavedRole = 'user' | 'assistant';
export type SavedStatus = 'done' | 'stopped';

export interface SavedMessage {
  role: SavedRole;
  text: string;
  /** Assistant replies only: a reply the user stopped is kept, marked so. */
  status?: SavedStatus;
}

export interface SavedChat {
  id: string;
  title: string;
  /** True once the user renamed it: the title then never follows the first message again. */
  titleSet: boolean;
  createdAt: string;
  updatedAt: string;
  pinned: boolean;
  /** The agent daemon's session for this chat, to continue it. */
  sessionId?: string;
  messages: SavedMessage[];
}

export interface ChatSummary {
  id: string;
  title: string;
  updatedAt: string;
  pinned: boolean;
  /** The start of the first reply, for cards and search results. */
  preview: string;
}

export interface ChatSearchHit extends ChatSummary {
  /** The text around the first match, when it is in the messages rather than the title. */
  snippet?: string;
}

export const MAX_MESSAGES = 400;
export const MAX_MESSAGE_CHARS = 100_000;
export const MAX_TITLE_CHARS = 80;
const ID_RE = /^[a-f0-9-]{36}$/;
const SESSION_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

/** A chat's title from its first message: one line, no extra spaces, at most 60 characters. */
export function titleFrom(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (!line) return 'New chat';
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
}

function previewOf(messages: readonly SavedMessage[]): string {
  const reply = messages.find((m) => m.role === 'assistant' && m.text.trim());
  const text = (reply?.text ?? '').replace(/[#*_`>[\]()]/g, '').replace(/\s+/g, ' ').trim();
  return text.length > 140 ? `${text.slice(0, 139).trimEnd()}…` : text;
}

/** Only real messages are kept: known roles, text, a stopped reply marked; failed replies are not saved. */
export function cleanMessages(input: unknown): SavedMessage[] {
  if (!Array.isArray(input)) return [];
  const out: SavedMessage[] = [];
  for (const raw of input) {
    const m = raw as { role?: unknown; text?: unknown; status?: unknown };
    if ((m?.role !== 'user' && m?.role !== 'assistant') || typeof m.text !== 'string') continue;
    const text = m.text.slice(0, MAX_MESSAGE_CHARS);
    if (!text.trim()) continue;
    if (m.role === 'user') out.push({ role: 'user', text });
    else if (m.status === 'done' || m.status === 'stopped') out.push({ role: 'assistant', text, status: m.status });
  }
  return out.slice(-MAX_MESSAGES);
}

export function isChatId(id: unknown): id is string {
  return typeof id === 'string' && ID_RE.test(id);
}

export interface ChatHistoryDeps {
  dir: string;
  now?: () => Date;
  newId?: () => string;
}

export function createChatHistory(deps: ChatHistoryDeps) {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? randomUUID;
  const fileOf = (id: string) => path.join(deps.dir, `${id}.json`);

  function read(id: string): SavedChat | null {
    if (!isChatId(id)) return null;
    try {
      const c = JSON.parse(fs.readFileSync(fileOf(id), 'utf8')) as Partial<SavedChat>;
      if (c.id !== id || typeof c.title !== 'string' || !Array.isArray(c.messages)) return null;
      return {
        id,
        title: c.title,
        titleSet: c.titleSet === true,
        createdAt: typeof c.createdAt === 'string' ? c.createdAt : new Date(0).toISOString(),
        updatedAt: typeof c.updatedAt === 'string' ? c.updatedAt : new Date(0).toISOString(),
        pinned: c.pinned === true,
        ...(typeof c.sessionId === 'string' && SESSION_RE.test(c.sessionId) ? { sessionId: c.sessionId } : {}),
        messages: cleanMessages(c.messages),
      };
    } catch {
      return null;
    }
  }

  function write(chat: SavedChat): void {
    fs.mkdirSync(deps.dir, { recursive: true, mode: 0o700 });
    const file = fileOf(chat.id);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(chat), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  const summary = (c: SavedChat): ChatSummary => ({
    id: c.id,
    title: c.title,
    updatedAt: c.updatedAt,
    pinned: c.pinned,
    preview: previewOf(c.messages),
  });

  function all(): SavedChat[] {
    let names: string[];
    try {
      names = fs.readdirSync(deps.dir);
    } catch {
      return [];
    }
    const chats: SavedChat[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const c = read(name.slice(0, -5));
      if (c) chats.push(c);
    }
    return chats.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  return {
    /** Every saved chat, newest first. */
    list(): ChatSummary[] {
      return all().map(summary);
    },

    get(id: unknown): SavedChat | null {
      return isChatId(id) ? read(id) : null;
    },

    /**
     * Saves a conversation after a reply. A new chat (no id, or an unknown
     * one) is made only once it has a reply; until the user renames it, its
     * title follows its first message. Returns null when there is nothing to keep.
     */
    save(input: { id?: unknown; sessionId?: unknown; messages: unknown }): ChatSummary | null {
      const messages = cleanMessages(input.messages);
      const existing = isChatId(input.id) ? read(input.id) : null;
      if (!existing && !messages.some((m) => m.role === 'assistant')) return null;
      if (messages.length === 0) return existing ? summary(existing) : null;
      const firstUser = messages.find((m) => m.role === 'user');
      const at = now().toISOString();
      const sessionId = typeof input.sessionId === 'string' && SESSION_RE.test(input.sessionId) ? input.sessionId : existing?.sessionId;
      const chat: SavedChat = {
        id: existing?.id ?? newId(),
        title: existing?.titleSet ? existing.title : titleFrom(firstUser?.text ?? ''),
        titleSet: existing?.titleSet ?? false,
        createdAt: existing?.createdAt ?? at,
        updatedAt: at,
        pinned: existing?.pinned ?? false,
        ...(sessionId ? { sessionId } : {}),
        messages,
      };
      write(chat);
      return summary(chat);
    },

    rename(id: unknown, title: unknown): ChatSummary | null {
      const c = isChatId(id) ? read(id) : null;
      if (!c || typeof title !== 'string') return null;
      const t = title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS);
      if (!t) return null;
      const next = { ...c, title: t, titleSet: true };
      write(next);
      return summary(next);
    },

    /** Pinning does not change the order of Recents: it only moves the chat to Pinned. */
    setPinned(id: unknown, pinned: unknown): ChatSummary | null {
      const c = isChatId(id) ? read(id) : null;
      if (!c) return null;
      const next = { ...c, pinned: pinned === true };
      write(next);
      return summary(next);
    },

    /** Deletes the chat's file; returns its daemon session id, so that can be deleted too. */
    remove(id: unknown): { removed: boolean; sessionId?: string } {
      const c = isChatId(id) ? read(id) : null;
      if (!c) return { removed: false };
      fs.rmSync(fileOf(c.id), { force: true });
      return { removed: true, ...(c.sessionId ? { sessionId: c.sessionId } : {}) };
    },

    /** Chats whose title or messages contain the words, newest first. */
    search(query: unknown): ChatSearchHit[] {
      const q = typeof query === 'string' ? query.replace(/\s+/g, ' ').trim().toLowerCase() : '';
      if (!q) return all().map(summary);
      const hits: ChatSearchHit[] = [];
      for (const c of all()) {
        if (c.title.toLowerCase().includes(q)) {
          hits.push(summary(c));
          continue;
        }
        for (const m of c.messages) {
          const flat = m.text.replace(/\s+/g, ' ');
          const at = flat.toLowerCase().indexOf(q);
          if (at < 0) continue;
          const from = Math.max(0, at - 40);
          const to = Math.min(flat.length, at + q.length + 60);
          hits.push({ ...summary(c), snippet: `${from > 0 ? '…' : ''}${flat.slice(from, to).trim()}${to < flat.length ? '…' : ''}` });
          break;
        }
      }
      return hits;
    },
  };
}

export type ChatHistory = ReturnType<typeof createChatHistory>;
