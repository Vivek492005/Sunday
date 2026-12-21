import { describe, expect, it } from 'vitest';
import {
  fileLanguageTables,
  languageFromTables,
  snippetSuggestions,
  toLanguageConfig,
  tokenScope,
  describeUse,
  type SnippetEntry,
} from './extensionLanguages';

describe('toLanguageConfig', () => {
  it('converts comments, brackets, pairs and patterns the way VS Code reads them', () => {
    const { config, problems } = toLanguageConfig({
      comments: { lineComment: '#', blockComment: ['#[', ']#'] },
      brackets: [['{', '}'], ['[', ']'], ['bad']],
      autoClosingPairs: [['{', '}'], { open: '"', close: '"', notIn: 'string' }, { open: "'", close: "'", notIn: ['string', 'comment'] }],
      surroundingPairs: [['(', ')'], { open: '<', close: '>', notIn: ['x'] }],
      autoCloseBefore: ';:.,=}])> \n\t',
      wordPattern: { pattern: '[a-z]+', flags: 'i' },
      indentationRules: { increaseIndentPattern: ':\\s*$', decreaseIndentPattern: '^\\s*(end|else)\\b' },
      folding: { offSide: true, markers: { start: '^\\s*#region', end: '^\\s*#endregion' } },
    });
    expect(problems).toEqual([]);
    expect(config.comments).toEqual({ lineComment: '#', blockComment: ['#[', ']#'] });
    expect(config.brackets).toEqual([['{', '}'], ['[', ']']]);
    expect(config.autoClosingPairs).toEqual([
      { open: '{', close: '}' },
      { open: '"', close: '"', notIn: ['string'] },
      { open: "'", close: "'", notIn: ['string', 'comment'] },
    ]);
    expect(config.surroundingPairs).toEqual([{ open: '(', close: ')' }, { open: '<', close: '>' }]);
    expect(config.autoCloseBefore).toBe(';:.,=}])> \n\t');
    expect(config.wordPattern?.flags).toBe('i');
    expect(config.wordPattern?.test('ABC')).toBe(true);
    expect(config.indentationRules?.increaseIndentPattern.test('if x:')).toBe(true);
    expect(config.indentationRules?.decreaseIndentPattern.test('  else')).toBe(true);
    expect(config.folding?.offSide).toBe(true);
    expect(config.folding?.markers?.start.test('  #region a')).toBe(true);
  });

  it('reads the newer { comment } form of lineComment', () => {
    expect(toLanguageConfig({ comments: { lineComment: { comment: '--', noIndent: true } } }).config.comments).toEqual({ lineComment: '--' });
  });

  it('maps onEnterRules actions to Monaco IndentAction numbers', () => {
    const { config, problems } = toLanguageConfig({
      onEnterRules: [
        { beforeText: '^\\s*/\\*\\*(?!/)([^*]|\\*(?!/))*$', afterText: '^\\s*\\*/$', action: { indent: 'indentOutdent', appendText: ' * ' } },
        { beforeText: '^\\s*\\*', previousLineText: '^\\s*/\\*\\*', action: { indent: 'none', appendText: '* ', removeText: 1 } },
        { beforeText: ':$', action: { indent: 'indent' } },
        { beforeText: 'x', action: { indent: 'outdent' } },
        { beforeText: 'y', action: { indent: 'sideways' } },
      ],
    });
    expect(config.onEnterRules?.map((r) => r.action.indentAction)).toEqual([2, 0, 1, 3]);
    expect(config.onEnterRules?.[0]?.afterText?.test(' */')).toBe(true);
    expect(config.onEnterRules?.[1]?.action).toEqual({ indentAction: 0, appendText: '* ', removeText: 1 });
    expect(config.onEnterRules?.[1]?.previousLineText?.test('/**')).toBe(true);
    expect(problems).toEqual(['onEnterRules[4].action.indent is not none, indent, indentOutdent or outdent']);
  });

  it('leaves out a pattern JavaScript cannot compile and keeps the rest', () => {
    const { config, problems } = toLanguageConfig({
      comments: { lineComment: '//' },
      wordPattern: '(?<=x', // unterminated group
      indentationRules: { increaseIndentPattern: '{$', decreaseIndentPattern: '(' },
      folding: { markers: { start: 'a', end: 7 } },
    });
    expect(config.comments).toEqual({ lineComment: '//' });
    expect(config.wordPattern).toBeUndefined();
    // Monaco needs both indentation patterns, so one bad one drops the rules.
    expect(config.indentationRules).toBeUndefined();
    expect(config.folding).toBeUndefined();
    expect(problems).toEqual([
      'wordPattern is not a pattern this editor can use',
      'indentationRules.decreaseIndentPattern is not a pattern this editor can use',
      'folding.markers.end is not a pattern',
    ]);
  });

  it('gives an empty configuration for nothing and a problem for a non-object', () => {
    expect(toLanguageConfig(undefined)).toEqual({ config: {}, problems: [] });
    expect(toLanguageConfig([1])).toEqual({ config: {}, problems: ['the language configuration is not an object'] });
  });
});

