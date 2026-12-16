import { describe, expect, it } from 'vitest';
import {
  DETECTABLE_SERVERS,
  detectServer,
  detectableServerByKey,
  detectableServerForLanguage,
  findOnPath,
  installHintFor,
  launchFor,
} from './detectedLanguageServers.js';
import { knownLanguageIds } from '../src/services/languageMap.js';
import { BUILTIN_SERVERS } from './builtinLanguageServers.js';

const files = (...list: string[]) => (p: string) => list.includes(p);

describe('findOnPath', () => {
  it('finds a Windows program through PATHEXT, in PATH order', () => {
    const env = {
      path: 'C:\\Tools;C:\\Go\\bin',
      pathext: '.COM;.EXE;.BAT;.CMD;.PS1',
      platform: 'win32' as const,
      isFile: files('C:\\Go\\bin\\gopls.exe', 'C:\\Tools\\gopls.cmd'),
    };
    // C:\Tools comes first, and .cmd is a valid PATHEXT entry there.
    expect(findOnPath('gopls', env)).toBe('C:\\Tools\\gopls.cmd');
  });

  it('never uses a relative PATH entry (it would resolve inside the open project)', () => {
    const env = { path: '.:bin:/usr/bin', platform: 'linux' as const, isFile: files('bin/gopls', '/usr/bin/gopls') };
    expect(findOnPath('gopls', env)).toBe('/usr/bin/gopls');
    expect(findOnPath('gopls', { ...env, path: '.:bin' })).toBeNull();
    const win = { path: '.;tools', platform: 'win32' as const, isFile: () => true };
    expect(findOnPath('gopls', win)).toBeNull();
  });

  it('ignores PATHEXT entries that are not programs (.PS1, .JS)', () => {
    const env = { path: 'C:\\x', pathext: '.PS1;.JS', platform: 'win32' as const, isFile: () => true };
    expect(findOnPath('gopls', env)).toBeNull();
  });

  it('accepts quoted PATH entries', () => {
    const env = { path: '"C:\\Program Files\\LLVM\\bin"', platform: 'win32' as const, isFile: files('C:\\Program Files\\LLVM\\bin\\clangd.exe') };
    expect(findOnPath('clangd', env)).toBe('C:\\Program Files\\LLVM\\bin\\clangd.exe');
  });
});

describe('launchFor', () => {
  it('starts an .exe or a Unix program directly', () => {
    expect(launchFor('C:\\Go\\bin\\gopls.exe', [], 'win32')).toEqual({ command: 'C:\\Go\\bin\\gopls.exe', args: [] });
    expect(launchFor('/usr/bin/taplo', ['lsp', 'stdio'], 'linux')).toEqual({ command: '/usr/bin/taplo', args: ['lsp', 'stdio'] });
  });

  it('runs a .cmd through cmd.exe with the path quoted', () => {
    expect(launchFor('C:\\Program Files\\npm\\yaml-language-server.cmd', ['--stdio'], 'win32', 'C:\\Windows\\cmd.exe')).toEqual({
      command: 'C:\\Windows\\cmd.exe',
      args: ['/d', '/s', '/c', '""C:\\Program Files\\npm\\yaml-language-server.cmd" --stdio"'],
      windowsVerbatimArguments: true,
    });
  });

  it('refuses a .cmd path that cmd.exe would reinterpret', () => {
    expect(launchFor('C:\\%EVIL%\\x.cmd', [], 'win32')).toBeNull();
    expect(launchFor('C:\\a"b\\x.cmd', [], 'win32')).toBeNull();
  });
});

describe('detectServer', () => {
  it('finds gopls and reports how to start it', () => {
    const spec = detectableServerForLanguage('go')!;
    const r = detectServer(spec, { path: '/home/u/go/bin', platform: 'linux', isFile: files('/home/u/go/bin/gopls') });
    expect(r).toEqual({ found: true, key: 'go', name: 'gopls', program: '/home/u/go/bin/gopls', launch: { command: '/home/u/go/bin/gopls', args: [] } });
  });

  it('reports not found when the program is missing', () => {
    expect(detectServer(detectableServerByKey('rust')!, { path: '/usr/bin', platform: 'linux', isFile: () => false })).toEqual({ found: false });
  });
});

describe('the table', () => {
  it('has unique keys and never overlaps the built-in servers', () => {
    const keys = DETECTABLE_SERVERS.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
    const builtinLangs = new Set(BUILTIN_SERVERS.flatMap((s) => s.languages));
    for (const s of DETECTABLE_SERVERS) for (const l of s.languages) expect(builtinLangs.has(l)).toBe(false);
  });

  it('covers both C and C++ with clangd', () => {
    expect(detectableServerForLanguage('c')?.key).toBe('clangd');
    expect(detectableServerForLanguage('cpp')?.key).toBe('clangd');
  });

  it('only names languages the editor can open', () => {
    const known = new Set(knownLanguageIds());
    const unknown = DETECTABLE_SERVERS.flatMap((s) => s.languages).filter((l) => !known.has(l));
    expect(unknown).toEqual([]);
  });

  it('has a server for each major language without a built-in one', () => {
    for (const lang of ['c', 'cpp', 'java', 'csharp', 'go', 'rust', 'kotlin', 'php', 'ruby', 'swift', 'vue', 'svelte', 'dart', 'lua', 'scala']) {
      expect(detectableServerForLanguage(lang), lang).toBeDefined();
    }
  });

  it('says how to install every server, per OS', () => {
    const clangd = detectableServerByKey('clangd')!;
    expect(installHintFor(clangd, 'win32')).toBe('winget install LLVM.LLVM');
    expect(installHintFor(clangd, 'linux')).toBe('sudo apt install clangd');
    const java = detectableServerByKey('java')!;
    expect(installHintFor(java, 'darwin')).toBe('brew install jdtls');
    expect(installHintFor(java, 'win32')).toContain('eclipse.jdt.ls');
    for (const s of DETECTABLE_SERVERS) for (const os of ['win32', 'darwin', 'linux'] as const) {
      expect(installHintFor(s, os), `${s.key} ${os}`).not.toContain('put it on PATH');
    }
  });

  it('starts the Dart server through the dart program', () => {
    const r = detectServer(detectableServerByKey('dart')!, { path: '/sdk/bin', platform: 'linux', isFile: (p) => p === '/sdk/bin/dart' });
    expect(r.found && r.launch).toEqual({ command: '/sdk/bin/dart', args: ['language-server'] });
  });
});
