/**
 * Search options and Replace, live: real files, the bundled ripgrep, and
 * the same code the IDE runs (searchText, matchingFiles, replaceInFolder).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { bundledRipgrep, matchingFiles, runRipgrep, searchText, SearchQueryError } from './searchEngine.js';
import { replaceInFolder } from './replaceEngine.js';
import type { SearchOptions } from '../src/services/searchQuery.js';

const IDE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rg = bundledRipgrep(path.join(IDE, 'package.json'));
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function fixture(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'sunday-replace-'));
  dirs.push(dir);
  execFileSync('git', ['init', '-q', dir]);
  writeFileSync(path.join(dir, '.gitignore'), 'ignored.txt\n');
  writeFileSync(path.join(dir, 'a.ts'), 'foo Foo food\nconst x = foo;\n');
  writeFileSync(path.join(dir, 'crlf.txt'), 'foo\r\nbar foo\r\n');
  writeFileSync(path.join(dir, 'open.ts'), 'foo in an open file\n');
  writeFileSync(path.join(dir, 'ignored.txt'), 'foo\n');
  writeFileSync(path.join(dir, 'mail.txt'), 'ann@example bob@test\n');
  writeFileSync(path.join(dir, 'bin.dat'), Buffer.from([0x66, 0x6f, 0x6f, 0x00, 0x01]));
  writeFileSync(path.join(dir, 'latin1.txt'), Buffer.from([0x66, 0x6f, 0x6f, 0x20, 0xe9, 0x0a]));
  mkdirSync(path.join(dir, 'sub'));
  writeFileSync(path.join(dir, 'sub', 'c.ts'), 'foo\n');
  return dir;
}

const files = (dir: string, o: SearchOptions, q = 'foo') => () => matchingFiles(q, dir, rg, o);
const read = (dir: string, f: string) => readFileSync(path.join(dir, f), 'utf8');
const names = (dir: string, list: string[]) => list.map((p) => path.relative(dir, p).replace(/\\/g, '/')).sort();

// Each test starts ripgrep several times: well under a second alone, but seconds
// when the whole suite runs at once, so these get the budget other live tests have.
describe('search options (live, bundled ripgrep)', { timeout: 30_000 }, () => {
  const dir = fixture();

  it('Match Case and Match Whole Word narrow the results', async () => {
    const all = await searchText('foo', dir, 200, rg);
    expect(names(dir, [...new Set(all!.results.map((r) => r.path))])).toEqual(['a.ts', 'crlf.txt', 'latin1.txt', 'open.ts', 'sub/c.ts']);
    const exact = await searchText('Foo', dir, 200, rg, { caseSensitive: true, wholeWord: true });
    expect(exact!.results.map((r) => [path.basename(r.path), r.line, r.column])).toEqual([['a.ts', 1, 5]]);
    const word = await searchText('foo', dir, 200, rg, { wholeWord: true });
    // "food" is not the word "foo".
    expect(word!.results.filter((r) => r.path.endsWith('a.ts')).map((r) => r.line)).toEqual([1, 2]);
  });

  it('a regular expression searches as one', async () => {
    const r = await searchText('\\w+@\\w+', dir, 200, rg, { regex: true });
    expect(r!.results.map((x) => path.basename(x.path))).toEqual(['mail.txt']);
  });

  it('files to include and exclude pick the files', async () => {
    const inc = await searchText('foo', dir, 200, rg, { include: '*.ts' });
    expect(names(dir, [...new Set(inc!.results.map((r) => r.path))])).toEqual(['a.ts', 'open.ts', 'sub/c.ts']);
    const both = await searchText('foo', dir, 200, rg, { include: '*.ts', exclude: 'sub/**' });
    expect(names(dir, [...new Set(both!.results.map((r) => r.path))])).toEqual(['a.ts', 'open.ts']);
  });

  it('keeps the whole line, so highlighting runs on the same text', async () => {
    writeFileSync(path.join(dir, 'indented.ts'), '      return foo;\n');
    const r = await searchText('foo', dir, 200, rg, { include: 'indented.ts' });
    expect(r!.results[0].text).toBe('      return foo;');
  });

  it("reports ripgrep's reason for a pattern it cannot run", async () => {
    // Valid in JavaScript, but ripgrep has no look-ahead.
    await expect(runRipgrep(rg!, 'foo(?=d)', dir, 50, { regex: true })).rejects.toBeInstanceOf(SearchQueryError);
    await expect(runRipgrep(rg!, 'foo(?=d)', dir, 50, { regex: true })).rejects.toThrow(/look-around/i);
  });
});

describe('Replace All on disk (live)', { timeout: 30_000 }, () => {
  it('changes matching files, skips ignored, binary and open ones, and keeps CRLF', async () => {
    const dir = fixture();
    const open = path.join(dir, 'open.ts');
    // Windows and macOS paths ignore case, so the editor's spelling of the
    // open file may differ from the one on disk. Linux paths do not.
    const openAsEditorSaysIt = process.platform === 'linux' ? open : open.toUpperCase();
    const r = await replaceInFolder(dir, 'foo', { wholeWord: true }, 'bar', { skip: [openAsEditorSaysIt] }, files(dir, { wholeWord: true }));
    expect(names(dir, r.files.map((f) => f.path))).toEqual(['a.ts', 'crlf.txt', 'sub/c.ts']);
    // Whole word, any case: a.ts 3 (foo, Foo, foo; not "food"), crlf.txt 2, sub/c.ts 1.
    expect(r.total).toBe(6);
    expect(read(dir, 'a.ts')).toBe('bar bar food\nconst x = bar;\n');
    expect(read(dir, 'crlf.txt')).toBe('bar\r\nbar bar\r\n');
    // The open file is left to the editor, and reported so it can do it.
    expect(names(dir, r.open)).toEqual(['open.ts']);
    expect(read(dir, 'open.ts')).toBe('foo in an open file\n');
    expect(read(dir, 'ignored.txt')).toBe('foo\n');
    expect([...readFileSync(path.join(dir, 'bin.dat'))]).toEqual([0x66, 0x6f, 0x6f, 0x00, 0x01]);
    // Text that is not UTF-8 is not rewritten (it would come back mangled).
    expect(names(dir, r.failed.map((f) => f.path))).toEqual(['latin1.txt']);
    expect([...readFileSync(path.join(dir, 'latin1.txt'))]).toEqual([0x66, 0x6f, 0x6f, 0x20, 0xe9, 0x0a]);
  });

  it('regex groups go into the replacement', async () => {
    const dir = fixture();
    const o = { regex: true };
    const r = await replaceInFolder(dir, '(\\w+)@(\\w+)', o, '$2@$1', {}, files(dir, o, '(\\w+)@(\\w+)'));
    expect(r.total).toBe(2);
    expect(read(dir, 'mail.txt')).toBe('example@ann test@bob\n');
  });

  it('files to include and exclude limit what is replaced', async () => {
    const dir = fixture();
    const o = { include: '*.ts', exclude: 'sub/**' };
    const r = await replaceInFolder(dir, 'foo', o, 'X', {}, files(dir, o));
    expect(names(dir, r.files.map((f) => f.path))).toEqual(['a.ts', 'open.ts']);
    expect(read(dir, 'sub/c.ts')).toBe('foo\n');
    expect(read(dir, 'crlf.txt')).toBe('foo\r\nbar foo\r\n');
  });

  it('Replace in one file touches only that file, and never one outside the folder', async () => {
    const dir = fixture();
    const outside = path.join(path.dirname(dir), `outside-${path.basename(dir)}.txt`);
    writeFileSync(outside, 'foo\n');
    dirs.push(outside);
    const r = await replaceInFolder(dir, 'foo', {}, 'Z', { only: [path.join(dir, 'sub', 'c.ts'), outside] }, files(dir, {}));
    expect(names(dir, r.files.map((f) => f.path))).toEqual(['sub/c.ts']);
    expect(readFileSync(outside, 'utf8')).toBe('foo\n');
    expect(read(dir, 'a.ts')).toBe('foo Foo food\nconst x = foo;\n');
  });

  it('without ripgrep: walks the folder, but refuses files to include / exclude', async () => {
    const dir = fixture();
    mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true });
    writeFileSync(path.join(dir, 'node_modules', 'x', 'i.js'), 'foo\n');
    const r = await replaceInFolder(dir, 'foo', { caseSensitive: true }, 'Q', {}, async () => null);
    expect(read(dir, 'a.ts')).toBe('Q Foo Qd\nconst x = Q;\n');
    expect(read(dir, path.join('node_modules', 'x', 'i.js'))).toBe('foo\n');
    expect(r.files.length).toBeGreaterThan(0);
    await expect(replaceInFolder(dir, 'foo', { include: '*.ts' }, 'Q', {}, async () => null)).rejects.toThrow(/ripgrep/);
  });
});
