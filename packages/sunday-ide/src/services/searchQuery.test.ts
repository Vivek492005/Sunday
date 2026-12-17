import { describe, expect, it } from 'vitest';
import { globList, hasSearchOptions, matchRanges, queryError, replaceInText, searchRegExp, expandReplacement, replaceLines } from './searchQuery';

describe('searchRegExp', () => {
  it('is literal and case-insensitive by default', () => {
    const re = searchRegExp('a.b(');
    expect('xA.B(y'.match(re)?.[0]).toBe('A.B(');
    expect(re.test('axb(')).toBe(false);
  });

  it('Match Case, Match Whole Word and regular expressions', () => {
    expect('Foo foo'.match(searchRegExp('foo', { caseSensitive: true }))).toEqual(['foo']);
    // Whole word: "count" is not found inside "counter" or "_count", but is next to punctuation.
    expect('counter _count count(1) count'.match(searchRegExp('count', { wholeWord: true }))).toEqual(['count', 'count']);
    // Whole word works for a query that ends in a non-word character too.
    expect('f( af( f('.match(searchRegExp('f(', { wholeWord: true }))).toEqual(['f(', 'f(']);
    expect('a1 b22 c333'.match(searchRegExp('[a-z]\\d{2,}', { regex: true }))).toEqual(['b22', 'c333']);
    // Letters outside ASCII count as word characters.
    expect('über ber'.match(searchRegExp('ber', { wholeWord: true }))).toEqual(['ber']);
  });
});

describe('queryError', () => {
  it('names the problem with an invalid expression, and is null otherwise', () => {
    expect(queryError('(', { regex: true })).toMatch(/^Invalid regular expression: .*group/i);
    expect(queryError('(')).toBeNull();
    expect(queryError('a+', { regex: true })).toBeNull();
  });
});

describe('replaceInText', () => {
  it('replaces literally, line by line, keeping line endings', () => {
    const r = replaceInText('a $1 a\r\nb a\n', 'a', {}, '$1');
    expect(r).toEqual({ text: '$1 $1 $1\r\nb $1\n', count: 3 });
  });

  it('expands $1 and \\n with regular expressions on', () => {
    const r = replaceInText('key=value\nk2=v2', '(\\w+)=(\\w+)', { regex: true }, '$2:$1\\n');
    expect(r).toEqual({ text: 'value:key\n\nv2:k2\n', count: 2 });
  });

  it('respects Match Case and Whole Word, and leaves text alone when nothing matches', () => {
    expect(replaceInText('Run run running', 'run', { caseSensitive: true, wholeWord: true }, 'go')).toEqual({ text: 'Run go running', count: 1 });
    const same = 'nothing here';
    expect(replaceInText(same, 'zzz', {}, 'y').text).toBe(same);
  });

  it('never joins lines: ^ and $ work per line', () => {
    expect(replaceInText('a\nb', '^', { regex: true }, '> ')).toEqual({ text: '> a\n> b', count: 2 });
  });
});

describe('helpers', () => {
  it('splits globs and tells when options are set', () => {
    expect(globList(' src/**, *.ts ,,')).toEqual(['src/**', '*.ts']);
    expect(hasSearchOptions({})).toBe(false);
    expect(hasSearchOptions({ include: ' , ' })).toBe(false);
    expect(hasSearchOptions({ exclude: 'dist' })).toBe(true);
  });

  it('matchRanges gives each non-empty match for highlighting', () => {
    expect(matchRanges('foo Foo foo', 'foo', { caseSensitive: true })).toEqual([
      [0, 3],
      [8, 11],
    ]);
    expect(matchRanges('abc', '(', { regex: true })).toEqual([]);
  });
});

describe('ripgrep-style escapes', () => {
  it('accepts \\- outside a class, as ripgrep does', () => {
    expect(queryError('a\\-b', { regex: true })).toBeNull();
    expect('x a-b'.match(searchRegExp('a\\-b', { regex: true }))).toEqual(['a-b']);
  });
});

describe('regex replacements match JavaScript', () => {
  // Same $ rules as String.replace: check against it on many cases.
  const cases: [string, string, string][] = [
    ['(\\w+)@(\\w+)', 'a@b c@d', '$2@$1'],
    ['(?<user>\\w+)@(?<host>\\w+)', 'a@b', '$<host>/$<user>/$<none>'],
    ['o', 'foo boo', '[$&]'],
    ['o', 'foo', '$$'],
    ['b', 'abc', '$`|$\''],
    ['(a)', 'aa', '$12'],
    ['(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)(k)(l)', 'abcdefghijkl', '$12-$1$10'],
    ['(a)', 'a', '$0 $9 $<x>'],
    ['x', 'x', 'plain $ sign'],
  ];
  for (const [pattern, line, rep] of cases) {
    it(`${pattern} -> ${rep}`, () => {
      const o = { regex: true, caseSensitive: true };
      expect(replaceInText(line, pattern, o, rep).text).toBe(line.replace(searchRegExp(pattern, o), rep));
    });
  }
  it('gives each match its own expansion, as the preview shows it', () => {
    const re = searchRegExp('(\\d+)', { regex: true });
    const line = 'a1 b22';
    expect([...line.matchAll(re)].map((m) => expandReplacement(m, line, '<$1>', { regex: true }))).toEqual(['<1>', '<22>']);
    expect([...line.matchAll(re)].map((m) => expandReplacement(m, line, '<$1>', {}))).toEqual(['<$1>', '<$1>']);
  });
});

describe('replaceLines', () => {
  it('returns only the changed lines, by index, with the total', () => {
    const r = replaceLines(['foo', 'bar', 'foo foo'], 'foo', {}, 'x');
    expect(r).toEqual({ edits: [{ index: 0, text: 'x' }, { index: 2, text: 'x x' }], count: 3 });
  });
  it('honours whole word and case', () => {
    expect(replaceLines(['Foo food foo'], 'foo', { wholeWord: true, caseSensitive: true }, 'x').edits).toEqual([{ index: 0, text: 'Foo food x' }]);
  });
});
