import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cmdUnsafeArg, ensureNodeShim, shimContent, shimFileName } from './builtinNodeShim.js';

const dir = mkdtempSync(path.join(tmpdir(), 'sunday-shim-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('shimContent', () => {
  it('sets ELECTRON_RUN_AS_NODE and passes every argument on Windows', () => {
    const s = shimContent('C:\\Program Files\\Sunday\\Sunday.exe', 'win32');
    expect(s).toBe('@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"C:\\Program Files\\Sunday\\Sunday.exe" %*\r\n');
  });

  it('keeps a % in the runtime path literal on Windows', () => {
    expect(shimContent('C:\\100%\\Sunday.exe', 'win32')).toContain('"C:\\100%%\\Sunday.exe" %*');
  });

  it('execs the runtime with "$@" elsewhere, quoting the path', () => {
    expect(shimContent("/Applications/Sunday's.app/Contents/MacOS/Sunday", 'darwin')).toBe(
      "#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '/Applications/Sunday'\\''s.app/Contents/MacOS/Sunday' \"$@\"\n",
    );
  });

  it('refuses paths it cannot write safely', () => {
    expect(() => shimContent('C:\\a"b\\Sunday.exe', 'win32')).toThrow(/quote/);
    expect(() => shimContent('/opt/a\nb/sunday', 'linux')).toThrow(/line break/);
  });
});

describe('cmdUnsafeArg', () => {
  it('accepts ordinary paths and arguments, spaces included', () => {
    expect(cmdUnsafeArg(['C:\\My Projects\\app.js', 'x y', '--port=3000', 'a&b c'])).toBeNull();
  });

  it('names an argument cmd.exe would change', () => {
    expect(cmdUnsafeArg(['C:\\R&D\\app.js'])).toBe('C:\\R&D\\app.js');
    expect(cmdUnsafeArg(['app.js', '%PATH%'])).toBe('%PATH%');
    expect(cmdUnsafeArg(['app.js', 'say "hi"'])).toBe('say "hi"');
    expect(cmdUnsafeArg(['app.js', ''])).toBe('');
    expect(cmdUnsafeArg(['app.js', 'a|b'])).toBe('a|b');
  });
});

describe('ensureNodeShim', () => {
  it('writes the wrapper once and rewrites it when the runtime moves', () => {
    const file = ensureNodeShim(dir, '/opt/sunday/sunday', 'linux');
    expect(path.basename(file)).toBe(shimFileName('linux'));
    expect(readFileSync(file, 'utf8')).toBe(shimContent('/opt/sunday/sunday', 'linux'));
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o111).not.toBe(0);

    writeFileSync(file, 'tampered');
    ensureNodeShim(dir, '/opt/sunday/sunday', 'linux');
    expect(readFileSync(file, 'utf8')).toBe(shimContent('/opt/sunday/sunday', 'linux'));

    ensureNodeShim(dir, '/opt/sunday-2/sunday', 'linux');
    expect(readFileSync(file, 'utf8')).toContain("'/opt/sunday-2/sunday'");
  });

  it('names the Windows wrapper .cmd so js-debug runs it through the shell', () => {
    expect(path.basename(ensureNodeShim(path.join(dir, 'win'), 'C:\\S\\Sunday.exe', 'win32'))).toBe('sunday-node.cmd');
  });
});
