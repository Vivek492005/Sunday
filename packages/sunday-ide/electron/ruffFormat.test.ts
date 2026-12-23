import { EventEmitter } from 'node:events';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { FORMAT_ON_SAVE_WAIT_MS } from '../src/services/saveParticipants.js';
import { absolutePathValue, findRuff, formatterEnv, locateRuff, RUFF_MISSING_MESSAGE, RUFF_TIMEOUT_MS, ruffErrorMessage, ruffFormat, type RuffRunDeps } from './ruffFormat.js';

const winEnv = (files: string[], pathValue = 'C:\\Tools;C:\\Python\\Scripts') => ({
  platform: 'win32' as const,
  path: pathValue,
  pathext: '.COM;.EXE;.BAT;.CMD',
  isFile: (p: string) => files.includes(p),
});

describe('locateRuff', () => {
  it('prefers the bundled Ruff', () => {
    const bundled = 'C:\\Sunday\\resources\\ruff\\ruff.exe';
    expect(locateRuff('C:\\Sunday\\resources\\ruff', winEnv([bundled, 'C:\\Python\\Scripts\\ruff.exe']))).toEqual({ command: bundled, via: 'bundled' });
  });

  it('falls back to a ruff on PATH, and to null when there is none', () => {
    expect(locateRuff('C:\\Sunday\\resources\\ruff', winEnv(['C:\\Python\\Scripts\\ruff.exe']))).toEqual({ command: 'C:\\Python\\Scripts\\ruff.exe', via: 'path' });
    expect(locateRuff(null, winEnv(['C:\\Python\\Scripts\\ruff.exe']))?.via).toBe('path');
    expect(locateRuff('C:\\Sunday\\resources\\ruff', winEnv([]))).toBeNull();
  });
});

describe('findRuff', () => {
  const env = (files: string[]) => ({ platform: 'win32' as const, pathext: '.COM;.EXE;.BAT;.CMD', isFile: (p: string) => files.includes(p) });

  it('uses the bundled Ruff without reading PATH', async () => {
    const bundled = 'C:\\Sunday\\resources\\ruff\\ruff.exe';
    const readPath = vi.fn(async () => 'C:\\Python\\Scripts');
    expect(await findRuff('C:\\Sunday\\resources\\ruff', env([bundled, 'C:\\Python\\Scripts\\ruff.exe']), readPath)).toEqual({ command: bundled, via: 'bundled' });
    expect(readPath).not.toHaveBeenCalled();
  });

  it('reads PATH only when nothing is bundled', async () => {
    const readPath = vi.fn(async () => 'C:\\Tools;C:\\Python\\Scripts');
    expect(await findRuff('C:\\Sunday\\resources\\ruff', env(['C:\\Python\\Scripts\\ruff.exe']), readPath)).toEqual({ command: 'C:\\Python\\Scripts\\ruff.exe', via: 'path' });
    expect(readPath).toHaveBeenCalledTimes(1);
    expect(await findRuff(null, env([]), async () => 'C:\\Tools')).toBeNull();
  });
});

describe('Ruff and Format on save', () => {
  it('a save waits longer than Ruff may run, so a slow format lands before the file is written', () => {
    expect(FORMAT_ON_SAVE_WAIT_MS).toBeGreaterThan(RUFF_TIMEOUT_MS);
  });
});

describe('formatterEnv', () => {
  it('drops credential-shaped variables and Sunday\'s own, keeps the rest', () => {
    const env = formatterEnv({
      PATH: '/usr/bin',
      HOME: '/home/a',
      RUFF_CACHE_DIR: '/tmp/r',
      OPENROUTER_API_KEY: 'x',
      GITHUB_TOKEN: 'x',
      AWS_SECRET_ACCESS_KEY: 'x',
      SUNDAY_BOOT_TOKEN: 'x',
      SUNDAY_HOME: '/x',
      ELECTRON_RUN_AS_NODE: '1',
      DB_PASSWORD: 'x',
    }, 'linux');
    expect(Object.keys(env).sort()).toEqual(['HOME', 'PATH', 'RUFF_CACHE_DIR']);
  });

  it("keeps PATH's absolute folders only, whatever the variable's case", () => {
    expect(formatterEnv({ Path: '.;C:\\Python313;bin;C:\\Windows\\System32;', HOME: 'h' }, 'win32')).toEqual({
      Path: 'C:\\Python313;C:\\Windows\\System32',
      HOME: 'h',
      NoDefaultCurrentDirectoryInExePath: '1',
    });
    expect(formatterEnv({ PATH: '/usr/bin::.:./node_modules/.bin:/bin' }, 'linux')).toEqual({ PATH: '/usr/bin:/bin' });
  });

  it('on Windows, turns off the search of the current folder for programs, once, whatever the machine has', () => {
    const win = formatterEnv({ Path: 'C:\\Windows', NODEFAULTCURRENTDIRECTORYINEXEPATH: '' }, 'win32');
    expect(win).toEqual({ Path: 'C:\\Windows', NoDefaultCurrentDirectoryInExePath: '1' });
    // macOS and Linux never search the current folder (with absolute PATH folders only).
    expect(formatterEnv({ PATH: '/usr/bin' }, 'darwin')).toEqual({ PATH: '/usr/bin' });
  });
});

