/**
 * Runs real processes: tsc (from this package's TypeScript) through the
 * shell, and a task with a child process that Stop must end.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { TaskRun, type TaskDefinition, type TaskEvent } from './taskRunner.js';

const tmp = mkdtempSync(path.join(tmpdir(), 'sunday-taskrun-'));
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 500));
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

const q = (p: string): string => `"${p}"`;
const tscBin = createRequire(import.meta.url).resolve('typescript/bin/tsc');

function task(command: string, cwd: string, problemMatcher: unknown = []): TaskDefinition {
  return { id: 't', label: 't', source: 'tasks.json', command, cwd, problemMatcher, isDefaultBuild: false };
}

function runToExit(run: TaskRun, ms = 60_000): Promise<{ exit: Extract<TaskEvent, { type: 'exit' }>; output: string; live: number }> {
  return new Promise((resolve, reject) => {
    let output = '';
    let live = 0;
    const t = setTimeout(() => reject(new Error(`no exit in ${ms} ms; output: ${output.slice(-300)}`)), ms);
    run.on('event', (e: TaskEvent) => {
      if (e.type === 'output') output += e.text;
      if (e.type === 'problems') live += e.problems.length;
      if (e.type === 'exit') {
        clearTimeout(t);
        resolve({ exit: e, output, live });
      }
    });
  });
}

describe('TaskRun (live)', () => {
  it('runs tsc through the shell and turns its errors into problems', async () => {
    const dir = path.join(tmp, 'ts');
    mkdirSync(path.join(dir, 'src'), { recursive: true });
    writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ['src'] }));
    writeFileSync(path.join(dir, 'src', 'a.ts'), 'const n: number = "x";\nexport function f(a) { return a; }\n');
    const run = new TaskRun(task(`${q(process.execPath)} ${q(tscBin)} -p .`, dir, '$tsc'));
    const done = runToExit(run);
    run.start();
    const { exit, output, live } = await done;
    expect(output).toContain('TS2322');
    expect(exit.exitCode).not.toBe(0);
    expect(live).toBe(2);
    expect(exit.problems.map((p) => [path.normalize(p.file), p.line, p.column, p.code])).toEqual([
      [path.join(dir, 'src', 'a.ts'), 1, 7, '2322'],
      [path.join(dir, 'src', 'a.ts'), 2, 19, '7006'],
    ]);
  }, 90_000);

  it('a clean build exits 0 with no problems', async () => {
    const dir = path.join(tmp, 'ok');
    mkdirSync(path.join(dir, 'src'), { recursive: true });
    writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { noEmit: true }, include: ['src'] }));
    writeFileSync(path.join(dir, 'src', 'a.ts'), 'export const n: number = 1;\n');
    const run = new TaskRun(task(`${q(process.execPath)} ${q(tscBin)} -p .`, dir, '$tsc'));
    const done = runToExit(run);
    run.start();
    const { exit } = await done;
    expect(exit).toMatchObject({ exitCode: 0, problems: [] });
  }, 90_000);

  it('stop() ends the task and the process it started', async () => {
    const dir = path.join(tmp, 'stop');
    mkdirSync(dir, { recursive: true });
    const script = path.join(dir, 'long.js');
    writeFileSync(
      script,
      "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });\n" +
        "console.log('CHILD ' + c.pid);\nsetInterval(() => {}, 1000);\n",
    );
    const run = new TaskRun(task(`${q(process.execPath)} ${q(script)}`, dir));
    let childPid = 0;
    const started = new Promise<void>((resolve) =>
      run.on('event', (e: TaskEvent) => {
        const m = e.type === 'output' ? /CHILD (\d+)/.exec(e.text) : null;
        if (m) {
          childPid = Number(m[1]);
          resolve();
        }
      }),
    );
    const done = runToExit(run, 20_000);
    run.start();
    await started;
    run.stop();
    await done;
    // Give the OS a moment to reap the child.
    const alive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 20 && alive(childPid); i++) await new Promise((r) => setTimeout(r, 150));
    expect(alive(childPid)).toBe(false);
  }, 30_000);

  it('a command that does not exist ends with a non-zero exit', async () => {
    const run = new TaskRun(task('sunday-no-such-command-xyz', tmp));
    const done = runToExit(run);
    run.start();
    const { exit } = await done;
    expect(exit.exitCode).not.toBe(0);
  }, 30_000);
});
