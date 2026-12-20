import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  detectFrameworks,
  goTestLocation,
  listCommand,
  mergeResults,
  parseGoList,
  parseGoTestJson,
  parseJestJson,
  parseJUnitXml,
  parsePytestCollect,
  parseVitestList,
  runCommand,
  stripColour,
  testKey,
  type FolderView,
} from './testRunners.js';

// Captured from real runs (vitest 5.1.2, pytest 7.4.2) of a small sample with a
// passing, a failing, a skipped and a grouped test; only the paths are changed.
const VITEST_LIST = "[\n  {\n    \"name\": \"math > adds\",\n    \"file\": \"/w/js/math.test.mjs\",\n    \"location\": {\n      \"line\": 4,\n      \"column\": 3\n    }\n  },\n  {\n    \"name\": \"math > fails on purpose\",\n    \"file\": \"/w/js/math.test.mjs\",\n    \"location\": {\n      \"line\": 7,\n      \"column\": 3\n    }\n  },\n  {\n    \"name\": \"top level test\",\n    \"file\": \"/w/js/math.test.mjs\",\n    \"location\": {\n      \"line\": 13,\n      \"column\": 1\n    }\n  }\n]\n";
const VITEST_RUN = "{\"numTotalTestSuites\":2,\"numPassedTestSuites\":0,\"numFailedTestSuites\":2,\"numPendingTestSuites\":0,\"numTotalTests\":4,\"numPassedTests\":2,\"numFailedTests\":1,\"numPendingTests\":1,\"numTodoTests\":0,\"snapshot\":{\"added\":0,\"failure\":false,\"filesAdded\":0,\"filesRemoved\":0,\"filesRemovedList\":[],\"filesUnmatched\":0,\"filesUpdated\":0,\"matched\":0,\"total\":0,\"unchecked\":0,\"uncheckedKeysByFile\":[],\"unmatched\":0,\"updated\":0,\"didUpdate\":false},\"startTime\":1797777292378,\"success\":false,\"testResults\":[{\"assertionResults\":[{\"ancestorTitles\":[\"math\"],\"fullName\":\"math adds\",\"status\":\"passed\",\"title\":\"adds\",\"duration\":5.678200000000004,\"failureMessages\":[],\"meta\":{},\"tags\":[],\"benchmarks\":[]},{\"ancestorTitles\":[\"math\"],\"fullName\":\"math fails on purpose\",\"status\":\"failed\",\"title\":\"fails on purpose\",\"duration\":16.182799999999986,\"failureMessages\":[\"AssertionError: expected 4 to be 5 // Object.is equality\"],\"meta\":{},\"tags\":[],\"benchmarks\":[]},{\"ancestorTitles\":[\"math\"],\"fullName\":\"math is skipped\",\"status\":\"skipped\",\"title\":\"is skipped\",\"failureMessages\":[],\"meta\":{},\"tags\":[],\"benchmarks\":[]},{\"ancestorTitles\":[],\"fullName\":\"top level test\",\"status\":\"passed\",\"title\":\"top level test\",\"duration\":0.7069999999999936,\"failureMessages\":[],\"meta\":{},\"tags\":[],\"benchmarks\":[]}],\"startTime\":1797777292988,\"endTime\":1797777293011.707,\"status\":\"failed\",\"message\":\"\",\"name\":\"/w/js/math.test.mjs\"}]}";
const PYTEST_COLLECT = "test_calc.py::test_adds\r\ntest_calc.py::test_fails_on_purpose\r\ntest_calc.py::test_skipped\r\ntest_calc.py::TestGroup::test_in_class\r\n\r\n4 tests collected in 0.03s\r\n";
const PYTEST_JUNIT_XUNIT1 = "<?xml version=\"1.0\" encoding=\"utf-8\"?><testsuites><testsuite name=\"pytest\" errors=\"0\" failures=\"1\" skipped=\"1\" tests=\"4\" time=\"0.527\" timestamp=\"2026-12-20T00:00:00\" hostname=\"host\"><testcase classname=\"test_calc\" name=\"test_adds\" file=\"test_calc.py\" line=\"3\" time=\"0.003\" /><testcase classname=\"test_calc\" name=\"test_fails_on_purpose\" file=\"test_calc.py\" line=\"7\" time=\"0.002\"><failure message=\"assert (2 * 2) == 5\">def test_fails_on_purpose():\r\n&gt;       assert 2 * 2 == 5\r\nE       assert (2 * 2) == 5\r\n\r\ntest_calc.py:9: AssertionError</failure></testcase><testcase classname=\"test_calc\" name=\"test_skipped\" file=\"test_calc.py\" line=\"11\" time=\"0.001\"><skipped type=\"pytest.skip\" message=\"not now\">E:\\Temp\\claude\\s\\798965326741\\scratchpad\\testsamples\\py\\test_calc.py:12: not now</skipped></testcase><testcase classname=\"test_calc.TestGroup\" name=\"test_in_class\" file=\"test_calc.py\" line=\"17\" time=\"0.001\" /></testsuite></testsuites>";

const JS = path.resolve('/w/js/math.test.mjs');

