/**
 * Drives the real js-debug (vendor/js-debug, fetched by `pnpm test`) through
 * a whole session: breakpoint, variables, step, live breakpoint change,
 * continue, program output and the end of the run.
 */
import { existsSync, mkdtempSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { ensureNodeShim } from './builtinNodeShim.js';
import { DebugSession, normalizeDebugPath, type DebugEvent } from './debugManager.js';
import { removeTempDir } from './tempDirCleanup.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.resolve(here, '..', 'vendor', 'js-debug', 'src', 'dapDebugServer.js');
const dir = mkdtempSync(path.join(tmpdir(), 'sunday-dap-'));
const program = path.join(dir, 'calc.js');
writeFileSync(
  program,
  [
    'function double(n) {', // 1
    '  const twice = n * 2;', // 2
    '  return twice;', // 3
    '}', // 4
    'const a = 21;', // 5
    'const b = double(a);', // 6
    "console.log('answer', b);", // 7
    "console.error('done');", // 8
    '',
  ].join('\n'),
);

// The debuggee and the adapter can take seconds to let go of the folder on Windows.
afterAll(() => removeTempDir(dir), 30_000);

/** Collects events and lets a test wait for the next one of a type. */
function recorder(session: DebugSession) {
  const seen: DebugEvent[] = [];
  const waiters: Array<{ type: DebugEvent['type']; from: number; resolve: (e: DebugEvent) => void }> = [];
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
    seen,
    next<T extends DebugEvent['type']>(type: T, ms = 20_000): Promise<Extract<DebugEvent, { type: T }>> {
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`no ${type} event in ${ms} ms; saw ${seen.map((s) => s.type).join(',')}`)), ms);
        waiters.push({ type, from: seen.length, resolve: (e) => (clearTimeout(t), resolve(e as Extract<DebugEvent, { type: T }>)) });
      });
    },
    output: () => seen.filter((e): e is Extract<DebugEvent, { type: 'output' }> => e.type === 'output').map((e) => e.text).join(''),
  };
}