describe('absolutePathValue', () => {
  it('Windows: a drive or a share; never ".", a relative folder, "\\bin" or "C:bin"', () => {
    expect(absolutePathValue('C:\\a;"C:\\Program Files\\b";\\\\srv\\tools;.;..\\x;tools;\\bin;C:bin;;D:/c', 'win32')).toBe(
      'C:\\a;"C:\\Program Files\\b";\\\\srv\\tools;D:/c',
    );
  });
  it('Linux and macOS: "/..." only; an empty entry means the working folder, so it goes too', () => {
    expect(absolutePathValue('/usr/local/bin::/usr/bin:.:bin:', 'darwin')).toBe('/usr/local/bin:/usr/bin');
    expect(absolutePathValue('', 'linux')).toBe('');
  });
});

describe('ruffErrorMessage', () => {
  it('returns Ruff\'s error line without the prefix', () => {
    expect(ruffErrorMessage('warning: x\nerror: Failed to parse m.py:1:7: Expected a parameter\n', 2)).toBe('Failed to parse m.py:1:7: Expected a parameter');
  });
  it('falls back to the first line, then to the exit code', () => {
    expect(ruffErrorMessage('something odd\n', 1)).toBe('something odd');
    expect(ruffErrorMessage('', 3)).toBe('ruff exited with code 3');
  });
});

/** A fake child process: records stdin, then exits as told. */
function fakeSpawn(behave: { stdout?: string; stderr?: string; code?: number; hang?: boolean; throws?: boolean }) {
  const calls: { command: string; args: string[]; cwd?: string; env: Record<string, string>; stdin: string; killed: boolean }[] = [];
  const spawn: NonNullable<RuffRunDeps['spawn']> = (command, args, options) => {
    if (behave.throws) throw new Error('EACCES');
    const child = new EventEmitter() as EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; kill: () => boolean };
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    const call = { command, args, cwd: options.cwd, env: options.env, stdin: '', killed: false };
    calls.push(call);
    child.kill = () => {
      call.killed = true;
      setImmediate(() => child.emit('close', null));
      return true;
    };
    child.stdin.on('data', (d: Buffer) => (call.stdin += d.toString()));
    child.stdin.on('finish', () => {
      if (behave.hang) return;
      setImmediate(() => {
        if (behave.stdout) child.stdout.write(behave.stdout);
        if (behave.stderr) child.stderr.write(behave.stderr);
        setImmediate(() => child.emit('close', behave.code ?? 0));
      });
    });
    return child as never;
  };
  return { spawn, calls };
}

const ruff = { command: '/opt/sunday/resources/ruff/ruff', via: 'bundled' as const };

describe('ruffFormat', () => {
  it('without Ruff, says how to get it', async () => {
    expect(await ruffFormat('x=1', '/p/m.py', { ruff: null })).toEqual({ ok: false, error: RUFF_MISSING_MESSAGE, missing: true });
  });

  it('pipes the text through `ruff format --stdin-filename <path> -` from the file\'s folder', async () => {
    const { spawn, calls } = fakeSpawn({ stdout: 'x = 1\n' });
    const r = await ruffFormat('x=1\n', '/proj/pkg/m.py', { ruff, spawn, env: { PATH: '/bin', GITHUB_TOKEN: 'secret' } });
    expect(r).toEqual({ ok: true, text: 'x = 1\n', via: 'bundled' });
    expect(calls[0].command).toBe(ruff.command);
    expect(calls[0].args).toEqual(['format', '--stdin-filename', '/proj/pkg/m.py', '-']);
    expect(calls[0].cwd).toBe(path.dirname('/proj/pkg/m.py'));
    expect(calls[0].stdin).toBe('x=1\n');
    expect(calls[0].env.GITHUB_TOKEN).toBeUndefined();
  });

  it('formats an unsaved buffer under a placeholder name, from no particular folder', async () => {
    const { spawn, calls } = fakeSpawn({ stdout: 'y = 2\n' });
    expect((await ruffFormat('y=2', '', { ruff, spawn })).ok).toBe(true);
    expect(calls[0].args).toEqual(['format', '--stdin-filename', 'untitled.py', '-']);
    expect(calls[0].cwd).toBeUndefined();
  });

  it('reports a syntax error (exit 2) with Ruff\'s message', async () => {
    const { spawn } = fakeSpawn({ stderr: 'error: Failed to parse m.py:1:7: Expected a parameter\n', code: 2 });
    expect(await ruffFormat('def f(:', '/p/m.py', { ruff, spawn })).toEqual({ ok: false, error: 'Failed to parse m.py:1:7: Expected a parameter' });
  });

  it('kills a Ruff that hangs and says so', async () => {
    const { spawn, calls } = fakeSpawn({ hang: true });
    expect(await ruffFormat('x=1', '/p/m.py', { ruff, spawn, timeoutMs: 30 })).toEqual({ ok: false, error: 'ruff took too long to format this file' });
    expect(calls[0].killed).toBe(true);
  });

  it('turns a failed start into an error, not a throw', async () => {
    const { spawn } = fakeSpawn({ throws: true });
    const r = await ruffFormat('x=1', '/p/m.py', { ruff, spawn });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/could not start ruff: EACCES/);
  });
});
