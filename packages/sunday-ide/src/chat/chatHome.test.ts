import { describe, expect, it } from 'vitest';
import { greeting, groupChats, initials, shortWhen } from './chatHome';

const at = (h: number) => new Date(2026, 11, 26, h, 30);

describe('the greeting', () => {
  it('follows the time of day', () => {
    expect(greeting(at(5))).toBe('Good morning');
    expect(greeting(at(11))).toBe('Good morning');
    expect(greeting(at(12))).toBe('Good afternoon');
    expect(greeting(at(16))).toBe('Good afternoon');
    expect(greeting(at(17))).toBe('Good evening');
    expect(greeting(at(2))).toBe('Good evening');
  });
  it('adds the account name, tidied, when there is one', () => {
    expect(greeting(at(9), '  Ada   Lovelace ')).toBe('Good morning, Ada Lovelace');
    expect(greeting(at(9), '   ')).toBe('Good morning');
  });
});

describe('how long ago a chat was used', () => {
  const now = new Date('2026-12-26T12:00:00Z');
  it('counts minutes, hours and days, then shows a date', () => {
    expect(shortWhen('2026-12-26T11:59:40Z', now)).toBe('just now');
    expect(shortWhen('2026-12-26T11:55:00Z', now)).toBe('5m ago');
    expect(shortWhen('2026-12-26T09:00:00Z', now)).toBe('3h ago');
    expect(shortWhen('2026-12-24T12:00:00Z', now)).toBe('2d ago');
    expect(shortWhen('2026-12-10T12:00:00Z', now)).toMatch(/^Dec (9|10|11)$/);
    expect(shortWhen('2025-06-10T12:00:00Z', now)).toMatch(/^Jun (9|10|11), 2025$/);
  });
  it('says nothing for a date it cannot read', () => {
    expect(shortWhen('not a date', now)).toBe('');
  });
});

describe('the sidebar groups', () => {
  it('puts pinned chats first and keeps the order inside each group', () => {
    const chats = [
      { id: 'a', pinned: false },
      { id: 'b', pinned: true },
      { id: 'c', pinned: false },
      { id: 'd', pinned: true },
    ];
    const g = groupChats(chats);
    expect(g.pinned.map((c) => c.id)).toEqual(['b', 'd']);
    expect(g.recent.map((c) => c.id)).toEqual(['a', 'c']);
  });
});

describe('the account initials', () => {
  it('takes the first letters of the first two words', () => {
    expect(initials('ada lovelace byron')).toBe('AL');
    expect(initials('Ada')).toBe('A');
    expect(initials('')).toBe('?');
    expect(initials(undefined)).toBe('?');
  });
});
