import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { bundledRipgrep, runRipgrep, searchText } from './searchEngine.js';

const IDE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rg = bundledRipgrep(path.join(IDE, 'package.json'));
const dir = mkdtempSync(path.join(tmpdir(), 'sunday-rg-'));
execFileSync('git', ['init', '-q', dir]);
writeFileSync(path.join(dir, '.gitignore'), 'ignored.txt\n');
writeFileSync(path.join(dir, 'a.ts'), 'const Needle = 1;\nfoo(a.b(\n');
writeFileSync(path.join(dir, 'ignored.txt'), 'needle in an ignored file\n');
writeFileSync(path.join(dir, 'flag.txt'), 'run with --pre=calc here\n');
mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true });
writeFileSync(path.join(dir, 'node_modules', 'x', 'i.js'), 'needle\n');

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('ripgrep search (live, bundled binary)', () => {
  it('finds the bundled binary', () => {
    expect(rg).toBeTruthy();
  });

  it('matches case-insensitively and skips .gitignore and node_modules', async () => {
    const found = await searchText('needle', dir, 50, rg);
    expect(found?.engine.kind).toBe('bundled');
    expect(found?.results.map((r) => path.basename(r.path))).toEqual(['a.ts']);
    expect(found?.results[0]).toMatchObject({ line: 1, column: 7, path: path.join(dir, 'a.ts') });
  });

  it('treats regex characters literally', async () => {
    const r = await runRipgrep(rg!, 'a.b(', dir, 50);
    expect(r?.map((x) => x.line)).toEqual([2]);
  });

  it('searches for a query that looks like a flag instead of running it', async () => {
    const r = await runRipgrep(rg!, '--pre=calc', dir, 50);
    expect(r?.map((x) => path.basename(x.path))).toEqual(['flag.txt']);
  });

  it('returns no results (not a failure) when nothing matches', async () => {
    expect(await runRipgrep(rg!, 'zzz-not-here', dir, 50)).toEqual([]);
  });

  it('reports an unusable binary as null so the caller can fall back', async () => {
    expect(await runRipgrep(path.join(dir, 'no-such-rg.exe'), 'needle', dir, 50)).toBeNull();
  });
});
