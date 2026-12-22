import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  findConfigFolder,
  messageWithoutRule,
  runStylelint,
  stylelintConfigStamp,
  stylelintVersion,
  type StylelintApi,
  type StylelintRunDeps,
} from './stylelintRunner.js';

// The repository's own Stylelint (a dev dependency, tests only) stands in for
// a project's: the temp projects below have no node_modules of their own.
const STYLELINT = createRequire(import.meta.url).resolve('stylelint');

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunday-stylelint-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

const exists = (file: string): boolean => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};
const readText = (file: string): string | null => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};
const load = async (p: string): Promise<StylelintApi> => {
  const m = (await import(pathToFileURL(p).href)) as StylelintApi & { default?: StylelintApi };
  return typeof m.lint === 'function' ? m : m.default!;
};
const deps = (over: Partial<StylelintRunDeps> = {}): StylelintRunDeps => ({ load, exists, readText, resolveProjectStylelint: () => STYLELINT, ...over });

/** A script config that leaves a marker file when Stylelint imports it. */
function project(rules: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  fs.writeFileSync(
    path.join(dir, 'stylelint.config.mjs'),
    `import fs from 'node:fs';\nfs.writeFileSync(new URL('./ran.txt', import.meta.url), 'yes');\n` +
      `export default ${JSON.stringify({ rules, ...extra })};\n`,
  );
  return path.join(dir, 'site.css');
}
const ran = (): boolean => fs.existsSync(path.join(dir, 'ran.txt'));

// The first test loads all of Stylelint: slow while the whole suite runs in parallel.
describe('runStylelint with a real Stylelint', { timeout: 30_000 }, () => {
  it('runs nothing until the folder is allowed', async () => {
    const file = project({ 'color-no-invalid-hex': true });
    const r = await runStylelint({ filePath: file, text: 'a { color: #ff; }\n', fix: false, allowCode: false }, deps());
    expect(r).toEqual({ kind: 'needs-code', folder: dir });
    expect(ran()).toBe(false);
  });

  it("gives each problem's rule, severity, place and whether Fix All can fix it", async () => {
    const file = project({ 'color-no-invalid-hex': true, 'length-zero-no-unit': [true, { severity: 'warning' }] });
    const r = await runStylelint({ filePath: file, text: 'a {\n  color: #ff;\n  margin: 0px;\n}\n', fix: false, allowCode: true }, deps());
    expect(ran()).toBe(true);
    if (r.kind !== 'linted') throw new Error(JSON.stringify(r));
    expect(r.version).toMatch(/^\d+\.\d+\.\d+/);
    const byRule = Object.fromEntries(r.problems.map((p) => [p.ruleId, p]));
    expect(byRule['color-no-invalid-hex']).toEqual({
      ruleId: 'color-no-invalid-hex',
      severity: 2,
      message: 'Invalid hex color "#ff"',
      line: 2,
      column: 10,
      endLine: 2,
      endColumn: 13,
    });
    expect(byRule['length-zero-no-unit']).toMatchObject({ severity: 1, line: 3, column: 12, fixable: true });
  });

  it('returns the text with every auto-fix applied', async () => {
    const file = project({ 'length-zero-no-unit': true, 'color-hex-length': 'short' });
    const r = await runStylelint({ filePath: file, text: 'a {\n  margin: 0px;\n  color: #ffffff;\n}\n', fix: true, allowCode: true }, deps());
    expect(r).toMatchObject({ kind: 'fixed', text: 'a {\n  margin: 0;\n  color: #fff;\n}\n' });
  });

  it('reports a parse error with no rule (no comment turns it off)', async () => {
    const file = project({ 'color-no-invalid-hex': true });
    const r = await runStylelint({ filePath: file, text: 'a {\n  color: red;\n', fix: false, allowCode: true }, deps());
    if (r.kind !== 'linted') throw new Error(JSON.stringify(r));
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatchObject({ ruleId: null, severity: 2, line: 1 });
  });

  it("leaves a file the project's config ignores", async () => {
    const file = project({ 'color-no-invalid-hex': true }, { ignoreFiles: ['**/site.css'] });
    const r = await runStylelint({ filePath: file, text: 'a { color: #ff; }\n', fix: false, allowCode: true }, deps());
    expect(r).toEqual({ kind: 'ignored' });
  });

  it('shows a rule set with a wrong option as a problem on the first line', async () => {
    const file = project({ 'color-hex-length': 'sometimes' });
    const r = await runStylelint({ filePath: file, text: 'a { color: #fff; }\n', fix: false, allowCode: true }, deps());
    if (r.kind !== 'linted') throw new Error(JSON.stringify(r));
    expect(r.problems[0]).toMatchObject({ ruleId: null, severity: 2, line: 1, message: expect.stringMatching(/^Stylelint config: .*color-hex-length/) });
  });

  it('reports a config that throws, with its first line', async () => {
    fs.writeFileSync(path.join(dir, 'stylelint.config.mjs'), "throw new Error('bad config\\nmore detail');\n");
    const r = await runStylelint({ filePath: path.join(dir, 'site.css'), text: 'a {}\n', fix: false, allowCode: true }, deps());
    expect(r.kind).toBe('error');
    if (r.kind === 'error') expect(r.error).toContain('bad config');
  });
});

