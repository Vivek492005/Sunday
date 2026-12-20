/**
 * Test Explorer, the renderer side (pure): the tree of files and tests, a
 * file's status from its tests', the counts above the tree, and how a run's
 * results update the listed tests.
 */
import type { TestCase, TestStatus } from '../../electron/preload';

/** The same key the main process uses: framework, file (any spelling), name. */
export function testKey(t: Pick<TestCase, 'framework' | 'file' | 'name'>): string {
  return `${t.framework}|${t.file.replace(/\\/g, '/').toLowerCase()}|${t.name}`;
}

/**
 * The listed tests with a run's results: a listed test keeps its line and takes
 * the result's status and message; a test only the run knows is added. Tests
 * of the same framework that the run did not report keep their status, so
 * running one test leaves the others as they were.
 */
export function mergeTests(listed: TestCase[], results: TestCase[]): TestCase[] {
  const byKey = new Map(listed.map((t) => [testKey(t), t]));
  for (const r of results) {
    const prev = byKey.get(testKey(r));
    // A test filtered out of a single-test run is reported as skipped; keep what it was.
    if (prev && r.status === 'skipped' && prev.status !== 'unknown' && prev.status !== 'skipped') continue;
    byKey.set(testKey(r), prev ? { ...prev, ...r, line: r.line ?? prev.line } : r);
  }
  return [...byKey.values()];
}

/** A file's status from its tests: any failure fails it, any test not run yet leaves it not run. */
export function fileStatus(tests: TestCase[]): TestStatus {
  if (tests.some((t) => t.status === 'failed')) return 'failed';
  if (tests.some((t) => t.status === 'unknown')) return 'unknown';
  if (tests.some((t) => t.status === 'passed')) return 'passed';
  return 'skipped';
}

export interface TestFileNode {
  file: string;
  /** The file's path relative to the folder, with forward slashes. */
  label: string;
  status: TestStatus;
  tests: TestCase[];
}

/** Files (by path) with their tests (by line, then name). */
export function testTree(tests: TestCase[], root: string): TestFileNode[] {
  const norm = (p: string): string => p.replace(/\\/g, '/');
  const base = norm(root).replace(/\/$/, '') + '/';
  const groups = new Map<string, TestCase[]>();
  for (const t of tests) {
    const k = norm(t.file).toLowerCase();
    const list = groups.get(k) ?? [];
    list.push(t);
    groups.set(k, list);
  }
  return [...groups.values()]
    .map((list) => {
      const file = list[0]!.file;
      const n = norm(file);
      const label = n.toLowerCase().startsWith(base.toLowerCase()) ? n.slice(base.length) : n;
      const sorted = [...list].sort((a, b) => (a.line ?? 1e9) - (b.line ?? 1e9) || a.name.localeCompare(b.name));
      return { file, label: label || n.split('/').pop() || n, status: fileStatus(sorted), tests: sorted };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** "3 passed · 1 failed · 1 skipped", or "5 tests" before anything ran. */
export function testSummary(tests: TestCase[]): string {
  const n = (s: TestStatus): number => tests.filter((t) => t.status === s).length;
  if (!tests.length) return 'No tests found';
  const ran = n('passed') + n('failed');
  if (!ran) return `${tests.length} test${tests.length === 1 ? '' : 's'}`;
  return [
    n('passed') && `${n('passed')} passed`,
    n('failed') && `${n('failed')} failed`,
    n('skipped') && `${n('skipped')} skipped`,
    n('unknown') && `${n('unknown')} not run`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The first lines of a failure message, for under the test (the rest is in the output). */
export function shortFailure(message: string | undefined, lines = 8): string {
  if (!message) return '';
  const all = message.replace(/\r\n/g, '\n').split('\n');
  return all.length > lines ? `${all.slice(0, lines).join('\n')}\n…` : all.join('\n');
}
