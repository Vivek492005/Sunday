import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_SERVERS,
  builtinServerByKey,
  builtinServerForLanguage,
  findPackageDir,
  resolveBuiltinLaunch,
  unpackedPath,
} from './builtinLanguageServers.js';

const root = path.join(path.sep === '\\' ? 'C:\\' : '/', 'app', 'node_modules');
const pkgs: Record<string, string> = {
  'typescript-language-server': path.join(root, 'typescript-language-server'),
  typescript: path.join(root, 'typescript'),
  pyright: path.join(root, 'pyright'),
};
const files = new Set([
  path.join(pkgs['typescript-language-server'], 'lib', 'cli.mjs'),
  path.join(pkgs.typescript, 'lib', 'tsserver.js'),
  path.join(pkgs.pyright, 'langserver.index.js'),
]);
const deps = (over: Partial<Parameters<typeof resolveBuiltinLaunch>[1]> = {}) => ({
  packageDir: (p: string) => {
    if (!pkgs[p]) throw new Error('not found');
    return pkgs[p];
  },
  execPath: '/electron',
  exists: (p: string) => files.has(p),
  ...over,
});

describe('built-in server table', () => {
  it('serves TS and JS from one tsserver, and Python from Pyright', () => {
    expect(builtinServerForLanguage('typescript')?.key).toBe('typescript');
    expect(builtinServerForLanguage('javascript')?.key).toBe('typescript');
    expect(builtinServerForLanguage('python')?.key).toBe('python');
    expect(builtinServerForLanguage('rust')).toBeUndefined();
    expect(builtinServerByKey('python')?.pkg).toBe('pyright');
    expect(builtinServerByKey('/bin/sh')).toBeUndefined();
    expect(new Set(BUILTIN_SERVERS.map((s) => s.key)).size).toBe(BUILTIN_SERVERS.length);
  });
});

describe('resolveBuiltinLaunch', () => {
  it('runs the TypeScript server on Electron’s Node with the bundled tsserver', () => {
    const res = resolveBuiltinLaunch(builtinServerByKey('typescript')!, deps());
    expect(res).toEqual({
      ok: true,
      launch: {
        command: '/electron',
        args: [path.join(pkgs['typescript-language-server'], 'lib', 'cli.mjs'), '--stdio'],
        env: { ELECTRON_RUN_AS_NODE: '1' },
        initializationOptions: {
          tsserver: { path: path.join(pkgs.typescript, 'lib') },
          preferences: { providePrefixAndSuffixTextForRename: false },
        },
      },
    });
  });

  it('runs Pyright without extra options', () => {
    const res = resolveBuiltinLaunch(builtinServerByKey('python')!, deps());
    expect(res.ok && res.launch.args).toEqual([path.join(pkgs.pyright, 'langserver.index.js'), '--stdio']);
    expect(res.ok && res.launch.initializationOptions).toEqual({});
  });

  it('reports a missing package instead of throwing', () => {
    const res = resolveBuiltinLaunch(builtinServerByKey('python')!, deps({ packageDir: () => {
      throw new Error('nope');
    } }));
    expect(res).toEqual({ ok: false, error: 'built-in python server is not installed (pyright)' });
  });

  it('refuses to start the TypeScript server without tsserver', () => {
    const res = resolveBuiltinLaunch(
      builtinServerByKey('typescript')!,
      deps({ exists: (p) => files.has(p) && !p.endsWith('tsserver.js') }),
    );
    expect(res.ok).toBe(false);
    expect(!res.ok && res.error).toMatch(/tsserver missing/);
  });
});

describe('packaged paths', () => {
  it('points into app.asar.unpacked', () => {
    expect(unpackedPath('C:\\Sunday\\resources\\app.asar\\node_modules\\pyright')).toBe(
      'C:\\Sunday\\resources\\app.asar.unpacked\\node_modules\\pyright',
    );
    expect(unpackedPath('/opt/Sunday/resources/app.asar/node_modules/pyright')).toBe(
      '/opt/Sunday/resources/app.asar.unpacked/node_modules/pyright',
    );
    // Dev checkouts are left alone.
    expect(unpackedPath('/home/me/sunday/node_modules/pyright')).toBe('/home/me/sunday/node_modules/pyright');
  });

  it('finds a package along the search paths', () => {
    const found = findPackageDir('pyright', () => ['/a/node_modules', root], (p) =>
      p === path.join(pkgs.pyright, 'package.json'),
    );
    expect(found).toBe(pkgs.pyright);
    expect(() => findPackageDir('missing', () => [root], () => false)).toThrow('package not found: missing');
  });
});
