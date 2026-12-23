import { describe, expect, it } from 'vitest';
import { hintText, hoverText, isTextToken, MAX_PLACES, namePlaces, nextPlace, renameInLine } from './nextEditCore';

describe('renameInLine', () => {
  it('finds the name typed over, letter by letter as well as at once', () => {
    const before = 'const price = 2;';
    expect(renameInLine(before, 'const c = 2;')).toEqual({ oldName: 'price', newName: 'c', start: 6 });
    expect(renameInLine(before, 'const cost = 2;')).toEqual({ oldName: 'price', newName: 'cost', start: 6 });
  });

  it('finds a name changed in its middle or at its end', () => {
    expect(renameInLine('let userName = 1;', 'let userLabel = 1;')).toEqual({ oldName: 'userName', newName: 'userLabel', start: 4 });
    expect(renameInLine('f(total)', 'f(totals)')).toEqual({ oldName: 'total', newName: 'totals', start: 2 });
    expect(renameInLine('f(total)', 'f(tot)')).toEqual({ oldName: 'total', newName: 'tot', start: 2 });
  });

  it('keeps $ and _ as parts of a name', () => {
    expect(renameInLine('$el.x = _a1;', '$root.x = _a1;')).toEqual({ oldName: '$el', newName: '$root', start: 0 });
  });

  it('is not a rename: a new word, a deleted word, a number, two words, one letter', () => {
    expect(renameInLine('const price = 2;', 'const price = 2; x')).toBeNull();
    expect(renameInLine('a b c', 'a c')).toBeNull();
    expect(renameInLine('x = 22;', 'x = 33;')).toBeNull();
    expect(renameInLine('one two', 'uno dos')).toBeNull();
    expect(renameInLine('i = 0;', 'j = 0;')).toBeNull();
    expect(renameInLine('same', 'same')).toBeNull();
    expect(renameInLine('price', 'pri-ce')).toBeNull();
  });
});

describe('namePlaces', () => {
  const lines = ['const price = 2;', 'const tax = price * 0.1; // price', 'log(prices, price$, price);'];

  it('lists whole-word places only, 1-based, in order', () => {
    expect(namePlaces(lines, 'price')).toEqual([
      { line: 1, column: 7 },
      { line: 2, column: 13 },
      { line: 2, column: 29 },
      { line: 3, column: 21 },
    ]);
  });

  it('leaves out the places the editor calls strings or comments', () => {
    const notComment = (p: { line: number; column: number }) => !(p.line === 2 && p.column >= 26);
    expect(namePlaces(lines, 'price', notComment).map((p) => `${p.line}:${p.column}`)).toEqual(['1:7', '2:13', '3:21']);
  });

  it('stops at MAX_PLACES and refuses what is not a name', () => {
    expect(namePlaces(Array(MAX_PLACES + 20).fill('ab ab'), 'ab')).toHaveLength(MAX_PLACES);
    expect(namePlaces(['a.b a.b'], 'a.b')).toEqual([]);
  });
});

describe('nextPlace', () => {
  const places = [
    { line: 1, column: 7 },
    { line: 2, column: 13 },
    { line: 4, column: 1 },
  ];
  it('is the first place after the given one, further right on the same line counting', () => {
    expect(nextPlace(places, { line: 1, column: 7 })).toEqual({ line: 2, column: 13 });
    expect(nextPlace(places, { line: 2, column: 1 })).toEqual({ line: 2, column: 13 });
    expect(nextPlace(places, { line: 3, column: 99 })).toEqual({ line: 4, column: 1 });
  });
  it('wraps to the top, and is null with no places', () => {
    expect(nextPlace(places, { line: 9, column: 1 })).toEqual({ line: 1, column: 7 });
    expect(nextPlace([], { line: 1, column: 1 })).toBeNull();
  });
});

describe('token types and text', () => {
  it('strings, comments and regular expressions are text; names, keywords and numbers are code', () => {
    for (const t of ['string.js', 'string.quote.js', 'comment.js', 'comment.doc.ts', 'regexp.js', 'string.quoted.double.ts', 'string']) expect(isTextToken(t), t).toBe(true);
    for (const t of ['identifier.js', 'keyword.js', 'number.js', 'delimiter.js', '', 'substring.js']) expect(isTextToken(t), t).toBe(false);
  });
  it('the hint says what Tab writes; the hover counts what is left', () => {
    expect(hintText('cost')).toBe(' → cost  Tab');
    expect(hoverText('price', 'cost', 3)).toBe("Rename 'price' to 'cost' here: Tab. Esc dismisses. 2 more after this one.");
    expect(hoverText('price', 'cost', 1)).toBe("Rename 'price' to 'cost' here: Tab. Esc dismisses.");
  });
});
