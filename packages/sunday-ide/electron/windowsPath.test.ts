import { describe, expect, it } from 'vitest';
import { expandWindowsVars, freshWindowsPath, mergePaths, parseRegPath } from './windowsPath.js';

const machine = `
HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment
    Path    REG_EXPAND_SZ    %SystemRoot%\\system32;C:\\Program Files\\nodejs\\
`;
const user = `
HKEY_CURRENT_USER\\Environment
    Path    REG_SZ    C:\\MinGW\\bin;%USERPROFILE%\\AppData\\Local\\Programs\\Python\\Python313\\
`;

describe('fresh Windows PATH', () => {
  it('reads the Path value from reg output', () => {
    expect(parseRegPath(machine)).toBe('%SystemRoot%\\system32;C:\\Program Files\\nodejs\\');
    expect(parseRegPath(user)).toBe('C:\\MinGW\\bin;%USERPROFILE%\\AppData\\Local\\Programs\\Python\\Python313\\');
    expect(parseRegPath('ERROR: The system was unable to find the specified registry key or value.')).toBe('');
  });

  it('expands variables ignoring case and keeps unknown ones', () => {
    expect(expandWindowsVars('%systemroot%\\x;%NOPE%\\y', { SystemRoot: 'C:\\Windows' })).toBe('C:\\Windows\\x;%NOPE%\\y');
  });

  it('puts saved entries first and drops duplicates', () => {
    expect(mergePaths(['C:\\A;C:\\B\\', 'C:\\C'], 'c:\\b;C:\\Sunday\\bin;C:\\A')).toBe('C:\\A;C:\\B\\;C:\\C;C:\\Sunday\\bin');
  });

  it('finds a tool installed after Sunday started', async () => {
    const env = { PATH: 'C:\\Windows\\system32', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\me' };
    const fresh = await freshWindowsPath(env, async (key) => (key.startsWith('HKLM') ? machine : user));
    expect(fresh.split(';')).toEqual([
      'C:\\Windows\\system32',
      'C:\\Program Files\\nodejs\\',
      'C:\\MinGW\\bin',
      'C:\\Users\\me\\AppData\\Local\\Programs\\Python\\Python313\\',
    ]);
  });

  it('keeps the process PATH when the registry cannot be read', async () => {
    expect(await freshWindowsPath({ Path: 'C:\\only' }, async () => { throw new Error('no reg'); })).toBe('C:\\only');
    // A query that throws before returning a promise counts the same.
    expect(await freshWindowsPath({ Path: 'C:\\only' }, () => { throw new Error('no reg.exe'); })).toBe('C:\\only');
  });

  it('uses the key it could read when the other one fails', async () => {
    const env = { PATH: 'C:\\Windows\\system32', USERPROFILE: 'C:\\Users\\me' };
    const fresh = await freshWindowsPath(env, async (key) => {
      if (key.startsWith('HKLM')) throw new Error('access denied');
      return user;
    });
    expect(fresh.split(';')).toEqual(['C:\\MinGW\\bin', 'C:\\Users\\me\\AppData\\Local\\Programs\\Python\\Python313\\', 'C:\\Windows\\system32']);
  });

  it('reads both keys at the same time', async () => {
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fresh = freshWindowsPath({ PATH: 'C:\\x' }, async (key) => {
      started.push(key);
      await gate;
      return key.startsWith('HKLM') ? machine : user;
    });
    await new Promise((r) => setImmediate(r));
    expect(started).toHaveLength(2);
    release();
    expect((await fresh).split(';')).toContain('C:\\MinGW\\bin');
  });
});
