/**
 * The Sunday Chat window: a plain conversation with Sunday's AI, apart from
 * the IDE (like a chat app). It has its own page (chat.html) and its own small
 * bridge (chatPreload.ts): it can send messages, read settings and sign in,
 * and nothing else. No files, terminal or agent tools reach it.
 *
 * Pure helpers here, so they can be tested without Electron.
 */
import { appPageMatcher } from './windowSecurity.js';

export const CHAT_PAGE = 'chat.html';

/** Longest message the window may send (about 25k words). */
export const CHAT_MAX_MESSAGE = 100_000;

/**
 * True for the chat window's own page only: chat.html from the dev server
 * while developing, the packaged dist/chat.html otherwise. The IDE's page
 * (index.html) is not the chat page.
 */
export function chatPageMatcher(opts: {
  isDev: boolean;
  devOrigin: string;
  chatFileUrl: string;
  platform?: NodeJS.Platform;
}): (url: string) => boolean {
  const packaged = appPageMatcher({
    isDev: false,
    devOrigin: opts.devOrigin,
    indexFileUrl: opts.chatFileUrl,
    platform: opts.platform,
  });
  return (url: string): boolean => {
    if (!opts.isDev) return packaged(url);
    try {
      const u = new URL(url);
      return u.origin === opts.devOrigin && u.pathname === `/${CHAT_PAGE}`;
    } catch {
      return false;
    }
  };
}

/** A chat message from the window, checked: text only, not empty, not huge. */
export function chatMessage(raw: unknown): { ok: true; text: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'A message must be text.' };
  const text = raw.trim();
  if (!text) return { ok: false, error: 'Type a message first.' };
  if (text.length > CHAT_MAX_MESSAGE) {
    return { ok: false, error: `That message is too long (over ${CHAT_MAX_MESSAGE.toLocaleString('en-US')} characters).` };
  }
  return { ok: true, text };
}
