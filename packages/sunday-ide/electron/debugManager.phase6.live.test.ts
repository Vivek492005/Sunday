/**
 * Phase 6 against the real js-debug: a conditional breakpoint pauses only
 * when its condition holds, a logpoint prints without pausing, and watch /
 * Debug Console evaluation runs in the paused frame.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { DebugSession, type DebugEvent } from './debugManager.js';
import { removeTempDir } from './tempDirCleanup.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.resolve(here, '..', 'vendor', 'js-debug', 'src', 'dapDebugServer.js');
const dir = mkdtempSync(path.join(tmpdir(), 'sunday-dap6-'));
const program = path.join(dir, 'loop.js');
writeFileSync(
  program,
  [
    'for (let i = 0; i < 5; i++) {', // 1
    '  const sq = i * i;', // 2
    "  console.log('sq=' + sq);", // 3
    '}', // 4
    "console.log('end');", // 5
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
    seen,
    next<T extends DebugEvent['type']>(type: T, ms = 20_000): Promise<Extract<DebugEvent, { type: T }>> {
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`no ${type} event in ${ms} ms; saw ${seen.map((s) => s.type).join(',')}`)), ms);
        waiters.push({ type, resolve: (e) => (clearTimeout(t), resolve(e as Extract<DebugEvent, { type: T }>)) });
      });
    },
    output: () => seen.filter((e): e is Extract<DebugEvent, { type: 'output' }> => e.type === 'output').map((e) => e.text).join(''),
  };
}

describe('js-debug Phase 6 (live)', () => {
  it('conditional breakpoint, logpoint, watch and console evaluation', async () => {
    const session = new DebugSession({
      serverEntry,
      serverRuntime: process.execPath,
      program,
      cwd: dir,
      runtimeExecutable: process.execPath,
      breakpoints: [{ path: program, lines: [], specs: [{ line: 2, condition: 'i === 3' }, { line: 3, logMessage: 'logged {i}' }] }],
    });
    const rec = recorder(session);
    try {
      expect(await session.evaluate('1 + 1', 'watch')).toEqual({ ok: false, error: 'No debug session is running' });
      const stoppedP = rec.next('stopped');
      await session.start();
      const stopped = await stoppedP;
      // Paused once, on the pass where the condition holds.
      expect(stopped.frames[0].line).toBe(2);
      // The loop counter lives in an outer block scope: the panel must show it.
      expect(stopped.scope).toContain('Block');
      expect(stopped.variables.find((v) => v.name === 'i')?.value).toBe('3');
      // Watch and console evaluate in the paused frame.
      expect(await session.evaluate('i * 10', 'watch')).toMatchObject({ ok: true, result: '30' });
      expect(await session.evaluate('i + 1', 'repl')).toMatchObject({ ok: true, result: '4' });
      const bad = await session.evaluate('notDefinedAnywhere.x', 'repl');
      expect(bad.ok).toBe(false);
      if (!bad.ok) expect(bad.error).toMatch(/notDefinedAnywhere/);
      // The logpoint already printed for passes 0..2 without pausing there.
      const before = rec.output();
      expect(before).toMatch(/logged 0/);
      expect(before).toMatch(/logged 2/);
      const terminated = rec.next('terminated', 30_000);
      await session.control('continue');
      await terminated;
      const all = rec.output();
      expect(all).toMatch(/logged 4/);
      expect(all).toMatch(/sq=16/);
      expect(all).toMatch(/end/);
      // Only one stop in the whole run.
      expect(rec.seen.filter((e) => e.type === 'stopped')).toHaveLength(1);
    } finally {
      await session.stop();
    }
  }, 60_000);
});
