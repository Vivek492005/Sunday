import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findConfigFolder, runEslint, type EslintModule, type EslintRunDeps } from './eslintRunner.js';

// The repository's own ESLint stands in for a project's: the temp projects
// below have no node_modules of their own.
const ESLINT = createRequire(import.meta.url).resolve('eslint');

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunday-eslint-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const exists = (file: string): boolean => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};
const deps = (over: Partial<EslintRunDeps> = {}): EslintRunDeps => ({
  load: (p) => import(pathToFileURL(p).href) as Promise<EslintModule>,
  exists,
  resolveProjectEslint: () => ESLINT,
  ...over,
});
/** A flat config that leaves a marker file when ESLint imports it. */
function project(rules: string, extra = ''): string {
  fs.writeFileSync(
    path.join(dir, 'eslint.config.mjs'),
    `import fs from 'node:fs';\nfs.writeFileSync(new URL('./ran.txt', import.meta.url), 'yes');\n` +
      `export default [${extra}{ files: ['**/*.js'], rules: { ${rules} } }];\n`,
  );
  return path.join(dir, 'app.js');
}
const ran = (): boolean => fs.existsSync(path.join(dir, 'ran.txt'));

// The first test loads all of ESLint: slow while the whole suite runs in parallel.
describe('runEslint with a real ESLint', { timeout: 30_000 }, () => {
  it('runs nothing until the folder is allowed', async () => {
    const file = project(`'prefer-const': 'error'`);
    const r = await runEslint({ filePath: file, text: 'let a = 1;\nconsole.log(a);\n', fix: false, allowCode: false }, deps());
    expect(r).toEqual({ kind: 'needs-code', folder: dir });
    expect(ran()).toBe(false);
  });

  it("gives each problem's rule, severity, place and fix", async () => {
    const file = project(`'prefer-const': 'error', 'no-unused-vars': 'warn'`);
    const text = 'let a = 1;\nconsole.log(a);\nconst unused = 2;\n';
    const r = await runEslint({ filePath: file, text, fix: false, allowCode: true }, deps());
    expect(ran()).toBe(true);
    if (r.kind !== 'linted') throw new Error(JSON.stringify(r));
    expect(r.version).toMatch(/^\d+\.\d+\.\d+/);
    const byRule = Object.fromEntries(r.problems.map((p) => [p.ruleId, p]));
    expect(byRule['prefer-const']).toMatchObject({ severity: 2, line: 1, column: 5 });
    // The fix replaces "let" with "const" in the text that was linted.
    const fix = byRule['prefer-const'].fix!;
    expect(text.slice(0, fix.range[0]) + fix.text + text.slice(fix.range[1])).toBe('const a = 1;\nconsole.log(a);\nconst unused = 2;\n');
    expect(byRule['no-unused-vars']).toMatchObject({ severity: 1, line: 3, column: 7 });
    expect(byRule['no-unused-vars'].fix).toBeUndefined();
  });

  it('returns the text with every auto-fix applied', async () => {
    const file = project(`'prefer-const': 'error', 'no-var': 'error'`);
    const r = await runEslint({ filePath: file, text: 'let a = 1;\nvar b = 2;\nconsole.log(a, b);\n', fix: true, allowCode: true }, deps());
    expect(r).toMatchObject({ kind: 'fixed', text: 'const a = 1;\nconst b = 2;\nconsole.log(a, b);\n' });
  });

  it("leaves a file the project's config ignores", async () => {
    const file = project(`'prefer-const': 'error'`, `{ ignores: ['app.js'] }, `);
    const r = await runEslint({ filePath: file, text: 'let a = 1;\n', fix: false, allowCode: true }, deps());
    expect(r).toEqual({ kind: 'ignored' });
  });

  it('reports a config that throws, with its first line', async () => {
    fs.writeFileSync(path.join(dir, 'eslint.config.mjs'), "throw new Error('bad config\\nmore detail');\n");
    const r = await runEslint({ filePath: path.join(dir, 'app.js'), text: 'let a = 1;\n', fix: false, allowCode: true }, deps());
    expect(r.kind).toBe('error');
    if (r.kind === 'error') expect(r.error).toContain('bad config');
  });

  it('keeps an ESLint between requests until the config changes', async () => {
    const file = project(`'prefer-const': 'error'`);
    const cache = new Map();
    let stamp = 'one';
    const d = deps({ cache, stamp: () => stamp });
    await runEslint({ filePath: file, text: 'let a = 1;\nconsole.log(a);\n', fix: false, allowCode: true }, d);
    const first = [...cache.values()][0].eslint;
    await runEslint({ filePath: file, text: 'let b = 1;\nconsole.log(b);\n', fix: false, allowCode: true }, d);
    expect([...cache.values()][0].eslint).toBe(first);
    stamp = 'two';
    await runEslint({ filePath: file, text: 'let c = 1;\nconsole.log(c);\n', fix: false, allowCode: true }, d);
    expect([...cache.values()][0].eslint).not.toBe(first);
  });
});

describe('runEslint without a project ESLint', () => {
  it('does nothing when the project has no ESLint config or no ESLint', async () => {
    const file = path.join(dir, 'app.js');
    expect(await runEslint({ filePath: file, text: 'x', fix: false, allowCode: true }, deps())).toEqual({ kind: 'none' });
    project(`'prefer-const': 'error'`);
    expect(await runEslint({ filePath: file, text: 'x', fix: false, allowCode: true }, deps({ resolveProjectEslint: () => null }))).toEqual({
      kind: 'none',
    });
    expect(ran()).toBe(false);
  });
});

describe('findConfigFolder', () => {
  it('finds the nearest folder with a config, flat or eslintrc', () => {
    const files = new Set([path.join('/w', 'eslint.config.js'), path.join('/w', 'pkg', '.eslintrc.json')]);
    const has = (f: string): boolean => files.has(f);
    expect(findConfigFolder(path.join('/w', 'pkg', 'src', 'a.js'), has)).toBe(path.join('/w', 'pkg'));
    expect(findConfigFolder(path.join('/w', 'other', 'b.js'), has)).toBe(path.join('/w'));
    expect(findConfigFolder(path.join('/x', 'c.js'), has)).toBeNull();
  });
});