describe('vitest', () => {
  it('lists tests with their lines (skipped ones are not listed)', () => {
    expect(parseVitestList(VITEST_LIST)).toEqual([
      { framework: 'vitest', file: JS, name: 'math > adds', line: 4, status: 'unknown' },
      { framework: 'vitest', file: JS, name: 'math > fails on purpose', line: 7, status: 'unknown' },
      { framework: 'vitest', file: JS, name: 'top level test', line: 13, status: 'unknown' },
    ]);
    expect(parseVitestList('not json')).toEqual([]);
  });

  it('reads results, failures with their message, and skipped tests', () => {
    const r = parseJestJson(VITEST_RUN, 'vitest');
    expect(r.map((t) => [t.name, t.status])).toEqual([
      ['math > adds', 'passed'],
      ['math > fails on purpose', 'failed'],
      ['math > is skipped', 'skipped'],
      ['top level test', 'passed'],
    ]);
    expect(r[1]!.message).toMatch(/^AssertionError: expected 4 to be 5/);
    expect(r[0]!.message).toBeUndefined();
    expect(typeof r[0]!.duration).toBe('number');
  });

  it('merges a run into the list: lines kept, statuses taken, the skipped test added', () => {
    const merged = mergeResults(parseVitestList(VITEST_LIST), parseJestJson(VITEST_RUN, 'vitest'));
    expect(merged.map((t) => [t.name, t.status, t.line ?? null])).toEqual([
      ['math > adds', 'passed', 4],
      ['math > fails on purpose', 'failed', 7],
      ['top level test', 'passed', 13],
      ['math > is skipped', 'skipped', null],
    ]);
  });

  it('turns a file that could not load into one failed entry', () => {
    const r = parseJestJson(JSON.stringify({ testResults: [{ name: '/w/js/broken.test.mjs', message: 'SyntaxError: Unexpected token', assertionResults: [] }] }), 'vitest');
    expect(r).toEqual([{ framework: 'vitest', file: path.resolve('/w/js/broken.test.mjs'), name: 'broken.test.mjs', status: 'failed', message: 'SyntaxError: Unexpected token' }]);
  });
});

describe('pytest', () => {
  const root = path.resolve('/w/py');
  const FILE = path.join(root, 'test_calc.py');

  it('lists node ids, with class tests as Class::test', () => {
    expect(parsePytestCollect(PYTEST_COLLECT, root).map((t) => [t.file, t.name])).toEqual([
      [FILE, 'test_adds'],
      [FILE, 'test_fails_on_purpose'],
      [FILE, 'test_skipped'],
      [FILE, 'TestGroup::test_in_class'],
    ]);
  });

  it('reads the xunit1 report: status, 1-based line, failure text', () => {
    const r = parseJUnitXml(PYTEST_JUNIT_XUNIT1, root);
    expect(r.map((t) => [t.name, t.status, t.line])).toEqual([
      ['test_adds', 'passed', 4],
      ['test_fails_on_purpose', 'failed', 8],
      ['test_skipped', 'skipped', 12],
      ['TestGroup::test_in_class', 'passed', 18],
    ]);
    expect(r[1]!.message).toContain('assert (2 * 2) == 5');
    expect(r[1]!.message).toContain('>       assert 2 * 2 == 5');
    // Listed and run names match, so a run updates the listed tests.
    expect(mergeResults(parsePytestCollect(PYTEST_COLLECT, root), r).map((t) => t.status)).toEqual(['passed', 'failed', 'skipped', 'passed']);
  });
});

describe('go', () => {
  it('reads go test -json: top-level tests, subtest output folded into the parent', () => {
    const events = [
      { Action: 'run', Package: 'ex/calc', Test: 'TestAdd' },
      { Action: 'output', Package: 'ex/calc', Test: 'TestAdd', Output: '=== RUN   TestAdd\n' },
      { Action: 'pass', Package: 'ex/calc', Test: 'TestAdd', Elapsed: 0.01 },
      { Action: 'run', Package: 'ex/calc', Test: 'TestSplit' },
      { Action: 'run', Package: 'ex/calc', Test: 'TestSplit/empty' },
      { Action: 'output', Package: 'ex/calc', Test: 'TestSplit/empty', Output: '    calc_test.go:20: got 1, want 0\n' },
      { Action: 'fail', Package: 'ex/calc', Test: 'TestSplit/empty', Elapsed: 0 },
      { Action: 'fail', Package: 'ex/calc', Test: 'TestSplit', Elapsed: 0.02 },
      { Action: 'skip', Package: 'ex/calc', Test: 'TestLater', Elapsed: 0 },
      { Action: 'fail', Package: 'ex/calc', Elapsed: 0.5 },
    ].map((e) => JSON.stringify(e)).join('\n');
    const r = parseGoTestJson(events + '\nnot json\n', (pkg) => '/w/go/' + pkg.split('/').pop());
    expect(r.map((t) => [t.name, t.status, t.duration ?? null, t.file])).toEqual([
      ['TestAdd', 'passed', 10, '/w/go/calc'],
      ['TestSplit', 'failed', 20, '/w/go/calc'],
      ['TestLater', 'skipped', 0, '/w/go/calc'],
    ]);
    expect(r[1]!.message).toContain('calc_test.go:20: got 1, want 0');
  });

  it('lists tests and finds where each is declared', () => {
    const listed = parseGoList('TestAdd\nTestSplit\nExampleAdd\nok  \tex/calc\t0.2s\nTestRoot\nok  \tex\t0.1s\n?   \tex/empty\t[no test files]\n', (pkg) => '/w/go/' + pkg);
    expect(listed.map((t) => [t.name, t.file])).toEqual([
      ['TestAdd', '/w/go/ex/calc'],
      ['TestSplit', '/w/go/ex/calc'],
      ['ExampleAdd', '/w/go/ex/calc'],
      ['TestRoot', '/w/go/ex'],
    ]);
    const files = [{ file: '/w/go/calc_test.go', text: 'package calc\n\nimport "testing"\n\nfunc TestAdd(t *testing.T) {}\n' }];
    expect(goTestLocation('TestAdd', files)).toEqual({ file: '/w/go/calc_test.go', line: 5 });
    expect(goTestLocation('TestNope', files)).toBeNull();
  });
});

