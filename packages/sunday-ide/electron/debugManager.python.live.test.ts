/**
 * Drives the real debugpy adapter (the user's own `pip install debugpy`; Sunday
 * does not ship it) through a whole Python session: breakpoint, Locals,
 * step over/into/out, conditional breakpoint, logpoint, watch, Debug Console,
 * continue, output and the end.
 *
 * Skipped, with the reason printed, when no Python on PATH can import debugpy.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DebugSession, findOnPath, normalizeDebugPath, type DebugEvent } from './debugManager.js';
import { removeTempDir } from './tempDirCleanup.js';

function pythonWithDebugpy(): string | null {
  for (const name of process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python']) {
    const exe = findOnPath(name);
    if (!exe) continue;
    const r = spawnSync(exe, ['-c', 'import debugpy'], { windowsHide: true, timeout: 15_000 });
    if (r.status === 0) return exe;
  }
  return null;
}

const python = pythonWithDebugpy();
if (!python) console.log('debugpy live test skipped: no Python on PATH can import debugpy');

const dir = mkdtempSync(path.join(tmpdir(), 'sunday-py-dap-'));
const program = path.join(dir, 'calc.py');
writeFileSync(
  program,
  [
    'def add(a, b):', // 1
    '    total = a + b', // 2
    '    return total', // 3
    '', // 4
    'for i in range(5):', // 5
    '    x = add(40, i)', // 6
    'print("answer", x)', // 7
    'print("done")', // 8
    '',
  ].join('\n'),
);

// The debuggee and the adapter can take seconds to let go of the folder on Windows.
afterAll(() => removeTempDir(dir), 30_000);

function recorder(session: DebugSession) {
  const seen: DebugEvent[] = [];
  const waiters: Array<{ type: DebugEvent['type']; resolve: (e: DebugEvent) => void }> = [];
  session.on('event', (e: DebugEvent) => {
    seen.push(e);
    for (const w of [...waiters]) {
      if (w.type === e.type) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(e);
      }
    }
  });
  return {
    next<T extends DebugEvent['type']>(type: T, ms = 30_000): Promise<Extract<DebugEvent, { type: T }>> {
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`no ${type} event in ${ms} ms; saw ${seen.map((s) => s.type).join(',')}`)), ms);
        waiters.push({ type, resolve: (e) => (clearTimeout(t), resolve(e as Extract<DebugEvent, { type: T }>)) });
      });
    },
    output: () => seen.filter((e): e is Extract<DebugEvent, { type: 'output' }> => e.type === 'output').map((e) => e.text).join(''),
  };
}

describe.skipIf(!python)('debugpy session (live)', () => {
  const base = () => ({ adapter: 'debugpy' as const, python: python!, serverEntry: '', serverRuntime: '', program, cwd: dir });

  it('stops at a breakpoint, shows Locals only, steps, evaluates and runs to the end', async () => {
    const session = new DebugSession({ ...base(), breakpoints: [{ path: program, lines: [2] }] });
    const rec = recorder(session);
    try {
      const stoppedP = rec.next('stopped');
      await session.start();
      const stopped = await stoppedP;
      expect(stopped.reason).toBe('breakpoint');
      expect(stopped.frames[0]).toMatchObject({ line: 2, name: 'add', path: normalizeDebugPath(program) });
      expect(stopped.frames.some((f) => f.line === 6)).toBe(true); // the caller
      expect(stopped.scope).toBe('Locals');
      expect(stopped.variables.map((v) => `${v.name}=${v.value}`)).toEqual(['a=40', 'b=0']);

      const afterStep = rec.next('stopped');
      await session.control('next');
      const stepped = await afterStep;
      expect(stepped.frames[0].line).toBe(3);
      expect(stepped.variables.find((v) => v.name === 'total')?.value).toBe('40');
      expect(await session.evaluate('total * 2', 'watch')).toMatchObject({ ok: true, result: '80' });

      // Replace it with a conditional breakpoint: only i == 3 stops.
      await session.setBreakpoints(program, [{ line: 2, condition: 'b == 3' }]);
      const atThree = rec.next('stopped');
      await session.control('continue');
      expect((await atThree).variables.find((v) => v.name === 'b')?.value).toBe('3');

      await session.setBreakpoints(program, []);
      const ended = rec.next('terminated');
      await session.control('continue');
      expect((await ended).error).toBeUndefined();
      expect(rec.output()).toContain('answer 44');
      expect(rec.output()).toContain('done');
      expect(session.isRunning).toBe(false);
    } finally {
      await session.stop();
    }
  }, 90_000);

  it('steps into and out of a call, evaluates in the Debug Console, and logpoints print without stopping', async () => {
    const session = new DebugSession({ ...base(), breakpoints: [{ path: program, lines: [6] }] });
    const rec = recorder(session);
    try {
      const stoppedP = rec.next('stopped');
      await session.start();
      expect((await stoppedP).frames[0]).toMatchObject({ line: 6, name: '<module>' });

      const inP = rec.next('stopped');
      await session.control('stepIn');
      expect((await inP).frames[0]).toMatchObject({ line: 2, name: 'add' });

      const outP = rec.next('stopped');
      await session.control('stepOut');
      expect((await outP).frames[0]).toMatchObject({ line: 6, name: '<module>' });

      // Debug Console: evaluated in the paused frame (module level, i == 0).
      expect(await session.evaluate('i + 100', 'repl')).toMatchObject({ ok: true, result: '100' });

      // A logpoint replaces the breakpoint: it prints and the program runs on.
      await session.setBreakpoints(program, [{ line: 2, logMessage: 'sum {a + b}' }]);
      const ended = rec.next('terminated');
      await session.control('continue');
      await ended;
      expect(rec.output()).toContain('sum 41');
      expect(rec.output()).toContain('sum 44');
      expect(rec.output()).toContain('done');
    } finally {
      await session.stop();
    }
  }, 90_000);

  it('runs without debugging: ignores breakpoints and keeps all output', async () => {
    const session = new DebugSession({ ...base(), noDebug: true, breakpoints: [{ path: program, lines: [2] }] });
    const rec = recorder(session);
    const ended = rec.next('terminated');
    await session.start();
    await ended;
    expect(rec.output()).toContain('answer 44');
    expect(rec.output()).toContain('done');
  }, 60_000);

  it('stop() ends a paused program and its adapter', async () => {
    const session = new DebugSession({ ...base(), breakpoints: [{ path: program, lines: [2] }] });
    const rec = recorder(session);
    const stoppedP = rec.next('stopped');
    await session.start();
    await stoppedP;
    const ended = rec.next('terminated');
    await session.stop();
    await ended;
    expect(session.isRunning).toBe(false);
    expect(rec.output()).not.toContain('done');
  }, 60_000);
});
