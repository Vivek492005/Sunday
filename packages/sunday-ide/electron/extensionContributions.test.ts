import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extensionPackageDir, nodeContributionFs, readContributions, type ContributionFs } from './extensionContributions.js';

/**
 * The same files in memory, for counts: writing hundreds of files to disk only
 * makes a test slow (5 s and more on a busy Windows machine).
 */
function memFs(dir: string, files: Record<string, unknown>): ContributionFs {
  const map = new Map(Object.entries(files).map(([rel, v]) => [path.join(dir, rel), typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    readFile: (f) => {
      const text = map.get(f);
      if (text === undefined) throw new Error(`ENOENT: ${f}`);
      return text;
    },
    realpath: (f) => f,
    size: (f) => Buffer.byteLength(map.get(f) ?? ''),
    exists: (f) => map.has(f),
  };
}

function ext(files: Record<string, unknown>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sunday-contrib-'));
  const dir = path.join(root, 'pub.demo', 'extension');
  for (const [rel, value] of Object.entries(files)) {
    const file = path.join(dir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  }
  return dir;
}

describe('readContributions', () => {
  it('reads a theme, following its include, with comments and trailing commas allowed', () => {
    const dir = ext({
      'package.json': { name: 'demo', contributes: { themes: [{ label: 'Demo Night', uiTheme: 'vs-dark', path: './themes/night.json' }] } },
      'themes/base.json': { colors: { 'editor.background': '#111111', 'editor.foreground': '#eeeeee' }, tokenColors: [{ scope: 'comment', settings: { foreground: '#777777', fontStyle: 'italic' } }] },
      'themes/night.json': '// night\n{ "include": "./base.json", "colors": { "editor.background": "#000000", }, "tokenColors": [{ "scope": ["string", "keyword"], "settings": { "foreground": "#ffcc00" } }] }',
    });
    const c = readContributions([{ id: 'pub.demo', dir }]);
    expect(c.problems).toEqual([]);
    expect(c.themes).toEqual([
      {
        extensionId: 'pub.demo',
        id: 'ext:pub.demo/Demo Night',
        label: 'Demo Night',
        uiTheme: 'vs-dark',
        colors: { 'editor.background': '#000000', 'editor.foreground': '#eeeeee' },
        tokenColors: [
          { scope: 'comment', settings: { foreground: '#777777', fontStyle: 'italic' } },
          { scope: ['string', 'keyword'], settings: { foreground: '#ffcc00' } },
        ],
      },
    ]);
    expect(c.extensions).toEqual([{ id: 'pub.demo', themes: 1, snippets: 0, languages: 0, grammars: 0, runsCode: false }]);
  });

  it('reads snippets: array bodies joined, several prefixes, global files scoped per snippet', () => {
    const dir = ext({
      'package.json': { name: 'demo', contributes: { snippets: [{ language: 'python', path: 'py.json' }, { path: 'all.code-snippets' }] } },
      'py.json': { 'Main guard': { prefix: ['ifmain', 'main'], body: ['if __name__ == "__main__":', '\t${1:main()}'], description: 'Run as a script' }, broken: { body: 'no prefix' } },
      'all.code-snippets': { Todo: { prefix: 'todo', body: '// TODO: $0', scope: 'javascript, typescript' }, Any: { prefix: 'any', body: 'x' } },
    });
    const c = readContributions([{ id: 'pub.demo', dir }]);
    expect(c.snippets).toEqual([
      { extensionId: 'pub.demo', languages: ['python'], name: 'Main guard', prefixes: ['ifmain', 'main'], body: 'if __name__ == "__main__":\n\t${1:main()}', description: 'Run as a script' },
      { extensionId: 'pub.demo', languages: ['javascript', 'typescript'], name: 'Todo', prefixes: ['todo'], body: '// TODO: $0', description: '' },
      { extensionId: 'pub.demo', languages: ['*'], name: 'Any', prefixes: ['any'], body: 'x', description: '' },
    ]);
  });

  it('reads languages with their configuration and grammars with their text', () => {
    const grammar = { scopeName: 'source.demo', patterns: [{ match: '\\bdemo\\b', name: 'keyword.control.demo' }] };
    const dir = ext({
      'package.json': {
        name: 'demo',
        main: './out/extension.js',
        contributes: {
          languages: [{ id: 'demo', extensions: ['.demo'], filenames: ['Demofile'], aliases: ['Demo'], configuration: './language-configuration.json' }],
          grammars: [{ language: 'demo', scopeName: 'source.demo', path: './syntaxes/demo.tmLanguage.json', embeddedLanguages: { 'meta.embedded.js': 'javascript' } }],
        },
      },
      'language-configuration.json': '{ "comments": { "lineComment": "#" }, /* pairs */ "brackets": [["(", ")"]] }',
      'syntaxes/demo.tmLanguage.json': grammar,
    });
    const c = readContributions([{ id: 'pub.demo', dir }]);
    expect(c.languages).toEqual([
      { extensionId: 'pub.demo', id: 'demo', extensions: ['.demo'], filenames: ['Demofile'], aliases: ['Demo'], firstLine: null, configuration: { comments: { lineComment: '#' }, brackets: [['(', ')']] } },
    ]);
    expect(c.grammars).toHaveLength(1);
    expect(c.grammars[0]).toMatchObject({ language: 'demo', scopeName: 'source.demo', fileName: 'demo.tmLanguage.json', embeddedLanguages: { 'meta.embedded.js': 'javascript' }, injectTo: [] });
    expect(JSON.parse(c.grammars[0]!.content)).toEqual(grammar);
    expect(c.extensions[0]!.runsCode).toBe(true);
  });

  it('never reads a file outside the extension folder, and reports it', () => {
    const dir = ext({
      'package.json': { name: 'demo', contributes: { themes: [{ label: 'Sneaky', path: '../../secret.json' }], snippets: [{ language: 'js', path: 'ok.json' }] } },
      'ok.json': { Log: { prefix: 'log', body: 'console.log($1)' } },
    });
    writeFileSync(path.join(dir, '..', '..', 'secret.json'), JSON.stringify({ colors: { 'editor.background': '#ff0000' } }));
    const c = readContributions([{ id: 'pub.demo', dir }]);
    expect(c.themes).toEqual([]);
    expect(c.problems).toEqual(['pub.demo: themes: ../../secret.json is outside the extension\'s folder']);
    expect(c.snippets.map((s) => s.name)).toEqual(['Log']);
  });

  it('reads files saved with a byte order mark, and keeps strings that look like comments', () => {
    const dir = ext({
      'package.json': '\uFEFF{ "name": "demo", "contributes": { "snippets": [{ "language": "js", "path": "./s.json" }] } }',
      's.json': '\uFEFF{ "Link": { "prefix": "url", "body": "https://example.com/*x*/", }, }',
    });
    const c = readContributions([{ id: 'pub.demo', dir }]);
    expect(c.problems).toEqual([]);
    expect(c.snippets.map((s) => s.body)).toEqual(['https://example.com/*x*/']);
  });

  it('reports broken files and keeps going: bad JSON, a .tmTheme, a missing file, a bad manifest', () => {
    const dir = ext({
      'package.json': {
        name: 'demo',
        contributes: {
          themes: [{ label: 'Old', path: 'old.tmTheme' }, { label: 'Gone', path: 'gone.json' }],
          snippets: [{ language: 'js', path: 'bad.json' }],
        },
      },
      'old.tmTheme': '<plist/>',
      'bad.json': '{ nope',
    });
    const broken = ext({ 'package.json': '{ not json' });
    const c = readContributions([{ id: 'pub.demo', dir }, { id: 'pub.broken', dir: broken }]);
    expect(c.problems).toEqual([
      'pub.demo: themes: old.tmTheme is a .tmTheme file, which Sunday does not read',
      'pub.demo: themes: gone.json is missing',
      'pub.demo: snippets: bad.json is not valid JSON',
      'pub.broken: package.json is not valid JSON',
    ]);
    expect(c.extensions.map((e) => e.id)).toEqual(['pub.demo']);
  });

  it('caps file size and the number of files an extension may read', () => {
    const dir = ext({
      'package.json': { name: 'demo', contributes: { snippets: [{ language: 'js', path: 'big.json' }] } },
      'big.json': { A: { prefix: 'a', body: 'a' } },
    });
    const huge: ContributionFs = { ...nodeContributionFs, size: (f) => (f.endsWith('big.json') ? 9 * 1024 * 1024 : nodeContributionFs.size(f)) };
    expect(readContributions([{ id: 'pub.demo', dir }], huge).problems).toEqual(['pub.demo: snippets: big.json is larger than 8 MB']);

    const many = Array.from({ length: 320 }, (_, i) => ({ language: 'js', path: `s${i}.json` }));
    const files: Record<string, unknown> = { 'package.json': { name: 'demo', contributes: { snippets: many } } };
    for (let i = 0; i < 320; i++) files[`s${i}.json`] = { [`S${i}`]: { prefix: `p${i}`, body: 'x' } };
    const memDir = path.join(tmpdir(), 'sunday-contrib-mem', 'pub.many', 'extension');
    const c = readContributions([{ id: 'pub.many', dir: memDir }], memFs(memDir, files));
    expect(c.snippets).toHaveLength(299); // package.json counts as one of the 300 files
    expect(c.problems.every((p) => p === 'pub.many: snippets: too many files')).toBe(true);
  });
});

describe('extensionPackageDir', () => {
  it('finds package.json in a VSIX layout or at the top', () => {
    const nested = ext({ 'package.json': { name: 'a' } });
    expect(extensionPackageDir(path.dirname(nested))).toBe(nested);
    expect(extensionPackageDir(nested)).toBe(nested);
    expect(extensionPackageDir(mkdtempSync(path.join(tmpdir(), 'sunday-empty-')))).toBeNull();
  });
});
