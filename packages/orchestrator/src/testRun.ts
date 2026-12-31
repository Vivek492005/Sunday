/**
 * The project's own tests, run by Sunday (not by a model) as evidence for
 * the Verification Agent.
 *
 * The verifier model keeps read-only tools. Instead, the orchestrator finds
 * the project's test command and asks the host to run it through the same
 * policy gate and sandbox as the agent's `run_terminal` (host.runCommand).
 * When the host can't run commands, or the policy has not approved
 * `run_terminal`, the tests are reported as NOT run: never as passing.
 *
 * Tests run twice per unit: once on the untouched worktree (the baseline,
 * before the Feature Agent starts) and again after each attempt. A change is
 * blamed for failing tests only when they passed before it; tests that
 * already failed (missing packages, older broken tests) go to the verifier as
 * context instead, so a Feature Agent never burns its retries on them.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OrchestratorHost } from './host.js';

/** One run of the project's tests can take up to run_terminal's own limit. */
export const TEST_RUN_TIMEOUT_MS = 300_000;
/** How much of the test output the verifier and the Feature Agent see. */
const OUTPUT_TAIL_LINES = 60;
const OUTPUT_TAIL_CHARS = 4_000;

export interface DetectedTestCommand {
  /** The shell command, run from the workspace root (e.g. `pnpm test`). */
  command: string;
  /** Which ecosystem it came from; decides the missing-packages check. */
  runner: 'node' | 'cargo' | 'go' | 'pytest' | 'maven' | 'gradle';
}

/** npm init's placeholder script: present, but it only fails. */
const NPM_PLACEHOLDER = /no test specified/i;

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function nodePackageManager(root: string, pkg: { packageManager?: unknown }): 'npm' | 'pnpm' | 'yarn' | 'bun' {
  const declared = typeof pkg.packageManager === 'string' ? pkg.packageManager.split('@')[0] : '';
  if (declared === 'pnpm' || declared === 'yarn' || declared === 'bun' || declared === 'npm') return declared;
  if (existsSync(join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(root, 'yarn.lock'))) return 'yarn';
  if (existsSync(join(root, 'bun.lock')) || existsSync(join(root, 'bun.lockb'))) return 'bun';
  return 'npm';
}

function hasPytestConfig(root: string): boolean {
  if (existsSync(join(root, 'pytest.ini')) || existsSync(join(root, 'conftest.py'))) return true;
  const sections: Array<[string, string]> = [
    ['pyproject.toml', '[tool.pytest'],
    ['setup.cfg', '[tool:pytest]'],
    ['tox.ini', '[pytest]'],
  ];
  return sections.some(([file, marker]) => readText(join(root, file))?.includes(marker) ?? false);
}

/**
 * Find the project's test command from its files (nothing is executed).
 * Order: a real `test` script in package.json (run with the package manager
 * the lockfile names), then Cargo, Go, pytest, Maven and Gradle. Null when
 * the project has none of these.
 */
export function detectTestCommand(root: string, platform: NodeJS.Platform = process.platform): DetectedTestCommand | null {
  const pkgText = readText(join(root, 'package.json'));
  if (pkgText !== null) {
    try {
      const pkg = JSON.parse(pkgText) as { scripts?: Record<string, unknown>; packageManager?: unknown };
      const test = pkg.scripts?.['test'];
      if (typeof test === 'string' && test.trim() && !NPM_PLACEHOLDER.test(test)) {
        const pm = nodePackageManager(root, pkg);
        return { command: pm === 'bun' ? 'bun run test' : `${pm} test`, runner: 'node' };
      }
    } catch {
      // A broken package.json is not a test command; try the other ecosystems.
    }
  }
  if (existsSync(join(root, 'Cargo.toml'))) return { command: 'cargo test', runner: 'cargo' };
  if (existsSync(join(root, 'go.mod'))) return { command: 'go test ./...', runner: 'go' };
  if (hasPytestConfig(root)) return { command: 'python -m pytest -q', runner: 'pytest' };
  if (existsSync(join(root, 'pom.xml'))) return { command: 'mvn -q test', runner: 'maven' };
  if (existsSync(join(root, platform === 'win32' ? 'gradlew.bat' : 'gradlew'))) {
    return { command: platform === 'win32' ? '.\\gradlew.bat test' : './gradlew test', runner: 'gradle' };
  }
  return null;
}

/**
 * Packages a test run needs but the folder doesn't have. A unit's worktree
 * is a fresh `git worktree add`, so a Node project there has no
 * node_modules until someone installs them, and Sunday never installs
 * packages on its own (that runs install scripts and downloads code).
 */
