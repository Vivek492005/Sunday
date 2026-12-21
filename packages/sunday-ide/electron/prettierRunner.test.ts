/**
 * runPrettier against the real Prettier Sunday ships (vendor/lang-servers,
 * fetched by the test script), in throwaway project folders.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findIgnoreFile, runPrettier, type PrettierApi, type PrettierRunDeps } from './prettierRunner.js';

const bundled = fileURLToPath(new URL('../vendor/lang-servers/node_modules/prettier/index.mjs', import.meta.url));

const deps: PrettierRunDeps = {
  load: async (p) => {
    const m = (await import(pathToFileURL(p).href)) as { default?: PrettierApi } & Partial<PrettierApi>;
    return typeof m.format === 'function' ? (m as PrettierApi) : (m.default as PrettierApi);
  },
  readFile: (f) => fs.readFileSync(f, 'utf8'),
  exists: (f) => fs.existsSync(f) && fs.statSync(f).isFile(),
  resolveProjectPrettier: () => null,
};

let dir: string;
const write = (rel: string, text: string): string => {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
  return abs;
};
const marker = (): string => path.join(dir, 'code-ran.txt');
// A module that leaves a file behind when something imports it.
const leavesMarker = (): string => `require('fs').writeFileSync(${JSON.stringify(marker())}, 'ran');\n`;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunday-prettier-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const run = (file: string, text: string, allowCode = false, over: Partial<PrettierRunDeps> = {}) =>
  runPrettier({ filePath: path.join(dir, file), text, bundled, allowCode }, { ...deps, ...over });

describe('runPrettier with the bundled Prettier', () => {
  it('has the bundled Prettier to test with', () => {
    expect(fs.existsSync(bundled)).toBe(true);
  });

  it('formats with Prettier defaults when the project has no config', async () => {
    expect(await run('src/a.ts', 'const a = {b:1}\n')).toEqual({ kind: 'formatted', text: 'const a = { b: 1 };\n', via: 'bundled' });
    expect(await run('style.css', 'a{color:red}')).toEqual({ kind: 'formatted', text: 'a {\n  color: red;\n}\n', via: 'bundled' });
  });

  it("uses the project's settings-only config and .editorconfig", async () => {
    write('.prettierrc', 'semi: false\nsingleQuote: true\n');
    expect(await run('a.js', 'const s = "x";')).toMatchObject({ kind: 'formatted', text: "const s = 'x'\n" });
    write('.editorconfig', 'root = true\n[*]\nindent_style = tab\n');
    expect(await run('b.js', 'function f(){return 1}')).toMatchObject({ kind: 'formatted', text: 'function f() {\n\treturn 1\n}\n' });
  });

  it('picks up a config edited since the last format', async () => {
    write('.prettierrc.json', '{"semi": true}');
    expect(await run('a.js', 'x()')).toMatchObject({ text: 'x();\n' });
    write('.prettierrc.json', '{"semi": false}');
    expect(await run('a.js', 'x()')).toMatchObject({ text: 'x()\n' });
  });

  it('leaves files listed in .prettierignore alone', async () => {
    write('.prettierignore', 'generated/\n');
    expect(await run('generated/out.js', 'x  =  1')).toEqual({ kind: 'ignored' });
    expect(await run('src/in.js', 'x  =  1')).toMatchObject({ kind: 'formatted' });
  });

  it('says when it has no parser for a file, so another formatter can take it', async () => {
    expect(await run('notes.unknownext', 'text')).toEqual({ kind: 'unsupported' });
  });

  it('reports a syntax error instead of formatting', async () => {
    const r = await run('bad.js', 'const = ;');
    expect(r.kind).toBe('error');
    expect(r.kind === 'error' && r.error).toMatch(/Unexpected token/);
  });
});

describe('project code needs permission', () => {
  it('does not import a script config until the folder is allowed', async () => {
    write('.prettierrc.cjs', `${leavesMarker()}module.exports = { semi: false };\n`);
    expect(await run('a.js', 'x()')).toEqual({ kind: 'needs-code', folder: dir, reason: 'config .prettierrc.cjs is a script' });
    expect(fs.existsSync(marker())).toBe(false);

    expect(await run('a.js', 'x()', true)).toEqual({ kind: 'formatted', text: 'x()\n', via: 'bundled' });
    expect(fs.existsSync(marker())).toBe(true);
  });

  it('does not load plugins from a settings-only config until allowed', async () => {
    write('plugin.cjs', `${leavesMarker()}module.exports = {};\n`);
    write('.prettierrc.json', '{"plugins": ["./plugin.cjs"]}');
    expect(await run('src/a.ts', 'let a=1')).toEqual({ kind: 'needs-code', folder: dir, reason: 'loads the plugin "./plugin.cjs"' });
    // getFileInfo would import the plugin if it were allowed to read the config.
    expect(fs.existsSync(marker())).toBe(false);

    expect(await run('src/a.ts', 'let a=1', true)).toMatchObject({ kind: 'formatted', text: 'let a = 1;\n' });
    expect(fs.existsSync(marker())).toBe(true);
  });

  it('does not import a shared config package named in .prettierrc', async () => {
    write('.prettierrc', '"@company/prettier-config"\n');
    expect(await run('a.js', 'x()')).toEqual({
      kind: 'needs-code',
      folder: dir,
      reason: 'uses the shared config "@company/prettier-config"',
    });
  });

  it("uses the project's own Prettier only when allowed", async () => {
    const own = { resolveProjectPrettier: () => bundled };
    expect(await run('a.js', 'x()', false, own)).toMatchObject({ kind: 'formatted', via: 'bundled' });
    expect(await run('a.js', 'x()', true, own)).toMatchObject({ kind: 'formatted', via: 'project' });
  });

  it('reports a Prettier that cannot be loaded', async () => {
    const r = await runPrettier({ filePath: path.join(dir, 'a.js'), text: 'x', bundled: path.join(dir, 'missing.mjs'), allowCode: false }, deps);
    expect(r.kind).toBe('error');
  });
});

describe('findIgnoreFile', () => {
  it('finds the nearest .prettierignore above the file', () => {
    const files = new Set([path.join('/w', '.prettierignore'), path.join('/w', 'pkg', '.prettierignore')]);
    const exists = (f: string): boolean => files.has(f);
    expect(findIgnoreFile(path.join('/w', 'pkg', 'src', 'a.js'), exists)).toBe(path.join('/w', 'pkg', '.prettierignore'));
    expect(findIgnoreFile(path.join('/w', 'other', 'a.js'), exists)).toBe(path.join('/w', '.prettierignore'));
    expect(findIgnoreFile(path.join('/elsewhere', 'a.js'), exists)).toBeNull();
  });
});
