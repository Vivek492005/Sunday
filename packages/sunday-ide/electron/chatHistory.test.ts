import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_MESSAGES, cleanMessages, createChatHistory, isChatId, titleFrom } from './chatHistory.js';

describe('Sunday Chat history', () => {
  let dir: string;
  let clock: number;
  let ids: number;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunday-chats-'));
    clock = Date.parse('2026-12-26T10:00:00Z');
    ids = 0;
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const make = () =>
    createChatHistory({
      dir,
      now: () => new Date((clock += 60_000)),
      newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    });
  const turn = (q: string, a: string) => [
    { role: 'user', text: q },
    { role: 'assistant', text: a, status: 'done' },
  ];

  it('saves a chat once it has a reply, titled by its first message', () => {
    const h = make();
    expect(h.save({ messages: [{ role: 'user', text: 'hello' }] })).toBeNull();
    const s = h.save({ sessionId: 'sess-1', messages: turn('  Explain   recursion\nplease ', 'Recursion is a function calling itself.') });
    expect(s).toMatchObject({ title: 'Explain recursion please', pinned: false, preview: 'Recursion is a function calling itself.' });
    expect(h.get(s!.id)).toMatchObject({ sessionId: 'sess-1', messages: [{ role: 'user' }, { role: 'assistant', status: 'done' }] });
    expect(h.list().map((c) => c.id)).toEqual([s!.id]);
  });

  it('updates the same chat on later turns and keeps a rename', () => {
    const h = make();
    const s = h.save({ messages: turn('first question', 'first answer') })!;
    h.rename(s.id, '  My   notes  ');
    const again = h.save({ id: s.id, messages: [...turn('first question', 'first answer'), ...turn('second', 'two')] })!;
    expect(again.id).toBe(s.id);
    expect(again.title).toBe('My notes');
    expect(h.get(s.id)!.messages).toHaveLength(4);
    expect(h.list()).toHaveLength(1);
  });

  it('keeps the session id it had when a later save gives none', () => {
    const h = make();
    const s = h.save({ sessionId: 'sess-9', messages: turn('q', 'a') })!;
    h.save({ id: s.id, messages: [...turn('q', 'a'), ...turn('q2', 'a2')] });
    expect(h.get(s.id)!.sessionId).toBe('sess-9');
  });

  it('lists newest first, and pinning changes only the pinned flag', () => {
    const h = make();
    const a = h.save({ messages: turn('older', 'x') })!;
    const b = h.save({ messages: turn('newer', 'y') })!;
    expect(h.list().map((c) => c.title)).toEqual(['newer', 'older']);
    expect(h.setPinned(a.id, true)!.pinned).toBe(true);
    expect(h.list().map((c) => [c.title, c.pinned])).toEqual([
      ['newer', false],
      ['older', true],
    ]);
    expect(h.setPinned(b.id, 'yes')!.pinned).toBe(false);
  });

  it('deletes a chat and returns its session id to delete as well', () => {
    const h = make();
    const s = h.save({ sessionId: 'sess-2', messages: turn('q', 'a') })!;
    expect(h.remove(s.id)).toEqual({ removed: true, sessionId: 'sess-2' });
    expect(h.list()).toEqual([]);
    expect(h.remove(s.id)).toEqual({ removed: false });
  });

  it('searches titles and messages, with the text around a match', () => {
    const h = make();
    h.save({ messages: turn('Cooking pasta', 'Boil water with salt.') });
    h.save({ messages: turn('TCP vs UDP', 'TCP is reliable and ordered; UDP is not.') });
    expect(h.search('pasta').map((c) => c.title)).toEqual(['Cooking pasta']);
    const hit = h.search('RELIABLE');
    expect(hit.map((c) => c.title)).toEqual(['TCP vs UDP']);
    expect(hit[0].snippet).toContain('reliable');
    expect(h.search('nothing like this')).toEqual([]);
    expect(h.search('  ')).toHaveLength(2);
  });

  it('never touches a file outside its folder, whatever id it is given', () => {
    const h = make();
    // A chat file planted next to the folder, whose id points at it.
    const name = `${path.basename(dir)}-evil`;
    const outside = path.join(dir, '..', `${name}.json`);
    const planted = JSON.stringify({ id: `../${name}`, title: 'planted', titleSet: false, createdAt: '', updatedAt: '', pinned: false, messages: [] });
    fs.writeFileSync(outside, planted);
    try {
      for (const id of [`../${name}`, `..\\${name}`, '/etc/passwd', 'a'.repeat(36), '', null, 5]) {
        expect(h.get(id)).toBeNull();
        expect(h.remove(id)).toEqual({ removed: false });
        expect(h.rename(id, 'x')).toBeNull();
        expect(h.setPinned(id, true)).toBeNull();
      }
      expect(fs.readFileSync(outside, 'utf8')).toBe(planted);
      expect(isChatId(`../${name}`)).toBe(false);
      expect(isChatId('00000000-0000-4000-8000-000000000001')).toBe(true);
    } finally {
      fs.rmSync(outside, { force: true });
    }
  });

  it('skips files it cannot read instead of failing the list', () => {
    const h = make();
    h.save({ messages: turn('good', 'fine') });
    fs.writeFileSync(path.join(dir, '00000000-0000-4000-8000-00000000abcd.json'), '{not json');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
    expect(h.list().map((c) => c.title)).toEqual(['good']);
  });

  it('keeps only real messages: no failed replies, no empty text, capped in number', () => {
    expect(
      cleanMessages([
        { role: 'user', text: 'q' },
        { role: 'assistant', text: 'HTTP 403', status: 'error' },
        { role: 'assistant', text: 'partial', status: 'stopped' },
        { role: 'system', text: 'x' },
        { role: 'user', text: '   ' },
        { role: 'assistant', text: 'still writing', status: 'streaming' },
      ]),
    ).toEqual([
      { role: 'user', text: 'q' },
      { role: 'assistant', text: 'partial', status: 'stopped' },
    ]);
    const many = Array.from({ length: MAX_MESSAGES + 10 }, (_, i) => ({ role: 'user', text: `m${i}` }));
    const kept = cleanMessages(many);
    expect(kept).toHaveLength(MAX_MESSAGES);
    expect(kept[0].text).toBe('m10');
    expect(cleanMessages('nope')).toEqual([]);
  });

  it('titles: one line, at most 60 characters, never empty', () => {
    expect(titleFrom('a\n\nb')).toBe('a b');
    expect(titleFrom('x'.repeat(100))).toHaveLength(60);
    expect(titleFrom('   ')).toBe('New chat');
  });
});
