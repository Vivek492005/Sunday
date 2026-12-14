import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBatcher, isIgnored } from './fileWatcher.js';

afterEach(() => vi.useRealTimers());

describe('createBatcher', () => {
  it('flushes each path once per window, capped at max', () => {
    vi.useFakeTimers();
    const flushes: string[][] = [];
    const b = createBatcher((p) => flushes.push(p), 300, 2);
    b.add('a');
    b.add('a');
    b.add('b');
    b.add('c');
    expect(flushes).toEqual([]);
    vi.advanceTimersByTime(300);
    expect(flushes).toEqual([['a', 'b']]);
  });
  it('drops pending paths on cancel', () => {
    vi.useFakeTimers();
    const flushes: string[][] = [];
    const b = createBatcher((p) => flushes.push(p), 300);
    b.add('a');
    b.cancel();
    vi.advanceTimersByTime(1000);
    expect(flushes).toEqual([]);
  });
});

describe('isIgnored', () => {
  it('ignores dependency, build and git object paths only', () => {
    expect(isIgnored('node_modules/x/i.js')).toBe(true);
    expect(isIgnored('pkg\\dist\\out.js')).toBe(true);
    expect(isIgnored('.git/objects/ab/cd')).toBe(true);
    expect(isIgnored('.git/HEAD')).toBe(false);
    expect(isIgnored('src/a.ts')).toBe(false);
  });
});
