/**
 * Test Explorer, the main-process side: which test frameworks a folder uses,
 * the commands that list and run its tests, and readers for what those
 * commands write. The runners are the project's own (nothing is downloaded):
 *
 *   vitest  `vitest list --json` (names, files, lines; skipped tests left out)
 *           `vitest run --reporter=json --outputFile=<f>` (results)
 *   jest    `jest --json --outputFile=<f>` (results; same shape as vitest's)
 *   pytest  `python -m pytest --collect-only -q` (node ids)
 *           `-o junit_family=xunit1 --junitxml=<f>` (results with file and 0-based line)
 *   go      `go test -json ./...` (one JSON event per line)
 *
 * The formats were read from real runs of vitest 5.1 and pytest 7.4 (the
 * fixtures in testRunners.test.ts); jest and go follow their documented JSON.
 * Pure apart from the small fs view passed in, so it is unit-tested.
 */
import path from 'node:path';

export type TestFramework = 'vitest' | 'jest' | 'pytest' | 'go';
export type TestStatus = 'passed' | 'failed' | 'skipped' | 'unknown';

export interface TestCase {
  framework: TestFramework;
  /** Absolute path of the file that defines the test (Go: the package folder when no file is known). */
  file: string;
  /** The name as the framework shows it: "suite > test" (vitest/jest), "Class::test" (pytest), "TestName" (go). */
  name: string;
  /** 1-based line of the test, when known. */
  line?: number;
  status: TestStatus;
  /** Milliseconds. */
  duration?: number;
  /** The failure text, for a failed test. */
  message?: string;
}

/** A key that is the same for a test however it was found (listed or run). */
export function testKey(t: Pick<TestCase, 'framework' | 'file' | 'name'>): string {
  return `${t.framework}|${t.file.replace(/\\/g, '/').toLowerCase()}|${t.name}`;
}

/**
 * Text without terminal colour codes: ESC[...m, and the #x1B[...m that
 * pytest's JUnit report writes in place of the ESC character.
 */
