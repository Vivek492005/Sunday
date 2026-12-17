import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { hasExited, waitForExit } from './processExit.js';

const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0)) if (!hasExited(c)) c.kill('SIGKILL');
});

function node(code: string): ChildProcess {
  const c = spawn(process.execPath, ['-e', code], { stdio: 'ignore', windowsHide: true });
  children.push(c);
  return c;
}

describe('hasExited / waitForExit', () => {
  it('a process that exits by itself has an exit code', async () => {
    const c = node('process.exit(3)');
    expect(await waitForExit(c, 10_000)).toBe(true);
    expect(c.exitCode).toBe(3);
    expect(hasExited(c)).toBe(true);
  });

  it('a killed process counts as gone although its exitCode stays null', async () => {
    const c = node('setInterval(() => {}, 1000)');
    await new Promise((r) => setTimeout(r, 200));
    expect(hasExited(c)).toBe(false);
    c.kill();
    const t0 = Date.now();
    expect(await waitForExit(c, 5000)).toBe(true);
    // The bug: polling exitCode alone waited the whole timeout here.
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(c.exitCode).toBeNull();
    expect(c.signalCode).not.toBeNull();
    expect(hasExited(c)).toBe(true);
  });

  it('gives up after the timeout when the process keeps running', async () => {
    const c = node('setInterval(() => {}, 1000)');
    expect(await waitForExit(c, 300)).toBe(false);
    expect(hasExited(c)).toBe(false);
  });
});
