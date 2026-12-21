import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { loadOnig, TextMateGrammars, tokensProvider, type GrammarSource } from './textmateTokens';

const require = createRequire(import.meta.url);
const onig = loadOnig(async () => readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')));

const NIM: GrammarSource = {
  language: 'nim',
  scopeName: 'source.nim',
  fileName: 'nim.tmLanguage.json',
  injectTo: [],
  content: JSON.stringify({
    scopeName: 'source.nim',
    patterns: [
      { include: '#block-comment' },
      { match: '#.*$', name: 'comment.line.number-sign.nim' },
      { match: '\\b(proc|if|else|return)\\b', name: 'keyword.control.nim' },
      {
        begin: '"',
        end: '"',
        name: 'string.quoted.double.nim',
        beginCaptures: { 0: { name: 'punctuation.definition.string.begin.nim' } },
        endCaptures: { 0: { name: 'punctuation.definition.string.end.nim' } },
      },
      { match: '\\b\\d+\\b', name: 'constant.numeric.nim' },
    ],
    repository: {
      'block-comment': { begin: '#\\[', end: '\\]#', name: 'comment.block.nim' },
    },
  }),
};

// The same kind of grammar as an XML plist, the older .tmLanguage format.
const PLIST: GrammarSource = {
  language: 'ini2',
  scopeName: 'source.ini2',
  fileName: 'ini2.tmLanguage',
  injectTo: [],
  content: `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>scopeName</key><string>source.ini2</string>
  <key>patterns</key><array>
    <dict><key>match</key><string>^\\[.*\\]$</string><key>name</key><string>entity.name.section.ini2</string></dict>
  </array>
</dict></plist>`,
};

// Injected into source.nim: colours TODO inside Nim.
const TODO: GrammarSource = {
  language: null,
  scopeName: 'todo.injection',
  fileName: 'todo.json',
  injectTo: ['source.nim'],
  content: JSON.stringify({
    scopeName: 'todo.injection',
    injectionSelector: 'L:source.nim',
    patterns: [{ match: '\\bTODO\\b', name: 'keyword.todo' }],
  }),
};

const BROKEN: GrammarSource = { language: 'broken', scopeName: 'source.broken', fileName: 'broken.json', injectTo: [], content: '{ not json' };

const grammars = () => new TextMateGrammars(onig, [NIM, PLIST, TODO, BROKEN]);

/** [text, scope] pairs for one line. */
function pieces(line: string, tokens: { startIndex: number; scopes: string }[]): [string, string][] {
  return tokens.map((t, i) => [line.slice(t.startIndex, tokens[i + 1]?.startIndex ?? line.length), t.scopes]);
}

describe('TextMate tokens', () => {
  it('colours a line with the grammar of its language', async () => {
    const g = grammars();
    expect(g.scopeForLanguage('nim')).toBe('source.nim');
    expect(g.scopeForLanguage('python')).toBeNull();
    const grammar = await g.grammar('source.nim');
    expect(grammar).not.toBeNull();
    const p = tokensProvider(grammar!);
    const line = 'proc main = return "hi" # done';
    const { tokens } = p.tokenize(line, p.getInitialState());
    expect(pieces(line, tokens)).toEqual([
      ['proc', 'keyword.control.nim'],
      [' main = ', ''],
      ['return', 'keyword.control.nim'],
      [' ', ''],
      ['"hi"', 'string.quoted.double.nim'],
      [' ', ''],
      ['# done', 'comment.line.number-sign.nim'],
    ]);
  });

  it('carries a block comment across lines through the state', async () => {
    const grammar = (await grammars().grammar('source.nim'))!;
    const p = tokensProvider(grammar);
    const first = p.tokenize('x = 1 #[ start', p.getInitialState());
    const second = p.tokenize('still comment ]# if', first.endState);
    expect(pieces('still comment ]# if', second.tokens)).toEqual([
      ['still comment ]#', 'comment.block.nim'],
      [' ', ''],
      ['if', 'keyword.control.nim'],
    ]);
    // The state Monaco caches per line: equal for equal stacks, copied on clone.
    expect(first.endState.equals(first.endState.clone())).toBe(true);
    expect(first.endState.equals(second.endState)).toBe(false);
    expect(p.getInitialState().equals(p.getInitialState())).toBe(true);
  });

  it('reads plist grammars and applies injections', async () => {
    const g = grammars();
    const ini = tokensProvider((await g.grammar('source.ini2'))!);
    expect(ini.tokenize('[core]', ini.getInitialState()).tokens).toEqual([{ startIndex: 0, scopes: 'entity.name.section.ini2' }]);
    const nim = tokensProvider((await g.grammar('source.nim'))!);
    const line = 'x TODO y';
    expect(pieces(line, nim.tokenize(line, nim.getInitialState()).tokens)).toEqual([
      ['x ', ''],
      ['TODO', 'keyword.todo'],
      [' y', ''],
    ]);
  });

  it('reports a grammar that does not parse and colours nothing with it', async () => {
    const g = grammars();
    expect(await g.grammar('source.broken')).toBeNull();
    expect(await g.grammar('source.missing')).toBeNull();
    expect(g.problems).toEqual(['broken.json is not a grammar Sunday can read']);
  });

  it('gives an empty line one plain token or none', async () => {
    const p = tokensProvider((await grammars().grammar('source.nim'))!);
    const { tokens } = p.tokenize('', p.getInitialState());
    expect(tokens.length).toBeLessThanOrEqual(1);
  });
});
