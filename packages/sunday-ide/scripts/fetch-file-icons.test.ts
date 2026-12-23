import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error -- plain .mjs build script without type declarations
import { ICONS_DIR, ICONS_SHA256, ICONS_URL, ICONS_VERSION, installArchive, isCurrent, slimManifest, verifySha256 } from './fetch-file-icons.mjs';

const tmp = mkdtempSync(path.join(tmpdir(), 'sunday-icons-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('fetch-file-icons', () => {
  it("pins the npm registry's tarball of the Material Icon Theme", () => {
    expect(ICONS_URL).toBe(`https://registry.npmjs.org/material-icon-theme/-/material-icon-theme-${ICONS_VERSION}.tgz`);
    expect(ICONS_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects bytes that do not match the pinned checksum, and keeps the old copy', () => {
    expect(() => verifySha256(Buffer.from('not the icons'))).toThrow(/checksum mismatch/);
    const dir = path.join(tmp, 'keep');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'marker'), 'old');
    expect(() => installArchive(Buffer.from('tampered'), dir)).toThrow(/checksum mismatch/);
    expect(readFileSync(path.join(dir, 'marker'), 'utf8')).toBe('old');
  });

  it('keeps only icons the package has, with plain file names, and every entry that uses them', () => {
    const manifest = {
      iconDefinitions: {
        ts: { iconPath: './../icons/typescript.svg' },
        gone: { iconPath: './../icons/gone.svg' },
        odd: { iconPath: './../icons/../../x.svg' },
        file: { iconPath: './../icons/file.svg' },
      },
      file: 'file',
      folder: 'gone',
      fileExtensions: { ts: 'ts', old: 'gone', x: 'odd' },
      fileNames: {},
      light: { fileExtensions: { ts: 'ts', old: 'gone' } },
    };
    const slim = slimManifest(manifest, ['typescript.svg', 'file.svg', 'x.svg']);
    expect(slim.icons).toEqual({ ts: 'typescript.svg', file: 'file.svg', odd: 'x.svg' });
    expect(slim.file).toBe('file');
    expect(slim.folder).toBeUndefined();
    expect(slim.fileExtensions).toEqual({ ts: 'ts', x: 'odd' });
    expect(slim.fileNames).toBeUndefined();
    expect(slim.light).toEqual({ fileExtensions: { ts: 'ts' } });
  });

  it('is not current without the stamp, the map or the licence', () => {
    const dir = path.join(tmp, 'partial');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, '.sunday-version'), `${ICONS_VERSION} ${ICONS_SHA256}\n`);
    expect(isCurrent(dir)).toBe(false);
    writeFileSync(path.join(dir, 'map.json'), '{}');
    expect(isCurrent(dir)).toBe(false);
    writeFileSync(path.join(dir, 'LICENSE'), 'MIT');
    expect(isCurrent(dir)).toBe(true);
    writeFileSync(path.join(dir, '.sunday-version'), `0.0.1 ${ICONS_SHA256}\n`);
    expect(isCurrent(dir)).toBe(false);
  });

  it('the copy fetched before the tests is the pinned one', () => {
    expect(isCurrent(ICONS_DIR)).toBe(true);
  });
});
