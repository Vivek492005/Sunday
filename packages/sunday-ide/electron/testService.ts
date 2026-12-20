/**
 * Test Explorer: list and run a folder's tests with its own runners
 * (electron/testRunners.ts reads what they write). Nothing is downloaded:
 *
 *  - vitest / jest: the package's bin script in node_modules, started with
 *    the Node.js on PATH, else Sunday's own runtime (no .cmd shim, so no
 *    shell and no quoting trouble on Windows);
 *  - pytest: `python -m pytest` with the Python on PATH;
 *  - go: `go test` with the go on PATH.
 *
 * Spawning is passed in, so the flow is tested without real runners too.
 */
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  type FolderView,
  type TestCase,
  type TestCommand,
  type TestFramework,
} from './testRunners.js';

export interface TestServiceDeps {
  fs: FolderView & { isFile(p: string): boolean };
  /** Finds a program on PATH (Windows PATHEXT applied), or null. */
  which(name: string): string | null;
  /** How to run a .js/.mjs script: the Node.js on PATH, or Sunday's runtime with ELECTRON_RUN_AS_NODE. */
  node: { command: string; env: Record<string, string | null> };
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  spawn?: (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; windowsHide: boolean }) => ChildProcess;
  timeoutMs?: number;
}

export interface RunOutcome {
  code: number | null;
  stdout: string;
  stderr: string;
}

function withEnv(env: NodeJS.ProcessEnv, changes: Record<string, string | null>): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const [k, v] of Object.entries(changes)) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}

function run(cmd: TestCommand, deps: TestServiceDeps, extraEnv: Record<string, string | null> = {}): Promise<RunOutcome> {
  const spawn = deps.spawn ?? ((c, a, o) => nodeSpawn(c, a, o));
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      // No colour codes in reports: NO_COLOR for vitest, jest and go, PY_COLORS for pytest. FORCE_COLOR is removed,
      // because pytest turns colour on when it is set at all, even to 0.
      child = spawn(cmd.command, cmd.args, { cwd: cmd.cwd, env: withEnv(deps.env, { ELECTRON_RUN_AS_NODE: null, FORCE_COLOR: null, NO_COLOR: '1', PY_COLORS: '0', ...extraEnv }), windowsHide: true });
    } catch (err) {
      resolve({ code: null, stdout: '', stderr: String((err as Error)?.message ?? err) });
      return;
    }
    const out: Buffer[] = [];
    const errOut: Buffer[] = [];
    let settled = false;
    const finish = (code: number | null, extra = ''): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(errOut).toString('utf8') + extra });
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(null, '\nThe test run took too long and was stopped.');
    }, deps.timeoutMs ?? 10 * 60_000);
    child.stdout?.on('data', (d: Buffer) => out.push(d));
    child.stderr?.on('data', (d: Buffer) => errOut.push(d));
    child.on('error', (e) => finish(null, e.message));
    child.on('close', (code) => finish(code));
  });
}

/** The bin script a package declares (package.json "bin"), or null when not installed. */
export function packageBin(root: string, pkg: string, fs: FolderView): string | null {
  const dir = path.join(root, 'node_modules', pkg);
  const text = fs.read(path.join(dir, 'package.json'));
  if (!text) return null;
  try {
    const bin = (JSON.parse(text) as { bin?: string | Record<string, string> }).bin;
    const rel = typeof bin === 'string' ? bin : bin?.[pkg] ?? (bin ? Object.values(bin)[0] : undefined);
    return rel ? path.join(dir, rel) : null;
  } catch {
    return null;
  }
}

interface Runner {
  command: string;
  /** Arguments that come before the framework's own (the script for node). */
  prefix: string[];
  env: Record<string, string | null>;
}

export type RunnerResult = { ok: true; runner: Runner } | { ok: false; error: string };

/** How to start a framework's runner in this folder. */
export function findRunner(framework: TestFramework, root: string, deps: TestServiceDeps): RunnerResult {
  if (framework === 'vitest' || framework === 'jest') {
    const script = packageBin(root, framework, deps.fs);
    if (!script) return { ok: false, error: `${framework} is in package.json but not installed: run your package manager's install (npm install) first.` };
    return { ok: true, runner: { command: deps.node.command, prefix: [script], env: deps.node.env } };
  }
  if (framework === 'pytest') {
    const python = deps.platform === 'win32' ? deps.which('python') ?? deps.which('py') : deps.which('python3') ?? deps.which('python');
    if (!python) return { ok: false, error: 'Running Python tests needs Python on PATH, with pytest (python -m pip install pytest).' };
    return { ok: true, runner: { command: python, prefix: [], env: {} } };
  }
  const go = deps.which('go');
  if (!go) return { ok: false, error: 'Running Go tests needs Go on PATH (https://go.dev/dl).' };
  return { ok: true, runner: { command: go, prefix: [], env: {} } };
}

