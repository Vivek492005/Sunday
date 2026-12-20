/**
 * Test Explorer against the real runners, in temporary projects:
 *  - vitest always (this repo's own, linked into the project's node_modules);
 *  - pytest where `python -m pytest` works;
 *  - go where `go` is on PATH.
 * Each lists the tests, runs them all (pass, fail, skip), and runs one.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { findOnPath } from './detectedLanguageServers.js';
import { discoverTests, runTests, type TestServiceDeps } from './testService.js';

const which = (name: string): string | null =>
  findOnPath(name, {
    path: process.env.PATH ?? process.env.Path ?? '',
    pathext: process.env.PATHEXT,
    platform: process.platform,
    isFile: (p) => {
      try {
        return statSync(p).isFile();
      } catch {
        return false;
      }
    },
  });

const deps: TestServiceDeps = {
  fs: {
    read: (f) => {
      try {
        return readFileSync(f, 'utf8');
      } catch {
        return null;
      }
    },
    list: (d) => {
      try {
        return readdirSync(d);
      } catch {
        return [];
      }
    },
    isFile: (p) => {
      try {
        return statSync(p).isFile();
      } catch {
        return false;
      }
    },
  },
  which,
  node: { command: process.execPath, env: {} },
  // This test runs inside vitest; a user's environment has none of its variables.
  env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VITEST|TEST$|NODE_ENV$)/i.test(k))),
  platform: process.platform,
};

const dirs: string[] = [];
const project = (files: Record<string, string>): string => {
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'sunday-tests-live-')));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('vitest (this repo\u2019s own)', { timeout: 120_000 }, () => {
  const root = project({
    'package.json': JSON.stringify({ name: 'sample', private: true, type: 'module', devDependencies: { vitest: '*' } }),
    'math.test.mjs': [
      "import { describe, expect, it } from 'vitest';",
      "describe('math', () => {",
      "  it('adds', () => { expect(1 + 1).toBe(2); });",
      "  it('fails on purpose', () => { expect(2 * 2).toBe(5); });",
      "  it.skip('is skipped', () => {});",
      '});',
      '',
    ].join('\n'),
  });
  // node_modules/vitest -> this repo's vitest (a junction on Windows needs no admin rights).
  const vitestDir = path.dirname(createRequire(import.meta.url).resolve('vitest/package.json'));
  mkdirSync(path.join(root, 'node_modules'), { recursive: true });
  symlinkSync(vitestDir, path.join(root, 'node_modules', 'vitest'), process.platform === 'win32' ? 'junction' : 'dir');

  it('lists the tests with their lines', async () => {
    const d = await discoverTests(root, deps);
    expect(d.frameworks).toEqual(['vitest']);
    expect(d.problems).toEqual([]);
    expect(d.tests.map((t) => [t.name, t.line])).toEqual([
      ['math > adds', 3],
      ['math > fails on purpose', 4],
    ]);
  });

  it('runs them: pass, fail with its message, skip', async () => {
    const r = await runTests(root, 'vitest', deps);
    expect(r.error).toBeUndefined();
    expect(r.tests.map((t) => [t.name, t.status])).toEqual([
      ['math > adds', 'passed'],
      ['math > fails on purpose', 'failed'],
      ['math > is skipped', 'skipped'],
    ]);
    expect(r.tests[1]!.message).toMatch(/expected 4 to be 5/);
  });

  it('runs one test', async () => {
    const r = await runTests(root, 'vitest', deps, { file: path.join(root, 'math.test.mjs'), name: 'math > adds' });
    expect(r.tests.filter((t) => t.status === 'passed' || t.status === 'failed').map((t) => [t.name, t.status])).toEqual([['math > adds', 'passed']]);
  });
});

const python = process.platform === 'win32' ? which('python') : which('python3') ?? which('python');
const hasPytest = (() => {
  if (!python) return false;
  try {
    execFileSync(python, ['-m', 'pytest', '--version'], { stdio: 'ignore', timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
})();
if (!hasPytest) console.log('pytest live test skipped: no Python with pytest on PATH');

describe.skipIf(!hasPytest)('pytest', { timeout: 120_000 }, () => {
  const root = project({
    'test_calc.py': [
      'import pytest',
      '',
      'def test_adds():',
      '    assert 1 + 1 == 2',
      '',
      'def test_fails_on_purpose():',
      '    assert 2 * 2 == 5',
      '',
      '@pytest.mark.skip(reason="not now")',
      'def test_skipped():',
      '    pass',
      '',
      'class TestGroup:',
      '    def test_in_class(self):',
      '        assert True',
      '',
    ].join('\n'),
  });

  it('lists, runs (with lines and the failure), and runs one test', async () => {
    const d = await discoverTests(root, deps);
    expect(d.frameworks).toEqual(['pytest']);
    expect(d.tests.map((t) => t.name)).toEqual(['test_adds', 'test_fails_on_purpose', 'test_skipped', 'TestGroup::test_in_class']);
    const r = await runTests(root, 'pytest', deps);
    expect(r.tests.map((t) => [t.name, t.status, t.line])).toEqual([
      ['test_adds', 'passed', 3],
      ['test_fails_on_purpose', 'failed', 6],
      ['test_skipped', 'skipped', 9], // pytest gives a decorated test the decorator's line
      ['TestGroup::test_in_class', 'passed', 14],
    ]);
    expect(r.tests[1]!.message).toContain('assert (2 * 2) == 5');
    expect(r.tests[1]!.message).not.toMatch(/#x1B|\u001b/); // no colour codes
    const one = await runTests(root, 'pytest', deps, { file: path.join(root, 'test_calc.py'), name: 'TestGroup::test_in_class' });
    expect(one.tests.map((t) => [t.name, t.status])).toEqual([['TestGroup::test_in_class', 'passed']]);
  });
});

const go = which('go');
if (!go) console.log('go live test skipped: no go on PATH');

describe.skipIf(!go)('go', { timeout: 300_000 }, () => {
  const root = project({
    'go.mod': 'module example.com/calc\n\ngo 1.21\n',
    'calc.go': 'package calc\n\nfunc Add(a, b int) int { return a + b }\n',
    'calc_test.go': [
      'package calc',
      '',
      'import "testing"',
      '',
      'func TestAdd(t *testing.T) {',
      '\tif Add(2, 2) != 4 {',
      '\t\tt.Fatal("bad")',
      '\t}',
      '}',
      '',
      'func TestFails(t *testing.T) {',
      '\tt.Errorf("got %d, want %d", Add(2, 2), 5)',
      '}',
      '',
    ].join('\n'),
  });

  it('lists, runs (with lines and the failure), and runs one test', async () => {
    const d = await discoverTests(root, deps);
    expect(d.frameworks).toEqual(['go']);
    expect(d.tests.map((t) => [t.name, path.basename(t.file), t.line])).toEqual([
      ['TestAdd', 'calc_test.go', 5],
      ['TestFails', 'calc_test.go', 11],
    ]);
    const r = await runTests(root, 'go', deps);
    expect(r.tests.map((t) => [t.name, t.status])).toEqual([
      ['TestAdd', 'passed'],
      ['TestFails', 'failed'],
    ]);
    expect(r.tests[1]!.message).toContain('got 4, want 5');
    const one = await runTests(root, 'go', deps, { file: root, name: 'TestAdd' });
    expect(one.tests.map((t) => [t.name, t.status])).toEqual([['TestAdd', 'passed']]);
  });
});