describe('js-debug session (live)', () => {
  it('stops at a breakpoint, shows variables, steps, and runs to the end', async () => {
    const session = new DebugSession({
      serverEntry,
      serverRuntime: process.execPath,
      program,
      cwd: dir,
      runtimeExecutable: process.execPath,
      breakpoints: [{ path: program, lines: [2] }],
    });
    const rec = recorder(session);
    try {
      const stoppedP = rec.next('stopped');
      await session.start();
      const stopped = await stoppedP;
      expect(stopped.reason).toBe('breakpoint');
      expect(stopped.frames[0].line).toBe(2);
      expect(stopped.frames[0].name).toContain('double');
      // Exactly the path we gave, even where tmp is a symlink (macOS /var).
      expect(stopped.frames[0].path).toBe(normalizeDebugPath(program));
      // The caller is on the stack too.
      expect(stopped.frames.some((f) => f.line === 6)).toBe(true);
      expect(stopped.variables.find((v) => v.name === 'n')?.value).toBe('21');

      // Step over line 2: `twice` now has its value.
      const afterStep = rec.next('stopped');
      await session.control('next');
      const stepped = await afterStep;
      expect(stepped.frames[0].line).toBe(3);
      expect(stepped.variables.find((v) => v.name === 'twice')?.value).toBe('42');

      // Add a breakpoint on line 8 while running, then continue onto it.
      await session.setBreakpoints(program, [2, 8]);
      const atEight = rec.next('stopped');
      await session.control('continue');
      expect((await atEight).frames[0].line).toBe(8);
      // Printed once: not echoed on both connections.
      expect(rec.output().split('answer 42').length - 1).toBe(1);

      const ended = rec.next('terminated');
      await session.control('continue');
      await ended;
      expect(rec.output()).toContain('done');
      expect(session.isRunning).toBe(false);
    } finally {
      await session.stop();
    }
  }, 60_000);

  it('stop() ends a paused session and cleans up', async () => {
    const session = new DebugSession({
      serverEntry,
      serverRuntime: process.execPath,
      program,
      cwd: dir,
      runtimeExecutable: process.execPath,
      breakpoints: [{ path: program, lines: [5] }],
    });
    const rec = recorder(session);
    const stoppedP = rec.next('stopped');
    await session.start();
    expect((await stoppedP).frames[0].line).toBe(5);
    const ended = rec.next('terminated');
    await session.stop();
    await ended;
    expect(session.isRunning).toBe(false);
    expect(rec.output()).not.toContain('answer');
  }, 60_000);

  it('noDebug runs straight through, ignoring breakpoints', async () => {
    const session = new DebugSession({
      serverEntry,
      serverRuntime: process.execPath,
      program,
      cwd: dir,
      runtimeExecutable: process.execPath,
      breakpoints: [{ path: program, lines: [2] }],
      noDebug: true,
    });
    const rec = recorder(session);
    const ended = rec.next('terminated');
    await session.start();
    await ended;
    expect(rec.seen.some((e) => e.type === 'stopped')).toBe(false);
    expect(rec.output()).toContain('answer 42');
  }, 60_000);

  // The program's output and the end of the run come on two connections, so
  // the end can arrive first. A fast program run after run must still show
  // its last line (console.error('done') is printed last).
  it('noDebug keeps the last line of output, run after run', async () => {
    const missing: number[] = [];
    for (let run = 0; run < 8; run++) {
      const session = new DebugSession({
        serverEntry,
        serverRuntime: process.execPath,
        program,
        cwd: dir,
        runtimeExecutable: process.execPath,
        breakpoints: [],
        noDebug: true,
      });
      const rec = recorder(session);
      const ended = rec.next('terminated');
      await session.start();
      await ended;
      if (!rec.output().includes('answer 42') || !rec.output().includes('done')) missing.push(run);
    }
    expect(missing).toEqual([]);
  }, 180_000);

  // Sunday's own runtime (Electron) stands in for Node.js when none is installed.
  const electronExe = (() => {
    try {
      return createRequire(import.meta.url)('electron') as string;
    } catch {
      return '';
    }
  })();
  it.skipIf(!electronExe || !existsSync(electronExe))(
    "debugs on Sunday's own runtime through the wrapper, with no Node.js",
    async () => {
      const runtimeProgram = path.join(dir, 'runtime.js');
      writeFileSync(
        runtimeProgram,
        [
          "const where = process.versions.electron ? 'electron' : 'node';", // 1
          'const n = 21;', // 2
          "console.log('runtime', where, process.argv.slice(2).join('+'), n * 2);", // 3
          '',
        ].join('\n'),
      );
      // A folder with a space, as under "Program Files" or a user name.
      const shim = ensureNodeShim(path.join(dir, 'runtime dir'), electronExe);
      const session = new DebugSession({
        serverEntry,
        serverRuntime: process.execPath,
        program: runtimeProgram,
        cwd: dir,
        args: ['x y', 'z'],
        runtimeExecutable: shim,
        runtimeEnv: { ELECTRON_RUN_AS_NODE: null },
        breakpoints: [{ path: runtimeProgram, lines: [3] }],
      });
      const rec = recorder(session);
      try {
        const stoppedP = rec.next('stopped', 40_000);
        await session.start();
        const stopped = await stoppedP;
        expect(stopped.frames[0].line).toBe(3);
        expect(stopped.variables.find((v) => v.name === 'where')?.value).toBe("'electron'");
        expect(stopped.variables.find((v) => v.name === 'n')?.value).toBe('21');
        const ended = rec.next('terminated');
        await session.control('continue');
        await ended;
        expect(rec.output()).toContain('runtime electron x y+z 42');
      } finally {
        await session.stop();
      }
    },
    90_000,
  );

  it('ends with js-debug\'s own error when the runtime cannot be found', async () => {
    const session = new DebugSession({
      serverEntry,
      serverRuntime: process.execPath,
      program,
      cwd: dir,
      runtimeExecutable: path.join(dir, 'no-such-node', process.platform === 'win32' ? 'node.exe' : 'node'),
    });
    const rec = recorder(session);
    const ended = rec.next('terminated');
    await session.start();
    const t = await ended;
    expect(t.error).toMatch(/Can't find Node\.js binary/);
  }, 60_000);

  it('reports paths under a folder opened through a link as opened', async () => {
    const link = path.join(path.dirname(dir), `${path.basename(dir)}-link`);
    symlinkSync(dir, link, process.platform === 'win32' ? 'junction' : 'dir');
    const viaLink = path.join(link, 'calc.js');
    const session = new DebugSession({
      serverEntry,
      serverRuntime: process.execPath,
      program: viaLink,
      cwd: link,
      runtimeExecutable: process.execPath,
      breakpoints: [{ path: viaLink, lines: [2] }],
    });
    const rec = recorder(session);
    try {
      const stoppedP = rec.next('stopped');
      await session.start();
      expect((await stoppedP).frames[0].path).toBe(normalizeDebugPath(viaLink));
    } finally {
      await session.stop();
      unlinkSync(link);
    }
  }, 60_000);

  it('reports a clear error when js-debug is missing', async () => {
    const session = new DebugSession({ serverEntry: path.join(dir, 'nope.js'), serverRuntime: process.execPath, program });
    await expect(session.start()).rejects.toThrow(/js-debug is not installed/);
  });
});
