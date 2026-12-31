/**
 * The project's own tests as verifier evidence: finding the command,
 * refusing to run without installed packages, running through the host,
 * and judging before/after results.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HostCommandRequest, HostCommandResult } from './host.js';
import {
  TEST_RUN_TIMEOUT_MS,
  detectTestCommand,
  judgeTests,
  missingDependencies,
  runProjectTests,
  type TestRun,
} from './testRun.js';

function project(files: Record<string, string>, dirs: string[] = []): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sun-tests-'));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  for (const d of dirs) fs.mkdirSync(path.join(root, d), { recursive: true });
  return root;
}

const pkg = (extra: object = {}): string =>
  JSON.stringify({ name: 'p', scripts: { test: 'vitest run' }, devDependencies: { vitest: '^3' }, ...extra });

describe('detectTestCommand', () => {
  it('runs a real test script with the package manager the lockfile names', () => {
    expect(detectTestCommand(project({ 'package.json': pkg(), 'pnpm-lock.yaml': '' }))).toEqual({ command: 'pnpm test', runner: 'node' });
    expect(detectTestCommand(project({ 'package.json': pkg(), 'yarn.lock': '' }))?.command).toBe('yarn test');
    expect(detectTestCommand(project({ 'package.json': pkg(), 'bun.lock': '' }))?.command).toBe('bun run test');
    expect(detectTestCommand(project({ 'package.json': pkg() }))?.command).toBe('npm test');
  });

  it('prefers the packageManager field over lockfiles', () => {
    const root = project({ 'package.json': pkg({ packageManager: 'pnpm@9.15.0' }), 'yarn.lock': '' });
    expect(detectTestCommand(root)?.command).toBe('pnpm test');
  });

  it("ignores npm init's placeholder test script and a broken package.json", () => {
    const placeholder = JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } });
    expect(detectTestCommand(project({ 'package.json': placeholder }))).toBeNull();
    expect(detectTestCommand(project({ 'package.json': '{ not json', 'go.mod': 'module x' }))?.command).toBe('go test ./...');
  });

  it('finds Cargo, Go, pytest, Maven and Gradle projects', () => {
    expect(detectTestCommand(project({ 'Cargo.toml': '[package]' }))).toEqual({ command: 'cargo test', runner: 'cargo' });
    expect(detectTestCommand(project({ 'go.mod': 'module x' }))?.command).toBe('go test ./...');
    expect(detectTestCommand(project({ 'pyproject.toml': '[tool.pytest.ini_options]\naddopts = "-q"' }))?.command).toBe('python -m pytest -q');
    expect(detectTestCommand(project({ 'setup.cfg': '[tool:pytest]\n' }))?.runner).toBe('pytest');
    expect(detectTestCommand(project({ 'conftest.py': '' }))?.runner).toBe('pytest');
    expect(detectTestCommand(project({ 'pom.xml': '<project/>' }))?.command).toBe('mvn -q test');
    expect(detectTestCommand(project({ gradlew: '' }), 'linux')?.command).toBe('./gradlew test');
    expect(detectTestCommand(project({ 'gradlew.bat': '' }), 'win32')?.command).toBe('.\\gradlew.bat test');
  });

  it('finds nothing for a project without tests', () => {
    expect(detectTestCommand(project({ 'pyproject.toml': '[project]\nname = "x"', 'README.md': '' }))).toBeNull();
  });
});

describe('missingDependencies', () => {
  it('refuses a Node project whose packages are not installed', () => {
    const root = project({ 'package.json': pkg() });
    expect(missingDependencies(root, { command: 'npm test', runner: 'node' })).toMatch(/no node_modules/);
    expect(missingDependencies(project({ 'package.json': pkg() }, ['node_modules']), { command: 'npm test', runner: 'node' })).toBeNull();
  });

  it('needs nothing installed when nothing is declared, or for other ecosystems', () => {
    const bare = project({ 'package.json': JSON.stringify({ scripts: { test: 'node t.js' } }) });
    expect(missingDependencies(bare, { command: 'npm test', runner: 'node' })).toBeNull();
    expect(missingDependencies(project({ 'go.mod': '' }), { command: 'go test ./...', runner: 'go' })).toBeNull();
  });
});

function fakeHost(answer: HostCommandResult | Error) {
  const calls: HostCommandRequest[] = [];
  return {
    calls,
    host: {
      runCommand: async (req: HostCommandRequest): Promise<HostCommandResult> => {
        calls.push(req);
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
  };
}

describe('runProjectTests', () => {
  const ready = (): string => project({ 'package.json': pkg(), 'pnpm-lock.yaml': '' }, ['node_modules']);

  it('reports not run when the host cannot run commands', async () => {
    expect(await runProjectTests({}, ready())).toEqual({ status: 'not-run', reason: 'this host cannot run commands' });
  });

  it('runs nothing without a test command or without installed packages', async () => {
    const f = fakeHost({ ran: true, exitCode: 0, timedOut: false, output: '' });
    expect((await runProjectTests(f.host, project({ 'README.md': '' }))).status).toBe('not-run');
    const noModules = await runProjectTests(f.host, project({ 'package.json': pkg() }));
    expect(noModules).toMatchObject({ status: 'not-run', command: 'npm test' });
    expect(f.calls).toHaveLength(0);
  });

  it('asks the host to run the command in the folder, with the time limit and the signal', async () => {
    const f = fakeHost({ ran: true, exitCode: 0, timedOut: false, output: 'Tests 3 passed' });
    const root = ready();
    const signal = new AbortController().signal;
    expect(await runProjectTests(f.host, root, signal)).toEqual({
      status: 'passed',
      command: 'pnpm test',
      exitCode: 0,
      timedOut: false,
      outputTail: 'Tests 3 passed',
    });
    expect(f.calls).toEqual([{ cwd: root, command: 'pnpm test', timeoutMs: TEST_RUN_TIMEOUT_MS, signal }]);
  });

  it('a non-zero exit or a timeout is a failure, with only the end of the output kept', async () => {
    const long = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n');
    const failed = await runProjectTests(fakeHost({ ran: true, exitCode: 1, timedOut: false, output: long }).host, ready());
    expect(failed.status).toBe('failed');
    const tail = failed.status === 'failed' ? failed.outputTail : '';
    expect(tail.endsWith('line 499')).toBe(true);
    expect(tail).not.toContain('line 0\n');
    expect(tail.split('\n').length).toBeLessThanOrEqual(60);
    const timedOut = await runProjectTests(fakeHost({ ran: true, exitCode: 0, timedOut: true, output: '' }).host, ready());
    expect(timedOut).toMatchObject({ status: 'failed', timedOut: true });
  });

  it('passes on the policy reason when the host refused, and never throws', async () => {
    const denied = await runProjectTests(fakeHost({ ran: false, reason: "tool 'run_terminal' requires explicit user approval" }).host, ready());
    expect(denied).toEqual({ status: 'not-run', reason: "tool 'run_terminal' requires explicit user approval", command: 'pnpm test' });
    const broken = await runProjectTests(fakeHost(new Error('pipe closed')).host, ready());
    expect(broken).toMatchObject({ status: 'not-run', reason: 'could not run it: pipe closed' });
  });
});

describe('judgeTests', () => {
  const passed: TestRun = { status: 'passed', command: 'npm test', exitCode: 0, timedOut: false, outputTail: 'ok' };
  const failed: TestRun = { status: 'failed', command: 'npm test', exitCode: 1, timedOut: false, outputTail: 'FAIL cart.test.ts' };
  const notRun: TestRun = { status: 'not-run', reason: 'no node_modules', command: 'npm test' };

  it('blames the change only when the tests passed before it', () => {
    const j = judgeTests(passed, failed);
    expect(j.gate).toBe('fail');
    expect(j.summary).toContain('they passed before it');
    expect(j.evidence).toContain('- before the change: passed (exit code 0)');
    expect(j.evidence).toContain('- after the change: failed (exit code 1)');
    expect(j.evidence).toContain('FAIL cart.test.ts');
  });

  it('tests that already failed, or had no baseline, are context, not a verdict', () => {
    expect(judgeTests(failed, failed).gate).toBe('info');
    expect(judgeTests(failed, failed).summary).toContain('also failed before');
    expect(judgeTests(notRun, failed).summary).toContain('could not run before');
    expect(judgeTests(undefined, failed).gate).toBe('info');
    expect(judgeTests(undefined, failed).evidence).toContain('no baseline run');
  });

  it('passing tests pass whatever the baseline was', () => {
    expect(judgeTests(failed, passed).gate).toBe('pass');
    expect(judgeTests(undefined, passed).summary).toBe('tests: `npm test` passed');
  });

  it('tests that did not run are reported as not run, never as passing', () => {
    const j = judgeTests(passed, notRun);
    expect(j.gate).toBe('none');
    expect(j.summary).toBe('tests not run: no node_modules');
    expect(j.evidence).toMatch(/^Project tests: NOT RUN\./);
    const timedOut = judgeTests(passed, { ...failed, exitCode: null, timedOut: true });
    expect(timedOut.gate).toBe('fail');
    expect(timedOut.evidence).toContain('stopped after 300 s');
  });
});