export function stripColour(text: string): string {
  return text.replace(/(?:\x1b|#x1B)\[[0-9;]*m/g, '');
}

// ---------------------------------------------------------------- vitest / jest

interface VitestListItem {
  name: string;
  file: string;
  location?: { line: number; column: number };
}

/** `vitest list --json`. */
export function parseVitestList(json: string): TestCase[] {
  let items: VitestListItem[];
  try {
    items = JSON.parse(json) as VitestListItem[];
  } catch {
    return [];
  }
  if (!Array.isArray(items)) return [];
  return items
    .filter((i) => i && typeof i.name === 'string' && typeof i.file === 'string')
    .map((i) => ({ framework: 'vitest' as const, file: path.resolve(i.file), name: i.name, line: i.location?.line, status: 'unknown' as const }));
}

interface JestJson {
  testResults?: Array<{
    name: string;
    message?: string;
    assertionResults?: Array<{
      ancestorTitles?: string[];
      title: string;
      status: string;
      duration?: number | null;
      failureMessages?: string[];
      location?: { line: number; column: number } | null;
    }>;
  }>;
}

const JEST_STATUS: Record<string, TestStatus> = { passed: 'passed', failed: 'failed', skipped: 'skipped', pending: 'skipped', todo: 'skipped', disabled: 'skipped' };

/**
 * The JSON report of `vitest run --reporter=json` or `jest --json` (the same
 * shape). A file that failed to load (a syntax error) becomes one failed
 * entry named after the file, with the error as its message.
 */
export function parseJestJson(json: string, framework: 'vitest' | 'jest'): TestCase[] {
  let doc: JestJson;
  try {
    doc = JSON.parse(json) as JestJson;
  } catch {
    return [];
  }
  const out: TestCase[] = [];
  for (const file of doc.testResults ?? []) {
    const abs = path.resolve(file.name);
    const cases = file.assertionResults ?? [];
    if (!cases.length && file.message) {
      out.push({ framework, file: abs, name: path.basename(abs), status: 'failed', message: stripColour(file.message) });
      continue;
    }
    for (const a of cases) {
      const name = [...(a.ancestorTitles ?? []), a.title].join(' > ');
      const status = JEST_STATUS[a.status] ?? 'unknown';
      out.push({
        framework,
        file: abs,
        name,
        line: a.location?.line ?? undefined,
        status,
        ...(typeof a.duration === 'number' ? { duration: Math.round(a.duration) } : {}),
        ...(status === 'failed' && a.failureMessages?.length ? { message: stripColour(a.failureMessages.join('\n')) } : {}),
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------- pytest

/** `pytest --collect-only -q`: one node id per line ("tests/test_a.py::Class::test"). */
export function parsePytestCollect(text: string, cwd: string): TestCase[] {
  const out: TestCase[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const sep = line.indexOf('::');
    if (sep <= 0 || /\s/.test(line.slice(0, sep))) continue;
    out.push({ framework: 'pytest', file: path.resolve(cwd, line.slice(0, sep)), name: line.slice(sep + 2), status: 'unknown' });
  }
  return out;
}

function xmlUnescape(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? xmlUnescape(m[1]!) : undefined;
}

/**
 * A JUnit XML report from pytest with junit_family=xunit1 (it has file and a
 * 0-based line on each testcase). The test's name is "Class::test" when the
 * classname ends in a class, as in pytest's node ids.
 */
export function parseJUnitXml(xml: string, cwd: string): TestCase[] {
  const out: TestCase[] = [];
  const re = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const tag = m[1]!;
    const body = m[3] ?? '';
    const name = attr(tag, 'name');
    const file = attr(tag, 'file');
    if (!name || !file) continue;
    const classname = attr(tag, 'classname') ?? '';
    const moduleName = file.replace(/\\/g, '/').replace(/\.py$/, '').split('/').join('.');
    const cls = classname.startsWith(moduleName + '.') ? classname.slice(moduleName.length + 1).split('.').join('::') : '';
    const line = attr(tag, 'line');
    const time = attr(tag, 'time');
    const failure = /<(failure|error)\b([^>]*)>([\s\S]*?)<\/\1>|<(failure|error)\b([^>]*)\/>/.exec(body);
    const skipped = /<skipped\b/.test(body);
    out.push({
      framework: 'pytest',
      file: path.resolve(cwd, file),
      name: cls ? `${cls}::${name}` : name,
      ...(line !== undefined && /^\d+$/.test(line) ? { line: Number(line) + 1 } : {}),
      status: failure ? 'failed' : skipped ? 'skipped' : 'passed',
      ...(time && !Number.isNaN(Number(time)) ? { duration: Math.round(Number(time) * 1000) } : {}),
      ...(failure ? { message: stripColour(xmlUnescape(failure[3] ?? attr(failure[2] ?? failure[5] ?? '', 'message') ?? '')).trim() } : {}),
    });
  }
  return out;
}

// ---------------------------------------------------------------- go

interface GoEvent {
  Action?: string;
  Package?: string;
  Test?: string;
  Elapsed?: number;
  Output?: string;
}

/**
 * `go test -json` output (one event per line). Each top-level test of each
 * package becomes a case; subtests (Name/sub) are left out of the tree and
 * their output goes to their parent's message. `pkgDir` maps a package
 * import path to its folder.
 */
export function parseGoTestJson(text: string, pkgDir: (pkg: string) => string): TestCase[] {
  const byKey = new Map<string, TestCase & { output: string[] }>();
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.startsWith('{')) continue;
    let e: GoEvent;
    try {
      e = JSON.parse(raw) as GoEvent;
    } catch {
      continue;
    }
    if (!e.Test || !e.Package) continue;
    const top = e.Test.split('/')[0]!;
    const key = `${e.Package}|${top}`;
    let t = byKey.get(key);
    if (!t) {
      t = { framework: 'go', file: pkgDir(e.Package), name: top, status: 'unknown', output: [] };
      byKey.set(key, t);
    }
    if (e.Action === 'output' && e.Output) t.output.push(e.Output);
    if (e.Test !== top) continue;
    if (e.Action === 'pass') t.status = 'passed';
    else if (e.Action === 'fail') t.status = 'failed';
    else if (e.Action === 'skip') t.status = 'skipped';
    if (typeof e.Elapsed === 'number' && (e.Action === 'pass' || e.Action === 'fail' || e.Action === 'skip')) t.duration = Math.round(e.Elapsed * 1000);
  }
  return [...byKey.values()].map(({ output, ...t }) => (t.status === 'failed' ? { ...t, message: stripColour(output.join('')).trim() } : t));
}

/**
 * `go test -list . ./...`: each package's test names (Test…, Example…,
 * Fuzz…), then a line "ok  <package>  <time>" (or "?  <package>  [no test
 * files]"). `pkgDir` maps a package import path to its folder.
 */
export function parseGoList(text: string, pkgDir: (pkg: string) => string): TestCase[] {
  const out: TestCase[] = [];
  let pending: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim();
    if (/^(Test|Example|Fuzz)\w*$/.test(l)) {
      pending.push(l);
      continue;
    }
    const end = /^(ok|FAIL|\?)\s+(\S+)/.exec(l);
    if (end) {
      const dir = pkgDir(end[2]!);
      out.push(...pending.map((name) => ({ framework: 'go' as const, file: dir, name, status: 'unknown' as const })));
      pending = [];
    }
  }
  return out;
}

/** The file and line that declare a Go test, found by reading the package's _test.go files. */
export function goTestLocation(name: string, files: Array<{ file: string; text: string }>): { file: string; line: number } | null {
  const re = new RegExp(`^func\\s+${name}\\s*\\(`, 'm');
  for (const f of files) {
    const m = re.exec(f.text);
    if (m) return { file: f.file, line: f.text.slice(0, m.index).split('\n').length };
  }
  return null;
}

// ---------------------------------------------------------------- detection and commands

export interface FolderView {
  /** File text, or null when missing. */
  read(file: string): string | null;
  /** Names in a folder ([] when missing). */
  list(dir: string): string[];
}

/** The frameworks a folder uses, from its own files (not what is installed). */
export function detectFrameworks(root: string, fs: FolderView): TestFramework[] {
  const found: TestFramework[] = [];
  const pkg = fs.read(path.join(root, 'package.json'));
  if (pkg) {
    try {
      const j = JSON.parse(pkg) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; scripts?: Record<string, string> };
      const deps = { ...j.dependencies, ...j.devDependencies };
      const scripts = Object.values(j.scripts ?? {}).join(' ');
      if ('vitest' in deps || /\bvitest\b/.test(scripts)) found.push('vitest');
      if ('jest' in deps || /\bjest\b/.test(scripts)) found.push('jest');
    } catch {
      /* a broken package.json lists nothing */
    }
  }
  const names = fs.list(root);
  const pyproject = fs.read(path.join(root, 'pyproject.toml')) ?? '';
  const setupCfg = fs.read(path.join(root, 'setup.cfg')) ?? '';
  if (
    names.includes('pytest.ini') ||
    names.includes('conftest.py') ||
    /\[tool\.pytest/.test(pyproject) ||
    /\[tool:pytest\]/.test(setupCfg) ||
    names.some((n) => /^test_.*\.py$|_test\.py$/.test(n)) ||
    (names.includes('tests') && fs.list(path.join(root, 'tests')).some((n) => /^test_.*\.py$|_test\.py$/.test(n)))
  ) {
    found.push('pytest');
  }
  if (names.includes('go.mod')) found.push('go');
  return found;
}

export interface TestCommand {
  command: string;
  args: string[];
  cwd: string;
  /** Where the runner writes its report, when not on stdout. */
  reportFile?: string;
}

/** The project's own runner binary in node_modules/.bin, else null. */
export function localBin(root: string, name: string, fs: FolderView, platform: NodeJS.Platform): string | null {
  const bin = path.join(root, 'node_modules', '.bin');
  const file = platform === 'win32' ? `${name}.cmd` : name;
  return fs.list(bin).includes(file) ? path.join(bin, file) : null;
}

/** The command that lists a framework's tests without running them (jest has none). */
export function listCommand(framework: TestFramework, root: string, runner: string): TestCommand | null {
  switch (framework) {
    case 'vitest':
      return { command: runner, args: ['list', '--json'], cwd: root };
    case 'pytest':
      return { command: runner, args: ['-m', 'pytest', '--collect-only', '-q'], cwd: root };
    case 'go':
      return { command: runner, args: ['test', '-list', '.', './...'], cwd: root };
    default:
      return null;
  }
}

/**
 * The command that runs a framework's tests: all of them, or only `only`
 * (a file, or a file and one test's name).
 */
export function runCommand(
  framework: TestFramework,
  root: string,
  runner: string,
  reportFile: string,
  only?: { file: string; name?: string },
): TestCommand {
  const rel = only ? path.relative(root, only.file).replace(/\\/g, '/') : '';
  switch (framework) {
    case 'vitest':
      return {
        command: runner,
        // vitest matches -t against the full name joined with " > " (checked with vitest 5.1).
        args: ['run', '--reporter=json', `--outputFile=${reportFile}`, ...(only ? [rel] : []), ...(only?.name ? ['-t', `^${escapeRegex(only.name)}$`] : [])],
        cwd: root,
        reportFile,
      };
    case 'jest':
      return {
        command: runner,
        // jest matches -t against the describe and test names joined with spaces.
        args: ['--json', `--outputFile=${reportFile}`, '--testLocationInResults', ...(only ? [rel] : []), ...(only?.name ? ['-t', `^${escapeRegex(only.name.split(' > ').join(' '))}$`] : [])],
        cwd: root,
        reportFile,
      };
    case 'pytest':
      return {
        command: runner,
        args: ['-m', 'pytest', '-q', '-o', 'junit_family=xunit1', `--junitxml=${reportFile}`, ...(only ? [only.name ? `${rel}::${only.name}` : rel] : [])],
        cwd: root,
        reportFile,
      };
    case 'go':
      return { command: runner, args: ['test', '-json', ...(only?.name ? ['-run', `^${escapeRegex(only.name)}$`] : []), only ? `./${path.relative(root, only.file).replace(/\\/g, '/') || '.'}` : './...'], cwd: root };
  }
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Tests found by listing, updated with a run's results: a listed test keeps
 * its line and takes the run's status; a test only the run knows (vitest's
 * list leaves skipped tests out) is added.
 */
export function mergeResults(listed: TestCase[], results: TestCase[]): TestCase[] {
  const byKey = new Map(listed.map((t) => [testKey(t), { ...t }]));
  for (const r of results) {
    const k = testKey(r);
    const prev = byKey.get(k);
    byKey.set(k, prev ? { ...prev, ...r, line: r.line ?? prev.line } : r);
  }
  return [...byKey.values()];
}