export function missingDependencies(root: string, detected: DetectedTestCommand): string | null {
  if (detected.runner !== 'node') return null;
  const pkgText = readText(join(root, 'package.json'));
  if (pkgText === null) return null;
  try {
    const pkg = JSON.parse(pkgText) as { dependencies?: object; devDependencies?: object };
    const declares = Object.keys(pkg.dependencies ?? {}).length + Object.keys(pkg.devDependencies ?? {}).length > 0;
    if (declares && !existsSync(join(root, 'node_modules'))) {
      return 'its packages are not installed in this folder (no node_modules), and Sunday does not install packages on its own';
    }
  } catch {
    return null;
  }
  return null;
}

export type TestRun =
  | { status: 'not-run'; reason: string; command?: string }
  | {
      status: 'passed' | 'failed';
      command: string;
      exitCode: number | null;
      timedOut: boolean;
      /** The last lines of the combined output. */
      outputTail: string;
    };

function tailOf(output: string): string {
  return output.split('\n').slice(-OUTPUT_TAIL_LINES).join('\n').slice(-OUTPUT_TAIL_CHARS);
}

/**
 * Run the project's tests in `cwd` through the host. Never throws: every
 * reason the tests could not run comes back as `not-run` with that reason.
 */
export async function runProjectTests(
  host: Pick<OrchestratorHost, 'runCommand'>,
  cwd: string,
  signal?: AbortSignal,
): Promise<TestRun> {
  if (!host.runCommand) return { status: 'not-run', reason: 'this host cannot run commands' };
  const detected = detectTestCommand(cwd);
  if (!detected) {
    return {
      status: 'not-run',
      reason: 'no test command found (package.json "test" script, Cargo.toml, go.mod, pytest config, pom.xml or gradlew)',
    };
  }
  const missing = missingDependencies(cwd, detected);
  if (missing) return { status: 'not-run', reason: missing, command: detected.command };
  try {
    const r = await host.runCommand({ cwd, command: detected.command, timeoutMs: TEST_RUN_TIMEOUT_MS, signal });
    if (!r.ran) return { status: 'not-run', reason: r.reason, command: detected.command };
    return {
      status: r.exitCode === 0 && !r.timedOut ? 'passed' : 'failed',
      command: detected.command,
      exitCode: r.exitCode,
      timedOut: r.timedOut,
      outputTail: tailOf(r.output),
    };
  } catch (e) {
    return { status: 'not-run', reason: `could not run it: ${(e as Error).message}`, command: detected.command };
  }
}

/**
 * What the test runs say about the change.
 * - `fail`: the tests passed before the change and fail after it. Decisive:
 *   the verdict is fail without asking the verifier model.
 * - `pass`: the tests pass after the change.
 * - `info`: they fail after the change but also failed (or couldn't run)
 *   before it, so they can't be pinned on this change; the verifier weighs it.
 * - `none`: the tests did not run after the change.
 */
export type TestGate = 'fail' | 'pass' | 'info' | 'none';

export interface TestJudgement {
  gate: TestGate;
  /** One line for progress events. */
  summary: string;
  /** Several lines for the verifier prompt and the Feature Agent's fix prompt. */
  evidence: string;
}

function outcome(run: TestRun): string {
  if (run.status === 'not-run') return `not run (${run.reason})`;
  if (run.timedOut) return `${run.status}: stopped after ${TEST_RUN_TIMEOUT_MS / 1000} s`;
  return `${run.status} (exit code ${run.exitCode ?? 'none'})`;
}

export function judgeTests(before: TestRun | undefined, after: TestRun): TestJudgement {
  if (after.status === 'not-run') {
    const what = after.command ? `\`${after.command}\` was` : 'the project tests were';
    return {
      gate: 'none',
      summary: `tests not run: ${after.reason}`,
      evidence: `Project tests: NOT RUN. ${what} not run: ${after.reason}. Nothing about this change has been checked by tests.`,
    };
  }
  const lines = [
    `Project tests, run by Sunday with \`${after.command}\`:`,
    `- before the change: ${before ? outcome(before) : 'no baseline run'}`,
    `- after the change: ${outcome(after)}`,
  ];
  if (after.outputTail) lines.push('', 'Last lines of the output after the change:', after.outputTail);
  const evidence = lines.join('\n');
  if (after.status === 'passed') {
    return { gate: 'pass', summary: `tests: \`${after.command}\` passed`, evidence };
  }
  if (before?.status === 'passed') {
    return {
      gate: 'fail',
      summary: `tests: \`${after.command}\` failed after this change (they passed before it)`,
      evidence,
    };
  }
  return {
    gate: 'info',
    summary: `tests: \`${after.command}\` failed, but they also ${before?.status === 'failed' ? 'failed' : 'could not run'} before this change`,
    evidence,
  };
}
