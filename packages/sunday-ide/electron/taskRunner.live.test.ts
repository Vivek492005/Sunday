/**
 * Runs real processes: tsc (from this package's TypeScript) through the
 * shell, and a task with a child process that Stop must end.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { launchTask, TaskRun, type TaskDefinition, type TaskEvent } from './taskRunner.js';

const tmp = mkdtempSync(path.join(tmpdir(), 'sunday-taskrun-'));
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 500));
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

const q = (p: string): string => `"${p}"`;
const tscBin = createRequire(import.meta.url).resolve('typescript/bin/tsc');

function task(command: string, cwd: string, problemMatcher: unknown = []): TaskDefinition {
  return { id: 't', label: 't', source: 'tasks.json', command, cwd, problemMatcher, isDefaultBuild: false, isBackground: false, dependsOn: [], dependsOrder: 'parallel' };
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

// ---------------------------------------------------------------- dependsOn and watchers

const deps = path.join(tmp, 'deps');
mkdirSync(deps, { recursive: true });
const steps = path.join(deps, 'steps.js');
writeFileSync(
  steps,
  `const fs = require('fs'); const [mode, a, b, c, d] = process.argv.slice(2);
if (mode === 'mark') {
  // mark <file> <name> <ms> [exit]: logs start and end, so tests can see the order.
  fs.appendFileSync(a, 'start:' + b + '\\n');
  setTimeout(() => { fs.appendFileSync(a, 'end:' + b + '\\n'); process.exit(Number(d || 0)); }, Number(c));
} else if (mode === 'watch') {
  // A watcher: one round with an error, then a clean round once <dir>/go.txt exists.
  console.log('BEGIN'); setTimeout(() => { console.log('w.ts:1 broken'); console.log('END'); }, 200);
  const t = setInterval(() => { if (fs.existsSync(a + '/go.txt')) { clearInterval(t); console.log('BEGIN'); console.log('END'); } }, 100);
  setInterval(() => {}, 1000);
}
`,
);
const node = (...args: string[]): string => [q(process.execPath), q(steps), ...args.map(q)].join(' ');
const WATCH_MATCHER = {
  owner: 'w',
  pattern: { regexp: '^(\\S+):(\\d+) (.*)$', file: 1, line: 2, message: 3 },
  background: { activeBegins: true, beginsPattern: '^BEGIN', endsPattern: '^END' },
};

function def(label: string, command: string, extra: Partial<TaskDefinition> = {}): TaskDefinition {
  return { ...task(command, deps), id: `tasks.json:${label}`, label, ...extra };
}

/** Launches like the main process does and records every run and event. */
function launch(top: TaskDefinition, all: TaskDefinition[], active: TaskRun[] = []) {
  const runs: TaskRun[] = [];
  const events = new Map<number, TaskEvent[]>();
  const run = launchTask(top, all, {
    onRun: (r) => {
      runs.push(r);
      events.set(r.runId, []);
      r.on('event', (e: TaskEvent) => events.get(r.runId)!.push(e));
    },
    active: (id) => [...active, ...runs].find((r) => r.task.id === id && !r.isEnded),
  });
  const exit = runToExit(run, 60_000);
  return { run, runs, events, exit };
}

const lines = (file: string): string[] => (existsSync(file) ? readFileSync(file, 'utf8').trim().split(/\r?\n/) : []);

function waitForEvent(run: TaskRun, pred: (e: TaskEvent) => boolean, ms = 30_000): Promise<TaskEvent> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('event did not come')), ms);
    run.on('event', (e: TaskEvent) => {
      if (pred(e)) {
        clearTimeout(t);
        resolve(e);
      }
    });
  });
}

