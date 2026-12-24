import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { launchFor } from './detectedLanguageServers.js';
import { startLspServer, stopLspServer, whenLspServersStopped } from './lspManager.js';
import { formatterEnv } from './ruffFormat.js';

const dir = mkdtempSync(path.join(tmpdir(), 'sunday-lspm-'));
afterAll(async () => {
  for (const key of ['env-clean', 'env-full', 'stop-plain', 'stop-cmd']) stopLspServer(key);
  await whenLspServersStopped(15_000);
  rmSync(dir, { recursive: true, force: true });
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** A "server" that writes the names of its environment variables to a file and waits. */
const script = path.join(dir, 'env-server.cjs');
writeFileSync(script, "require('node:fs').writeFileSync(process.argv[2], JSON.stringify(Object.keys(process.env)));\nsetInterval(() => {}, 1000);\n");

async function namesSeenBy(key: string, opts: Parameters<typeof startLspServer>[5]): Promise<string[]> {
  const out = path.join(dir, `${key}.json`);
  // Not run in `dir`: on Windows a process's working folder cannot be removed
  // until it exits, and afterAll removes `dir` right after stopping it.
  expect(startLspServer(key, process.execPath, [script, out], tmpdir(), { SUNDAY_EXTRA_FOR_SERVER: '1' }, opts).ok).toBe(true);
  for (let i = 0; i < 100 && !existsSync(out); i++) await sleep(50);
  return JSON.parse(readFileSync(out, 'utf8')) as string[];
}

describe('startLspServer environment', () => {
  it('starts from the given base environment (no credentials), with the server\'s own variables on top', async () => {
    process.env.FC_TEST_API_TOKEN = 'secret';
    try {
      const clean = await namesSeenBy('env-clean', { baseEnv: formatterEnv(process.env) });
      expect(clean).not.toContain('FC_TEST_API_TOKEN');
      expect(clean).toContain('SUNDAY_EXTRA_FOR_SERVER');
      expect(clean.some((k) => k.toUpperCase() === 'PATH')).toBe(true);
      // Without one, a server gets Sunday's whole environment (the default).
      expect(await namesSeenBy('env-full', {})).toContain('FC_TEST_API_TOKEN');
    } finally {
      delete process.env.FC_TEST_API_TOKEN;
    }
  });
});

/**
 * A "server" that writes its process id to a file and waits. Told to stop
 * (SIGTERM, Linux and macOS), it takes a moment to end, as real servers do,
 * so a wait that does not really wait is caught there too.
 */
const pidScript = path.join(dir, 'pid-server.cjs');
writeFileSync(
  pidScript,
  "require('node:fs').writeFileSync(process.argv[2], String(process.pid));\n" +
    "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 800));\n" +
    'setInterval(() => {}, 1000);\n',
);

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function pidFrom(file: string): Promise<number> {
  for (let i = 0; i < 200 && !existsSync(file); i++) await sleep(50);
  return Number(readFileSync(file, 'utf8'));
}

describe('stopLspServer', () => {
  it('whenLspServersStopped resolves once a stopped server has really ended', async () => {
    const pidFile = path.join(dir, 'plain.pid');
    expect(startLspServer('stop-plain', process.execPath, [pidScript, pidFile], tmpdir()).ok).toBe(true);
    const pid = await pidFrom(pidFile);
    expect(alive(pid)).toBe(true);
    stopLspServer('stop-plain');
    expect(await whenLspServersStopped(15_000)).toBe(true);
    expect(alive(pid)).toBe(false);
  }, 30_000);

  // npm installs language servers as .cmd files, which Sunday runs through
  // cmd.exe; stopping one must end the server, not only cmd.exe.
  it.runIf(process.platform === 'win32')('ends the server a .cmd file started, so the folder it ran in can be removed', async () => {
    const work = mkdtempSync(path.join(tmpdir(), 'sunday-lspm-cmd-'));
    const pidFile = path.join(dir, 'cmd.pid');
    const shim = path.join(dir, 'server.cmd');
    writeFileSync(shim, `@"${process.execPath}" "${pidScript}" "${pidFile}"\r\n`);
    const launch = launchFor(shim, [], 'win32');
    expect(launch?.windowsVerbatimArguments).toBe(true);
    if (!launch) return;
    const opts = { windowsVerbatimArguments: launch.windowsVerbatimArguments };
    expect(startLspServer('stop-cmd', launch.command, launch.args, work, {}, opts).ok).toBe(true);
    const pid = await pidFrom(pidFile);
    try {
      expect(alive(pid)).toBe(true);
      stopLspServer('stop-cmd');
      expect(await whenLspServersStopped(15_000)).toBe(true);
      expect(alive(pid)).toBe(false);
      // Windows lets go of the folder a moment after the process ends.
      for (let i = 0; i < 50 && existsSync(work); i++) {
        try {
          rmSync(work, { recursive: true, force: true });
        } catch {
          await sleep(100);
        }
      }
      expect(existsSync(work)).toBe(false);
    } finally {
      if (alive(pid)) process.kill(pid);
      try {
        rmSync(work, { recursive: true, force: true });
      } catch {
        // Still held by a server that was just killed; the assertions above said why.
      }
    }
  }, 30_000);
});
