import { describe, expect, it } from 'vitest';
import { linePieces, lineWindow } from './searchView';

describe('lineWindow', () => {
  it('drops leading spaces and trailing ones', () => {
    expect(lineWindow('    const x = 1;   ', 10)).toEqual({ start: 4, text: 'const x = 1;', cut: false });
  });
  it('brings a far match into view', () => {
    const line = `${'a'.repeat(100)}NEEDLE tail`;
    const w = lineWindow(line, 100);
    expect(w.cut).toBe(true);
    expect(w.text.startsWith('a'.repeat(20) + 'NEEDLE')).toBe(true);
  });
  it('never cuts an emoji in half', () => {
    const line = `${'a'.repeat(59)}😀${'b'.repeat(30)}X`;
    const first = line.indexOf('X');
    const w = lineWindow(line, first);
    expect(w.text.charCodeAt(0) >= 0xdc00 && w.text.charCodeAt(0) <= 0xdfff).toBe(false);
  });
});

describe('linePieces', () => {
  it('splits text and matches, shifted by the window', () => {
    const w = lineWindow('  foo bar foo', 2);
    expect(linePieces(w, [{ start: 2, end: 5 }, { start: 10, end: 13, replacement: 'x' }])).toEqual([
      { text: 'foo', match: true, replacement: undefined },
      { text: ' bar ' },
      { text: 'foo', match: true, replacement: 'x' },
    ]);
  });
  it('skips matches outside the window', () => {
    const w = { start: 5, text: 'hello', cut: true };
    expect(linePieces(w, [{ start: 0, end: 3 }, { start: 6, end: 8 }])).toEqual([
      { text: 'h' },
      { text: 'el', match: true, replacement: undefined },
      { text: 'lo' },
    ]);
  });
});