describe('stripColour', () => {
  it("removes colour codes, including pytest's XML-escaped ones", () => {
    expect(stripColour('#x1B[94mdef#x1B[39;49;00m test():#x1B[90m#x1B[39;49;00m')).toBe('def test():');
    expect(stripColour('\u001b[31mAssertionError\u001b[39m: expected')).toBe('AssertionError: expected');
    const xml = '<testsuites><testsuite><testcase classname="t" name="test_a" file="t.py" line="0"><failure message="x">#x1B[1m#x1B[31mE       assert 1 == 2#x1B[0m</failure></testcase></testsuite></testsuites>';
    expect(parseJUnitXml(xml, '/w')[0]!.message).toBe('E       assert 1 == 2');
  });
});

describe('detectFrameworks', () => {
  const view = (files: Record<string, string>): FolderView => ({
    read: (f) => files[f.replace(/\\/g, '/')] ?? null,
    list: (d) => {
      // Files and folders directly in d.
      const dir = d.replace(/\\/g, '/').replace(/\/$/, '');
      return [...new Set(Object.keys(files).filter((f) => f.startsWith(dir + '/')).map((f) => f.slice(dir.length + 1).split('/')[0]!))];
    },
  });
  const root = '/w';

  it('finds each framework from the project files', () => {
    expect(detectFrameworks(root, view({ '/w/package.json': JSON.stringify({ devDependencies: { vitest: '^5' } }) }))).toEqual(['vitest']);
    expect(detectFrameworks(root, view({ '/w/package.json': JSON.stringify({ scripts: { test: 'jest --ci' } }) }))).toEqual(['jest']);
    expect(detectFrameworks(root, view({ '/w/pyproject.toml': '[tool.pytest.ini_options]\n' }))).toEqual(['pytest']);
    expect(detectFrameworks(root, view({ '/w/tests/test_api.py': '' }))).toEqual(['pytest']);
    expect(detectFrameworks(root, view({ '/w/go.mod': 'module ex\n', '/w/package.json': '{ broken' }))).toEqual(['go']);
    expect(detectFrameworks(root, view({ '/w/README.md': '' }))).toEqual([]);
  });
});

describe('commands', () => {
  const root = path.resolve('/w');
  it('lists and runs with the reports the readers expect', () => {
    expect(listCommand('vitest', root, 'vitest')?.args).toEqual(['list', '--json']);
    expect(listCommand('jest', root, 'jest')).toBeNull();
    expect(runCommand('pytest', root, 'python', '/tmp/r.xml', { file: path.join(root, 'tests', 'test_a.py'), name: 'TestGroup::test_x' }).args).toEqual([
      '-m', 'pytest', '-q', '-o', 'junit_family=xunit1', '--junitxml=/tmp/r.xml', 'tests/test_a.py::TestGroup::test_x',
    ]);
    expect(runCommand('vitest', root, 'vitest', '/tmp/r.json', { file: path.join(root, 'src', 'a.test.ts'), name: 'math > adds (2+2)' }).args).toEqual([
      'run', '--reporter=json', '--outputFile=/tmp/r.json', 'src/a.test.ts', '-t', '^math > adds \\(2\\+2\\)$',
    ]);
    expect(runCommand('jest', root, 'jest', '/tmp/r.json', { file: path.join(root, 'a.test.js'), name: 'math > adds' }).args.slice(-2)).toEqual(['-t', '^math adds$']);
    expect(runCommand('go', root, 'go', '', { file: path.join(root, 'calc'), name: 'TestAdd' }).args).toEqual(['test', '-json', '-run', '^TestAdd$', './calc']);
    expect(runCommand('go', root, 'go', '').args).toEqual(['test', '-json', './...']);
  });

  it('keys a test the same however its path is spelled', () => {
    expect(testKey({ framework: 'vitest', file: 'C:\\W\\a.ts', name: 'x' })).toBe(testKey({ framework: 'vitest', file: 'c:/w/a.ts', name: 'x' }));
  });
});
