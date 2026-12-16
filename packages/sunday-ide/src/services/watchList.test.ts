import { describe, expect, it } from 'vitest';
import { addWatch, loadWatches, removeWatch, saveWatches, watchText, WATCH_KEY } from './watchList';

describe('watch list', () => {
  it('adds trimmed expressions once and removes them', () => {
    let l = addWatch([], '  i * 2 ');
    l = addWatch(l, 'i * 2');
    l = addWatch(l, '   ');
    l = addWatch(l, 'total');
    expect(l).toEqual(['i * 2', 'total']);
    expect(removeWatch(l, 'i * 2')).toEqual(['total']);
  });
  it('caps the list at 50', () => {
    let l: string[] = [];
    for (let i = 0; i < 60; i++) l = addWatch(l, `x${i}`);
    expect(l).toHaveLength(50);
  });
  it('shows the value, the error, or "not available" while running', () => {
    expect(watchText({ ok: true, result: '42', variablesReference: 0 }, true)).toEqual({ text: '42', error: false });
    expect(watchText({ ok: false, error: 'ReferenceError: y is not defined' }, true)).toEqual({ text: 'ReferenceError: y is not defined', error: true });
    expect(watchText(undefined, false)).toEqual({ text: 'not available', error: false });
  });
  it('persists and ignores corrupt storage', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    saveWatches(['a', 'b'], storage);
    expect(loadWatches(storage)).toEqual(['a', 'b']);
    mem.set(WATCH_KEY, '{not json');
    expect(loadWatches(storage)).toEqual([]);
    mem.set(WATCH_KEY, JSON.stringify(['ok', 3, '', 'fine']));
    expect(loadWatches(storage)).toEqual(['ok', 'fine']);
  });
});
