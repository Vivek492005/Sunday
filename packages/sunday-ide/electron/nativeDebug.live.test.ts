/**
 * A whole C debugging session with the debugger installed on this machine:
 * compile with debug info, stop at a breakpoint, read the arguments, continue,
 * see the program's output and its exit. Runs wherever gdb 14+ or lldb-dap
 * and a C compiler are found (GitHub's Windows runner: gdb 17 with gcc;
 * macOS: Xcode's lldb-dap with clang); skipped, with the reason, elsewhere.
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DebugSession, type DebugEvent } from './debugManager.js';
import { STATUS_DLL_NOT_FOUND, findNativeDebugger, nativeLaunchArgs, planDebugBuild, runBuildStep, type NativeDebugger } from './nativeDebug.js';
import { removeTempDir } from './tempDirCleanup.js';

const run = (cmd: string, args: string[]): Promise<string | null> =>
  new Promise((resolve) => execFile(cmd, args, { timeout: 10_000, windowsHide: true }, (err, out) => resolve(err ? null : String(out))));

const env = {
  platform: process.platform,
  path: process.env.PATH ?? process.env.Path ?? '',
  pathext: process.env.PATHEXT,
  isFile: (p: string) => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  },
};

const found = await findNativeDebugger('c', {
  ...env,
  gdbVersion: async (gdb) => (await run(gdb, ['--version']))?.split(/\r?\n/)[0] ?? null,
  xcrunFind: async (tool) => (await run('xcrun', ['-f', tool]))?.trim() || null,
});
/**
 * Whether the debugger found can start at all on this machine. LLVM's
 * lldb-dap on Windows exits at once when the Python DLL it was built against
 * is missing (GitHub's Windows image shipped such an LLVM in December 2026,
 * with no gdb on PATH): the app then says so (nativeStartFailure), and this
 * test has no debugger to drive.
 */
const startsHere = (d: NativeDebugger): Promise<string | null> =>
  new Promise((resolve) =>
    execFile(d.command, ['--help'], { timeout: 10_000, windowsHide: true }, (err) => {
      const code = (err as { code?: unknown } | null)?.code;
      resolve(code === STATUS_DLL_NOT_FOUND || code === 'ENOENT' ? `${d.kind} cannot start on this machine (${String(code)})` : null);
    }),
  );
const cannotStart = found.ok ? await startsHere(found.debugger) : null;
const dbg: NativeDebugger | null = found.ok && !cannotStart ? found.debugger : null;
if (!found.ok) console.log(`native debug live test skipped: ${found.error}`);
else if (cannotStart) console.log(`native debug live test skipped: ${cannotStart}`);

const dir = mkdtempSync(path.join(tmpdir(), 'sunday-native-dap-'));
const source = path.join(dir, 'calc.c');
writeFileSync(
  source,
  [
    '#include <stdio.h>', // 1
    '', // 2
    'int add(int a, int b) {', // 3
    '    int total = a + b;', // 4
    '    return total;', // 5
    '}', // 6
    '', // 7
    'int main(void) {', // 8
    '    int total = add(2, 4);', // 9
    '    printf("total=%d\\n", total);', // 10
    '    return 0;', // 11
    '}', // 12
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
    next<T extends DebugEvent['type']>(type: T, ms = 60_000): Promise<Extract<DebugEvent, { type: T }>> {
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => {
          const out = seen.filter((e) => e.type === 'output').map((e) => (e as { text: string }).text).join('').slice(-1500);
          reject(new Error(`no ${type} event in ${ms} ms; saw ${seen.map((s) => s.type).join(',')}; output: ${JSON.stringify(out)}`));
        }, ms);
        waiters.push({ type, resolve: (e) => (clearTimeout(t), resolve(e as Extract<DebugEvent, { type: T }>)) });
      });
    },
    output: () => seen.filter((e): e is Extract<DebugEvent, { type: 'output' }> => e.type === 'output').map((e) => e.text).join(''),
  };
}

describe.skipIf(!dbg)('native debug session (live)', { timeout: 180_000 }, () => {
  it('compiles with debug info, stops in add(), reads its arguments and runs to the end', async () => {
    const plan = planDebugBuild(source, 'c', dbg!.kind, { ...env, outDir: dir, readFile: () => null, realpath: (p) => realpathSync.native(p) });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const built = await runBuildStep(plan.build!, process.env, () => undefined);
    expect(built).toEqual({ code: 0 });

    const session = new DebugSession({
      adapter: 'native',
      native: { debugger: dbg!, launch: nativeLaunchArgs(dbg!.kind, plan.program, plan.cwd, []) },
      serverEntry: '',
      serverRuntime: '',
      program: plan.program,
      cwd: dir, // the folder as opened; breakpoints and frames map to its real path
      args: [],
      breakpoints: [{ path: source, lines: [4] }],
      runtimeEnv: { ELECTRON_RUN_AS_NODE: null },
    });
    const rec = recorder(session);
    try {
      const stoppedP = rec.next('stopped');
      await session.start();
      const stopped = await stoppedP;
      expect(stopped.frames[0]?.line).toBe(4);
      expect(stopped.frames[0]?.name).toMatch(/add/);
      expect(stopped.frames.some((f) => f.line === 9)).toBe(true); // main, the caller
      const vars = Object.fromEntries(stopped.variables.map((v) => [v.name, v.value]));
      expect(vars.a).toBe('2');
      expect(vars.b).toBe('4');
      expect(stopped.variables.some((v) => /^(rax|rip|x0|pc)$/i.test(v.name))).toBe(false); // no registers

      const exitedP = rec.next('exited');
      await session.control('continue');
      const exited = await exitedP;
      expect(exited.exitCode).toBe(0);
      await new Promise((r) => setTimeout(r, 300));
      expect(rec.output()).toContain('total=6');
    } finally {
      await session.stop().catch(() => undefined);
    }
  });
});
