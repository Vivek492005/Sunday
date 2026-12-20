import { describe, expect, it } from 'vitest';
import type { TestCase } from '../../electron/preload';
import { fileStatus, mergeTests, shortFailure, testKey, testSummary, testTree } from './testExplorer';

const t = (name: string, over: Partial<TestCase> = {}): TestCase => ({ framework: 'vitest', file: 'C:\\w\\src\\a.test.ts', name, status: 'unknown', ...over });

describe('mergeTests', () => {
  it('keeps listed lines, takes statuses, adds tests only the run knows', () => {
    const listed = [t('a > one', { line: 3 }), t('a > two', { line: 7 })];
    const run = [t('a > one', { status: 'passed', file: 'c:/w/src/a.test.ts' }), t('a > two', { status: 'failed', message: 'boom' }), t('a > skip', { status: 'skipped' })];
    expect(mergeTests(listed, run).map((x) => [x.name, x.status, x.line ?? null, x.message ?? null])).toEqual([
      ['a > one', 'passed', 3, null],
      ['a > two', 'failed', 7, 'boom'],
      ['a > skip', 'skipped', null, null],
    ]);
  });

  it('a single-test run leaves the other tests as they were', () => {
    const before = [t('a > one', { status: 'failed' }), t('a > two', { status: 'passed' })];
    const run = [t('a > one', { status: 'passed' }), t('a > two', { status: 'skipped' })];
    expect(mergeTests(before, run).map((x) => x.status)).toEqual(['passed', 'passed']);
  });

  it('keys tests the same however the path is spelled', () => {
    expect(testKey(t('x'))).toBe(testKey(t('x', { file: 'c:/W/src/A.test.ts' })));
  });
});

describe('tree and status', () => {
  it('groups by file (relative label), sorts tests by line', () => {
    const tree = testTree([t('b', { line: 9 }), t('a', { line: 2 }), t('c', { file: 'C:\\w\\lib\\b.test.ts', status: 'passed' })], 'C:\\w');
    expect(tree.map((f) => [f.label, f.status, f.tests.map((x) => x.name)])).toEqual([
      ['lib/b.test.ts', 'passed', ['c']],
      ['src/a.test.ts', 'unknown', ['a', 'b']],
    ]);
  });

  it('a failure fails the file; a test not run leaves it not run', () => {
    expect(fileStatus([t('a', { status: 'passed' }), t('b', { status: 'failed' })])).toBe('failed');
    expect(fileStatus([t('a', { status: 'passed' }), t('b')])).toBe('unknown');
    expect(fileStatus([t('a', { status: 'skipped' })])).toBe('skipped');
  });

  it('counts above the tree', () => {
    expect(testSummary([])).toBe('No tests found');
    expect(testSummary([t('a'), t('b')])).toBe('2 tests');
    expect(testSummary([t('a', { status: 'passed' }), t('b', { status: 'failed' }), t('c', { status: 'skipped' }), t('d')])).toBe('1 passed · 1 failed · 1 skipped · 1 not run');
  });

  it('shortens a long failure message', () => {
    expect(shortFailure(Array.from({ length: 12 }, (_, i) => `l${i}`).join('\r\n'), 3)).toBe('l0\nl1\nl2\n…');
    expect(shortFailure(undefined)).toBe('');
  });
});