describe('launchTask (live)', () => {
  it('runs dependsOn one after another in sequence, and together in parallel', async () => {
    const seqFile = path.join(deps, 'seq.txt');
    const a = def('a', node('mark', seqFile, 'a', '400'));
    const b = def('b', node('mark', seqFile, 'b', '50'));
    const top = def('top', node('mark', seqFile, 'top', '0'), { dependsOn: ['a', 'b'], dependsOrder: 'sequence' });
    const seq = launch(top, [a, b, top]);
    expect((await seq.exit).exit.exitCode).toBe(0);
    expect(lines(seqFile)).toEqual(['start:a', 'end:a', 'start:b', 'end:b', 'start:top', 'end:top']);
    // Each dependency is a run of its own, announced with its parent.
    const started = [...seq.events.values()].flat().filter((e) => e.type === 'started');
    expect(started.map((e) => (e as { label: string }).label)).toEqual(['top', 'a', 'b']);
    expect(started.slice(1).every((e) => (e as { parentRunId?: number }).parentRunId === seq.run.runId)).toBe(true);

    const parFile = path.join(deps, 'par.txt');
    const a2 = def('a', node('mark', parFile, 'a', '600'));
    const b2 = def('b', node('mark', parFile, 'b', '50'));
    const all = def('all', node('mark', parFile, 'all', '0'), { dependsOn: ['a', 'b'] });
    const par = launch(all, [a2, b2, all]);
    expect((await par.exit).exit.exitCode).toBe(0);
    const order = lines(parFile);
    expect(order.indexOf('start:b')).toBeLessThan(order.indexOf('end:a')); // both ran at once
    expect(order.indexOf('start:all')).toBeGreaterThan(order.indexOf('end:a')); // after both
  }, 60_000);

  it('a failing dependency stops the task that needs it', async () => {
    const file = path.join(deps, 'fail.txt');
    const bad = def('bad', node('mark', file, 'bad', '0', '2'));
    const top = def('ship', node('mark', file, 'ship', '0'), { dependsOn: ['bad'] });
    const l = launch(top, [bad, top]);
    const { exit, output } = await l.exit;
    expect(exit.exitCode).toBeNull();
    expect(exit.error).toBe('"bad" failed (exit 2)');
    expect(output).toContain('so this task did not run');
    expect(lines(file)).toEqual(['start:bad', 'end:bad']);
  }, 30_000);

  it('waits for a watcher\'s first round, leaves it running, and reuses it next time', async () => {
    const dir = path.join(deps, 'w');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'serve.txt');
    const watch = def('watch', node('watch', dir), { isBackground: true, problemMatcher: WATCH_MATCHER });
    const serve = def('serve', node('mark', file, 'serve', '0'), { dependsOn: ['watch'] });
    const first = launch(serve, [watch, serve]);
    expect((await first.exit).exit.exitCode).toBe(0);
    const watcher = first.runs.find((r) => r.task.label === 'watch')!;
    expect(watcher.isEnded).toBe(false);
    const round1 = first.events.get(watcher.runId)!.find((e) => e.type === 'background' && e.state === 'idle');
    expect(round1 && round1.type === 'background' ? round1.problems.map((p) => p.message) : null).toEqual(['broken']);

    // Again: the running watcher is reused, so only the new top run starts.
    const second = launch(serve, [watch, serve], [watcher]);
    expect((await second.exit).exit.exitCode).toBe(0);
    expect(second.runs.map((r) => r.task.label)).toEqual(['serve']);
    expect(lines(file)).toEqual(['start:serve', 'end:serve', 'start:serve', 'end:serve']);

    // A clean round clears the problem.
    const clean = waitForEvent(watcher, (e) => e.type === 'background' && e.state === 'idle');
    writeFileSync(path.join(dir, 'go.txt'), '');
    const round2 = await clean;
    expect(round2.type === 'background' && round2.problems).toEqual([]);
    const ended = runToExit(watcher, 20_000);
    watcher.stop();
    await ended;
  }, 60_000);

  it('stopping a task that waits also stops the dependency it started', async () => {
    const slow = def('slow', `${q(process.execPath)} -e "setInterval(() => {}, 1000)"`);
    const top = def('after', node('mark', path.join(deps, 'never.txt'), 'after', '0'), { dependsOn: ['slow'] });
    const l = launch(top, [slow, top]);
    await new Promise((r) => setTimeout(r, 800));
    const slowRun = l.runs.find((r) => r.task.label === 'slow')!;
    const slowExit = runToExit(slowRun, 20_000);
    l.run.stop();
    expect((await l.exit).exit.exitCode).toBeNull();
    await slowExit;
    expect(slowRun.isEnded).toBe(true);
    expect(existsSync(path.join(deps, 'never.txt'))).toBe(false);
  }, 30_000);

  it('a loop in dependsOn ends the run with the reason and runs nothing', async () => {
    const x = def('x', node('mark', path.join(deps, 'loop.txt'), 'x', '0'), { dependsOn: ['y'] });
    const y = def('y', node('mark', path.join(deps, 'loop.txt'), 'y', '0'), { dependsOn: ['x'] });
    const l = launch(x, [x, y]);
    expect((await l.exit).exit.error).toBe('These tasks depend on each other in a loop: x → y → x');
    expect(l.runs).toHaveLength(1);
    expect(existsSync(path.join(deps, 'loop.txt'))).toBe(false);
  }, 30_000);

  it('real tsc --watch: ready after its first round; fixing the file clears the error', async () => {
    const dir = path.join(deps, 'tscw');
    mkdirSync(path.join(dir, 'src'), { recursive: true });
    writeFileSync(path.join(dir, 'tsconfig.json'), '{"compilerOptions":{"strict":true,"noEmit":true},"include":["src"]}');
    writeFileSync(path.join(dir, 'src', 'a.ts'), 'const n: number = "x";\n');
    const run = new TaskRun({
      ...task(`${q(process.execPath)} ${q(tscBin)} --watch -p . --pretty false`, dir, '$tsc-watch'),
      isBackground: true,
    });
    const firstRound = waitForEvent(run, (e) => e.type === 'background' && e.state === 'idle', 60_000);
    run.start();
    expect(await run.whenReady()).toBeNull();
    const r1 = await firstRound;
    expect(r1.type === 'background' && r1.problems.map((p) => p.code)).toEqual(['2322']);
    const cleared = waitForEvent(run, (e) => e.type === 'background' && e.state === 'idle', 60_000);
    // macOS's file events can miss a change made right after tsc starts
    // watching (CI saw no second round in 60 s), while a person's edit comes
    // later: wait a moment, and write the fix again if tsc has not reacted.
    await new Promise((r) => setTimeout(r, 1000));
    let tries = 0;
    const writeFix = () => writeFileSync(path.join(dir, 'src', 'a.ts'), `const n: number = 1;${' '.repeat(tries++)}\n`);
    writeFix();
    const again = setInterval(() => {
      if (tries < 4) writeFix();
    }, 12_000);
    const r2 = await cleared.finally(() => clearInterval(again));
    expect(r2.type === 'background' && r2.problems).toEqual([]);
    const ended = runToExit(run, 20_000);
    run.stop();
    await ended;
  }, 120_000);
});
