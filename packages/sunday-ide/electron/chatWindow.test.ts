import { describe, expect, it } from 'vitest';
import { CHAT_MAX_MESSAGE, chatMessage, chatPageMatcher } from './chatWindow.js';

describe('chatPageMatcher', () => {
  const fileUrl = 'file:///C:/Program%20Files/Sunday/resources/app.asar/dist/chat.html';

  it('packaged: only dist/chat.html, not the IDE page or the web', () => {
    const isChat = chatPageMatcher({ isDev: false, devOrigin: 'http://localhost:5173', chatFileUrl: fileUrl, platform: 'win32' });
    expect(isChat(fileUrl)).toBe(true);
    expect(isChat('file:///c:/program files/sunday/resources/app.asar/dist/chat.html')).toBe(true);
    expect(isChat('file:///C:/Program%20Files/Sunday/resources/app.asar/dist/index.html')).toBe(false);
    expect(isChat('https://example.com/chat.html')).toBe(false);
    expect(isChat('not a url')).toBe(false);
  });

  it('dev: chat.html on the dev server only', () => {
    const isChat = chatPageMatcher({ isDev: true, devOrigin: 'http://localhost:5173', chatFileUrl: fileUrl });
    expect(isChat('http://localhost:5173/chat.html')).toBe(true);
    expect(isChat('http://localhost:5173/chat.html?x=1')).toBe(true);
    expect(isChat('http://localhost:5173/')).toBe(false);
    expect(isChat('http://localhost:5173/index.html')).toBe(false);
    expect(isChat('http://localhost:5174/chat.html')).toBe(false);
  });
});

describe('chatMessage', () => {
  it('accepts text, trimmed', () => {
    expect(chatMessage('  hello  ')).toEqual({ ok: true, text: 'hello' });
  });

  it('refuses empty, non-text and oversized messages', () => {
    expect(chatMessage('   ').ok).toBe(false);
    expect(chatMessage(42).ok).toBe(false);
    expect(chatMessage({ message: 'x' }).ok).toBe(false);
    expect(chatMessage('x'.repeat(CHAT_MAX_MESSAGE + 1)).ok).toBe(false);
    expect(chatMessage('x'.repeat(CHAT_MAX_MESSAGE)).ok).toBe(true);
  });
});
