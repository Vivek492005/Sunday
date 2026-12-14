import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { resourcesDir, copyTypeScriptLibs } = require('./after-pack.cjs') as {
  resourcesDir(o: { appOutDir: string; electronPlatformName: string; productFilename: string }): string;
  copyTypeScriptLibs(srcLib: string, destLib: string): number;
};

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'after-pack-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('after-pack: TypeScript lib files for the bundled tsserver', () => {
  it('finds resources inside the .app bundle on macOS and next to the exe elsewhere', () => {
    const o = { appOutDir: '/out', productFilename: 'Sunday' };
    expect(resourcesDir({ ...o, electronPlatformName: 'darwin' })).toBe(
      path.join('/out', 'Sunday.app', 'Contents', 'Resources'),
    );
    expect(resourcesDir({ ...o, electronPlatformName: 'win32' })).toBe(path.join('/out', 'resources'));
    expect(resourcesDir({ ...o, electronPlatformName: 'linux' })).toBe(path.join('/out', 'resources'));
  });

  it('copies every .d.ts next to the unpacked tsserver.js', () => {
    const src = tmp();
    const dest = tmp();
    writeFileSync(path.join(src, 'lib.es5.d.ts'), '');
    writeFileSync(path.join(src, 'lib.dom.d.ts'), '');
    writeFileSync(path.join(src, 'typescript.d.ts'), '');
    writeFileSync(path.join(src, 'tsserver.js'), '');
    writeFileSync(path.join(dest, 'tsserver.js'), '');
    expect(copyTypeScriptLibs(src, dest)).toBe(3);
    expect(readdirSync(dest).sort()).toEqual(['lib.dom.d.ts', 'lib.es5.d.ts', 'tsserver.js', 'typescript.d.ts']);
  });

  it('fails the build when the unpacked TypeScript is missing, instead of shipping a broken tsserver', () => {
    const src = tmp();
    writeFileSync(path.join(src, 'lib.es5.d.ts'), '');
    const dest = path.join(tmp(), 'missing');
    mkdirSync(dest);
    expect(() => copyTypeScriptLibs(src, dest)).toThrow(/unpacked TypeScript not found/);
  });

  it('fails when the source has no lib files', () => {
    const src = tmp();
    const dest = tmp();
    writeFileSync(path.join(dest, 'tsserver.js'), '');
    expect(() => copyTypeScriptLibs(src, dest)).toThrow(/no lib\.\*\.d\.ts/);
  });

  it('the installed TypeScript really has the lib files the hook copies', () => {
    const lib = path.dirname(require.resolve('typescript/lib/tsserver.js'));
    expect(readdirSync(lib).filter((f) => /^lib\..*\.d\.ts$/.test(f)).length).toBeGreaterThan(50);
  });
});