describe('runStylelint without a project Stylelint', () => {
  it('does nothing when the project has no Stylelint config or no Stylelint', async () => {
    const file = path.join(dir, 'site.css');
    expect(await runStylelint({ filePath: file, text: 'a {}', fix: false, allowCode: true }, deps())).toEqual({ kind: 'none' });
    project({ 'color-no-invalid-hex': true });
    expect(await runStylelint({ filePath: file, text: 'a {}', fix: false, allowCode: true }, deps({ resolveProjectStylelint: () => null }))).toEqual({
      kind: 'none',
    });
    expect(ran()).toBe(false);
  });
});

describe('findConfigFolder', () => {
  it('finds the nearest folder with a config file or a "stylelint" key in package.json', () => {
    const sub = path.join(dir, 'pkg', 'styles');
    fs.mkdirSync(sub, { recursive: true });
    const file = path.join(sub, 'a.scss');
    expect(findConfigFolder(file, deps())).toBeNull();
    fs.writeFileSync(path.join(dir, '.stylelintrc.json'), '{}');
    expect(findConfigFolder(file, deps())).toBe(dir);
    fs.writeFileSync(path.join(dir, 'pkg', 'package.json'), '{ "name": "x" }');
    expect(findConfigFolder(file, deps())).toBe(dir);
    fs.writeFileSync(path.join(dir, 'pkg', 'package.json'), '{ "name": "x", "stylelint": { "rules": {} } }');
    expect(findConfigFolder(file, deps())).toBe(path.join(dir, 'pkg'));
  });
});

describe('helpers', () => {
  it('drops the " (rule)" Stylelint puts at the end of each message', () => {
    expect(messageWithoutRule('Invalid hex color "#ff" (color-no-invalid-hex)', 'color-no-invalid-hex')).toBe('Invalid hex color "#ff"');
    expect(messageWithoutRule('Unclosed block', 'CssSyntaxError')).toBe('Unclosed block');
  });

  it("reads the version of the Stylelint package an entry belongs to", () => {
    expect(stylelintVersion(STYLELINT, deps())).toMatch(/^\d+\.\d+\.\d+$/);
    expect(stylelintVersion(path.join(dir, 'lib', 'index.mjs'), deps())).toBe('');
  });
});

describe('stylelintConfigStamp', () => {
  it("changes when a script config changes, and names the config's folder", () => {
    const mtimes = new Map<string, number>();
    const d = { exists, readText, mtime: (f: string) => mtimes.get(f) ?? null };
    const file = path.join(dir, 'site.css');
    expect(stylelintConfigStamp(file, d)).toBeNull();
    fs.writeFileSync(path.join(dir, '.stylelintrc.json'), '{}');
    const jsonOnly = stylelintConfigStamp(file, d);
    expect(jsonOnly?.folder).toBe(dir);
    mtimes.set(path.join(dir, '.stylelintrc.json'), 5); // JSON is read on every check: no new worker
    expect(stylelintConfigStamp(file, d)).toEqual(jsonOnly);
    const script = path.join(dir, 'stylelint.config.mjs');
    fs.writeFileSync(script, 'export default {};');
    mtimes.set(script, 1);
    const first = stylelintConfigStamp(file, d)!.stamp;
    mtimes.set(script, 2);
    expect(stylelintConfigStamp(file, d)!.stamp).not.toBe(first);
  });
});
