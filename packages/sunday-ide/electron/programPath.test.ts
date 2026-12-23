import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findProgram, programNames, programPath } from './programPath.js';

const has = (files: string[]) => (file: string) => files.includes(file);

describe('findProgram', () => {
  it("looks only in PATH's absolute folders, never a relative entry such as . or bin (Windows)", () => {
    const env = { Path: '.;bin;"C:\\Program Files\\Git\\cmd";C:\\Other' };
    const files = ['.\\git.exe', 'bin\\git.exe', 'C:\\Program Files\\Git\\cmd\\git.exe', 'C:\\Other\\git.exe'];
    expect(findProgram('git', env, 'win32', has(files))).toBe('C:\\Program Files\\Git\\cmd\\git.exe');
    expect(findProgram('git', { Path: '.;bin' }, 'win32', has(files))).toBeNull();
  });

  it('tries .com then .exe in each folder, never .cmd or .bat, as Node does (Windows)', () => {
    const env = { PATH: 'C:\\A;C:\\B' };
    expect(findProgram('git', env, 'win32', has(['C:\\A\\git.cmd', 'C:\\A\\git.bat', 'C:\\B\\git.exe']))).toBe('C:\\B\\git.exe');
    expect(findProgram('git', env, 'win32', has(['C:\\A\\git.exe', 'C:\\A\\git.com']))).toBe('C:\\A\\git.com');
    expect(programNames('git', 'win32')).toEqual(['git.com', 'git.exe']);
    expect(programNames('node.exe', 'win32')).toEqual(['node.exe', 'node.exe.com', 'node.exe.exe']);
  });

  it("looks only in PATH's absolute folders on macOS and Linux too (an empty entry means the current folder)", () => {
    const env = { PATH: '/usr/local/bin::.:bin:/usr/bin' };
    expect(findProgram('git', env, 'linux', has(['bin/git', './git', 'git', '/usr/bin/git']))).toBe('/usr/bin/git');
    expect(programNames('git', 'darwin')).toEqual(['git']);
  });

  it('finds a real file, and not a folder of that name', () => {
    const a = mkdtempSync(path.join(tmpdir(), 'sunday-program-a-'));
    const b = mkdtempSync(path.join(tmpdir(), 'sunday-program-b-'));
    try {
      const name = process.platform === 'win32' ? 'sunday-probe.exe' : 'sunday-probe';
      // A folder named like the program comes first on PATH: it is skipped.
      mkdirSync(path.join(a, name));
      writeFileSync(path.join(b, name), '');
      const sep = process.platform === 'win32' ? ';' : ':';
      expect(findProgram('sunday-probe', { PATH: [a, b].join(sep) })).toBe(path.join(b, name));
    } finally {
      rmSync(a, { recursive: true, force: true });
      rmSync(b, { recursive: true, force: true });
    }
  });
});

describe('programPath', () => {
  it('remembers what it found while it is still there, and looks again when it is gone', () => {
    let files = ['C:\\A\\git.exe', 'C:\\B\\git.exe'];
    let checks = 0;
    const exists = (file: string) => {
      checks++;
      return files.includes(file);
    };
    const env = { PATH: 'C:\\A;C:\\B' };
    expect(programPath('git-remember-test', env, 'win32', exists)).toBeNull();
    const env2 = { PATH: 'C:\\A;C:\\B', X: '1' };
    files = ['C:\\A\\git-r.exe', 'C:\\B\\git-r.exe'];
    expect(programPath('git-r', env2, 'win32', exists)).toBe('C:\\A\\git-r.exe');
    checks = 0;
    expect(programPath('git-r', env2, 'win32', exists)).toBe('C:\\A\\git-r.exe');
    expect(checks).toBe(1);
    files = ['C:\\B\\git-r.exe'];
    expect(programPath('git-r', env2, 'win32', exists)).toBe('C:\\B\\git-r.exe');
    // A program installed later is found: nothing not found is remembered.
    expect(programPath('later', env2, 'win32', exists)).toBeNull();
    files.push('C:\\A\\later.exe');
    expect(programPath('later', env2, 'win32', exists)).toBe('C:\\A\\later.exe');
  });
});