describe('file language tables', () => {
  const tables = fileLanguageTables([
    { id: 'nim', extensions: ['.nim', '.nims'], filenames: ['NimFile'] },
    { id: 'nimble', extensions: ['.nimble', '.nim'], filenames: [] },
    { id: 'dfoo', extensions: ['.d.foo'], filenames: [] },
    { id: 'foo', extensions: ['.foo'], filenames: ['nimfile'] },
  ]);

  it('finds a language by file name first, then by the longest suffix', () => {
    expect(languageFromTables(tables, 'nimfile')).toBe('nim');
    expect(languageFromTables(tables, 'src/a.nim'.split('/').pop()!)).toBe('nim');
    expect(languageFromTables(tables, 'x.NIMBLE')).toBe('nimble');
    expect(languageFromTables(tables, 'types.d.foo')).toBe('dfoo');
    expect(languageFromTables(tables, 'plain.foo')).toBe('foo');
  });

  it('keeps the first claim on a suffix or name, and needs a name before the suffix', () => {
    expect(tables.bySuffix.find(([s]) => s === '.nim')?.[1]).toBe('nim');
    expect(languageFromTables(tables, '.foo')).toBeNull();
    expect(languageFromTables(tables, 'readme.md')).toBeNull();
  });
});

describe('snippetSuggestions', () => {
  const snippets: SnippetEntry[] = [
    { extensionId: 'a.b', languages: ['nim'], name: 'Procedure', prefixes: ['proc', 'func'], body: 'proc ${1:name}() =\n  $0', description: 'A proc' },
    { extensionId: 'a.b', languages: ['*'], name: 'Todo', prefixes: ['todo'], body: 'TODO: $0', description: '' },
    { extensionId: 'a.b', languages: ['python'], name: 'Main', prefixes: ['main'], body: 'if __name__ == "__main__":\n    $0', description: '' },
  ];

  it('lists one item per prefix for the language, plus the snippets for every language', () => {
    const got = snippetSuggestions(snippets, 'nim');
    expect(got.map((s) => s.label)).toEqual(['proc', 'func', 'todo']);
    expect(got[0]).toEqual({ label: 'proc', insertText: 'proc ${1:name}() =\n  $0', detail: 'Procedure: A proc', documentation: 'proc ${1:name}() =\n  $0' });
    expect(got[2]?.detail).toBe('Todo');
  });

  it('gives a language none of the snippets name only the global ones', () => {
    expect(snippetSuggestions(snippets, 'rust').map((s) => s.label)).toEqual(['todo']);
  });
});

describe('tokenScope', () => {
  it('takes the deepest scope that says what the text is', () => {
    expect(tokenScope(['source.nim', 'meta.function.nim', 'keyword.control.nim'])).toBe('keyword.control.nim');
    expect(tokenScope(['source.nim', 'meta.function.nim', 'entity.name.function.nim', 'meta.x'])).toBe('entity.name.function.nim');
  });

  it('colours quotes and comment markers like the string or comment around them', () => {
    expect(tokenScope(['source.nim', 'string.quoted.double.nim', 'punctuation.definition.string.begin.nim'])).toBe('string.quoted.double.nim');
    expect(tokenScope(['source.nim', 'comment.line.number-sign.nim', 'punctuation.definition.comment.nim'])).toBe('comment.line.number-sign.nim');
    expect(tokenScope(['source.nim', 'punctuation.definition.tag.nim'])).toBe('punctuation.definition.tag.nim');
  });

  it('gives plain text no scope', () => {
    expect(tokenScope(['source.nim'])).toBe('');
    expect(tokenScope(['text.html.basic', 'meta.tag'])).toBe('');
  });
});

describe('describeUse', () => {
  const none = { themes: 0, snippets: 0, languages: 0, grammars: 0, runsCode: false };

  it('lists what an extension adds', () => {
    expect(describeUse({ ...none, themes: 2, snippets: 1, languages: 1, grammars: 3 })).toEqual({
      adds: 'Adds 2 colour themes · 1 snippet · 1 language · syntax colours',
      note: null,
    });
  });

  it('says plainly when the code of an extension does not run', () => {
    expect(describeUse({ ...none, snippets: 14, runsCode: true })).toEqual({ adds: 'Adds 14 snippets', note: 'Its own code does not run in Sunday.' });
    expect(describeUse({ ...none, runsCode: true })).toEqual({ adds: null, note: 'Needs its own code to run, which Sunday does not do.' });
    expect(describeUse(none)).toEqual({ adds: null, note: 'Adds nothing Sunday uses.' });
  });
});