/** pytest is not installed for that Python: say how to get it. */
function pytestMissing(out: RunOutcome): string | null {
  return /No module named pytest/.test(out.stderr + out.stdout) ? 'pytest is not installed for the Python on PATH: python -m pip install pytest' : null;
}

export interface Discovered {
  frameworks: TestFramework[];
  tests: TestCase[];
  /** One message per framework that could not list its tests. */
  problems: Array<{ framework: TestFramework; message: string }>;
}

/** Go packages a folder has, with the files of each (for test lines). */
function goFiles(dir: string, deps: TestServiceDeps): Array<{ file: string; text: string }> {
  return deps.fs
    .list(dir)
    .filter((n) => n.endsWith('_test.go'))
    .map((n) => ({ file: path.join(dir, n), text: deps.fs.read(path.join(dir, n)) ?? '' }));
}

function placeGoTest(t: TestCase, deps: TestServiceDeps): TestCase {
  const at = goTestLocation(t.name, goFiles(t.file, deps));
  return at ? { ...t, file: at.file, line: at.line } : t;
}

/** Lists the tests of every framework the folder uses (jest's tests appear after a run). */
export async function discoverTests(root: string, deps: TestServiceDeps): Promise<Discovered> {
  const frameworks = detectFrameworks(root, deps.fs);
  const tests: TestCase[] = [];
  const problems: Discovered['problems'] = [];
  for (const fw of frameworks) {
    const r = findRunner(fw, root, deps);
    if (!r.ok) {
      problems.push({ framework: fw, message: r.error });
      continue;
    }
    const cmd = listCommand(fw, root, r.runner.command);
    if (!cmd) continue;
    const out = await run({ ...cmd, args: [...r.runner.prefix, ...cmd.args] }, deps, r.runner.env);
    if (fw === 'vitest') tests.push(...parseVitestList(out.stdout));
    else if (fw === 'pytest') {
      const missing = pytestMissing(out);
      if (missing) problems.push({ framework: fw, message: missing });
      else tests.push(...parsePytestCollect(out.stdout, root));
    } else if (fw === 'go') {
      tests.push(...parseGoList(out.stdout, (pkg) => goPackageDir(root, pkg, deps)).map((t) => placeGoTest(t, deps)));
    }
    if (out.code !== 0 && !tests.some((t) => t.framework === fw) && !problems.some((p) => p.framework === fw)) {
      problems.push({ framework: fw, message: (out.stderr || out.stdout).trim().split('\n').slice(-3).join('\n') || `${fw} could not list the tests` });
    }
  }
  return { frameworks, tests, problems };
}

export interface RunResult {
  tests: TestCase[];
  /** The runner's own output, for the Test Results view. */
  output: string;
  exitCode: number | null;
  error?: string;
}

/** Runs one framework's tests: all, one file, or one test. */
export async function runTests(
  root: string,
  framework: TestFramework,
  deps: TestServiceDeps,
  only?: { file: string; name?: string },
): Promise<RunResult> {
  const r = findRunner(framework, root, deps);
  if (!r.ok) return { tests: [], output: '', exitCode: null, error: r.error };
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sunday-tests-'));
  try {
    const report = path.join(dir, framework === 'pytest' ? 'report.xml' : 'report.json');
    const cmd = runCommand(framework, root, r.runner.command, report, only);
    const out = await run({ ...cmd, args: [...r.runner.prefix, ...cmd.args] }, deps, r.runner.env);
    const output = (out.stdout + (out.stderr ? `\n${out.stderr}` : '')).trim();
    if (framework === 'pytest' && pytestMissing(out)) return { tests: [], output, exitCode: out.code, error: pytestMissing(out)! };
    let tests: TestCase[] = [];
    if (framework === 'go') {
      tests = parseGoTestJson(out.stdout, (pkg) => goPackageDir(root, pkg, deps)).map((t) => placeGoTest(t, deps));
    } else {
      const text = deps.fs.read(report);
      if (text) tests = framework === 'pytest' ? parseJUnitXml(text, root) : parseJestJson(text, framework);
    }
    return { tests, output, exitCode: out.code, ...(tests.length || out.code === 0 ? {} : { error: output.split('\n').slice(-4).join('\n') || `${framework} did not run` }) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A Go package's folder: its import path after the module path in go.mod. */
export function goPackageDir(root: string, pkg: string, deps: Pick<TestServiceDeps, 'fs'>): string {
  const mod = /^module\s+(\S+)/m.exec(deps.fs.read(path.join(root, 'go.mod')) ?? '')?.[1];
  if (mod && (pkg === mod || pkg.startsWith(mod + '/'))) return path.join(root, pkg.slice(mod.length + 1));
  return root;
}

export { mergeResults };
