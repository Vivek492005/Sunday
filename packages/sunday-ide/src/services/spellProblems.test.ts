import { describe, expect, it } from 'vitest';
import { addWord, issueMarker, MARKER_INFO, parseWords, SPELL_LANGUAGES } from './spellProblems';

describe('the words a user added', () => {
  it('reads a comma- or space-separated list, once each', () => {
    expect(parseWords('Sunday, monorepo  tsconfig,Sunday')).toEqual(['Sunday', 'monorepo', 'tsconfig']);
    expect(parseWords(['a b', 'c'])).toEqual(['a', 'b', 'c']);
    expect(parseWords(undefined)).toEqual([]);
  });

  it('adds a word once', () => {
    expect(addWord('Sunday, monorepo', 'jumpd')).toBe('Sunday, monorepo, jumpd');
    expect(addWord('Sunday', 'Sunday')).toBe('Sunday');
    expect(addWord('', 'one')).toBe('one');
  });
});

describe('issueMarker', () => {
  it('underlines the word as information, with cspell\'s own message', () => {
    const text = 'The fox jumpd.\nnext';
    const at = (o: number) => {
      const before = text.slice(0, o).split('\n');
      return { lineNumber: before.length, column: before[before.length - 1].length + 1 };
    };
    expect(issueMarker({ offset: 8, word: 'jumpd', suggestions: [] }, at)).toEqual({
      severity: MARKER_INFO,
      message: '"jumpd": Unknown word.',
      source: 'spell',
      startLineNumber: 1,
      startColumn: 9,
      endLineNumber: 1,
      endColumn: 14,
    });
  });
});

describe('SPELL_LANGUAGES', () => {
  it("names each language as cspell does (Monaco's shell is its shellscript)", () => {
    expect(SPELL_LANGUAGES.shell).toBe('shellscript');
    expect(SPELL_LANGUAGES.markdown).toBe('markdown');
    expect('plaintext' in SPELL_LANGUAGES).toBe(true);
  });
});
