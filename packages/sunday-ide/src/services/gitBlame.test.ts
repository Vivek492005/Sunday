import { describe, expect, it, vi } from 'vitest';
import type { BlameLine } from '../../electron/preload';
import { BlameCache, blameInline, blameLabel, blameTooltip, commitDiffLabel, relativeTime, revisionsForLine } from './gitBlame';

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const s = (secondsAgo: number) => Math.floor(NOW / 1000) - secondsAgo;

const line = (over: Partial<BlameLine> = {}): BlameLine => ({
  sha: 'abcdef0123456789abcdef0123456789abcdef01',
  author: 'Alice',
  authorMail: 'alice@example.com',
  authorTime: s(3 * 86400),
  summary: 'Fix the total',
  path: 'src/a.ts',
  uncommitted: false,
  ...over,
});

describe('relativeTime', () => {
  it('words the age like VS Code', () => {
    expect(relativeTime(s(10), NOW)).toBe('just now');
    expect(relativeTime(s(60), NOW)).toBe('1 minute ago');
    expect(relativeTime(s(59 * 60), NOW)).toBe('59 minutes ago');
    expect(relativeTime(s(3600), NOW)).toBe('1 hour ago');
    expect(relativeTime(s(30 * 3600), NOW)).toBe('yesterday');
    expect(relativeTime(s(3 * 86400), NOW)).toBe('3 days ago');
    expect(relativeTime(s(45 * 86400), NOW)).toBe('1 month ago');
    expect(relativeTime(s(800 * 86400), NOW)).toBe('2 years ago');
    expect(relativeTime(s(-50), NOW)).toBe('just now'); // a clock ahead of ours
  });
});

describe('blame text', () => {
  it('says who changed the line and when, with the commit in the tooltip', () => {
    expect(blameLabel(line(), NOW)).toBe('Alice, 3 days ago');
    expect(blameTooltip(line(), NOW)).toBe('Fix the total\nAlice <alice@example.com>, 2026-12-17 (3 days ago)\nCommit abcdef01: click to see what it changed in this file');
    expect(blameInline(line(), NOW)).toBe('Alice, 3 days ago • Fix the total');
  });

  it('marks lines not committed yet', () => {
    const u = line({ uncommitted: true, author: 'Not Committed Yet' });
    expect(blameLabel(u, NOW)).toBe('You, not committed yet');
    expect(blameInline(u, NOW)).toBe('You, not committed yet');
    expect(blameTooltip(u, NOW)).toMatch(/not committed yet/);
  });
});

describe("a line's commit as a diff", () => {
  it('compares the file at the previous commit that touched it with this commit', () => {
    const l = line({ path: 'src/new.ts', previous: { sha: 'f'.repeat(40), path: 'src/old.ts' } });
    expect(revisionsForLine(l)).toEqual({ before: { sha: 'f'.repeat(40), path: 'src/old.ts' }, after: { sha: l.sha, path: 'src/new.ts' } });
    expect(commitDiffLabel(l)).toBe('abcdef01 · Fix the total');
  });

  it('has nothing before when the commit added the file', () => {
    expect(revisionsForLine(line()).before).toBeNull();
  });
});

describe('BlameCache', () => {
  it('runs git once per version of the text, and again after an edit', async () => {
    const fetch = vi.fn(async () => ({ ok: true as const, lines: [line()] }));
    const cache = new BlameCache(fetch);
    const [a, b] = await Promise.all([cache.get('/w/a.ts', 1, 'x'), cache.get('/w/a.ts', 1, 'x')]);
    expect(a).toEqual([line()]);
    expect(b).toBe(a);
    expect(await cache.get('/w/a.ts', 1, 'x')).toBe(a);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(cache.peek('/w/a.ts', 1)).toBe(a);
    expect(cache.peek('/w/a.ts', 2)).toBeUndefined();
    await cache.get('/w/a.ts', 2, 'xy');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('remembers that git had nothing (untracked file, no repository, an error)', async () => {
    const fetch = vi.fn(async () => ({ ok: false as const, reason: 'untracked', error: 'no such path' }));
    const cache = new BlameCache(fetch);
    expect(await cache.get('/w/new.ts', 1, '')).toBeNull();
    expect(cache.peek('/w/new.ts', 1)).toBeNull();
    const failing = new BlameCache(async () => {
      throw new Error('bridge gone');
    });
    expect(await failing.get('/w/a.ts', 1, '')).toBeNull();
  });
});
