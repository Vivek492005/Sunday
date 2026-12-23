import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  extensionCandidates,
  fileIconId,
  folderIconId,
  iconUrl,
  loadMaterialIcons,
  resetMaterialIconsForTests,
  type IconThemeMap,
} from './fileIconTheme';

const MAP: IconThemeMap = {
  icons: { file: 'file.svg', folder: 'folder.svg', 'folder-open': 'folder-open.svg', root: 'root.svg', 'root-open': 'root-open.svg', ts: 'ts.svg', 'test-ts': 'test-ts.svg', npm: 'npm.svg', md: 'md.svg', toml: 'toml.svg', toml_light: 'toml_light.svg', src: 'src.svg', 'src-open': 'src-open.svg' },
  file: 'file',
  folder: 'folder',
  folderExpanded: 'folder-open',
  rootFolder: 'root',
  rootFolderExpanded: 'root-open',
  fileNames: { 'package.json': 'npm' },
  fileExtensions: { ts: 'ts', 'test.ts': 'test-ts', toml: 'toml' },
  languageIds: { markdown: 'md' },
  folderNames: { src: 'src' },
  folderNamesExpanded: { src: 'src-open' },
  light: { fileExtensions: { toml: 'toml_light' } },
};

describe('file icons, by VS Code icon theme rules', () => {
  it('lists the extensions of a name, longest first', () => {
    expect(extensionCandidates('a.test.ts')).toEqual(['test.ts', 'ts']);
    expect(extensionCandidates('.eslintrc.json')).toEqual(['eslintrc.json', 'json']);
    expect(extensionCandidates('Makefile')).toEqual([]);
  });

  it('the exact name wins, then the longest extension, then the language, then the default', () => {
    expect(fileIconId(MAP, 'package.json', 'json', 'dark')).toBe('npm');
    expect(fileIconId(MAP, 'Package.JSON', 'json', 'dark')).toBe('npm');
    expect(fileIconId(MAP, 'app.test.ts', 'typescript', 'dark')).toBe('test-ts');
    expect(fileIconId(MAP, 'app.ts', 'typescript', 'dark')).toBe('ts');
    expect(fileIconId(MAP, 'APP.TS', undefined, 'dark')).toBe('ts');
    expect(fileIconId(MAP, 'notes', 'markdown', 'dark')).toBe('md');
    expect(fileIconId(MAP, 'notes.xyz', undefined, 'dark')).toBe('file');
  });

  it("a light theme's own icon wins only in a light theme", () => {
    expect(fileIconId(MAP, 'Cargo.toml', undefined, 'light')).toBe('toml_light');
    expect(fileIconId(MAP, 'Cargo.toml', undefined, 'dark')).toBe('toml');
    expect(fileIconId(MAP, 'a.ts', undefined, 'light')).toBe('ts');
  });

  it('folders: their own icon open and closed, else the plain or root folder', () => {
    expect(folderIconId(MAP, 'src', false, false, 'dark')).toBe('src');
    expect(folderIconId(MAP, 'SRC', true, false, 'dark')).toBe('src-open');
    expect(folderIconId(MAP, 'docs', false, false, 'dark')).toBe('folder');
    expect(folderIconId(MAP, 'docs', true, false, 'dark')).toBe('folder-open');
    expect(folderIconId(MAP, 'my-project', false, true, 'dark')).toBe('root');
    expect(folderIconId(MAP, 'my-project', true, true, 'dark')).toBe('root-open');
  });

  it('gives a URL only for an icon file the map has, under the icons folder', () => {
    expect(iconUrl(MAP, 'ts')).toBe('./file-icons/material/icons/ts.svg');
    expect(iconUrl(MAP, 'missing')).toBeNull();
    expect(iconUrl(MAP, null)).toBeNull();
    expect(iconUrl({ icons: { bad: '../../secret.svg' } }, 'bad')).toBeNull();
  });

  it('loads the map once, and gives null (badges stay) when it cannot', async () => {
    resetMaterialIconsForTests();
    const ok = vi.fn(async () => new Response(JSON.stringify(MAP)));
    expect(await loadMaterialIcons(ok as unknown as typeof fetch)).toEqual(MAP);
    expect(await loadMaterialIcons(ok as unknown as typeof fetch)).toEqual(MAP);
    expect(ok).toHaveBeenCalledTimes(1);
    resetMaterialIconsForTests();
    expect(await loadMaterialIcons((async () => new Response('', { status: 404 })) as unknown as typeof fetch)).toBeNull();
    resetMaterialIconsForTests();
    expect(await loadMaterialIcons((async () => { throw new Error('offline'); }) as unknown as typeof fetch)).toBeNull();
    resetMaterialIconsForTests();
  });
});

describe('the Material icons fetched before the tests', () => {
  const dir = fileURLToPath(new URL('../../public/file-icons/material', import.meta.url));
  const map = JSON.parse(readFileSync(path.join(dir, 'map.json'), 'utf8')) as IconThemeMap;

  it('every icon the map names is there, with the MIT licence', () => {
    const files = new Set(Object.values(map.icons));
    expect(files.size).toBeGreaterThan(1000);
    for (const f of files) expect(existsSync(path.join(dir, 'icons', f)), f).toBe(true);
    expect(readFileSync(path.join(dir, 'LICENSE'), 'utf8')).toMatch(/MIT License[\s\S]*Material Extensions/);
  });

  it('gives common files and folders their own icons', () => {
    expect(fileIconId(map, 'package.json', 'json', 'dark')).toBe('nodejs');
    expect(fileIconId(map, '.gitignore', undefined, 'dark')).toBe('git');
    expect(fileIconId(map, 'Dockerfile', 'dockerfile', 'dark')).toBe('docker');
    expect(fileIconId(map, 'app.spec.ts', 'typescript', 'dark')).toBe('test-ts');
    expect(fileIconId(map, 'index.d.ts', 'typescript', 'dark')).toBe('typescript-def');
    expect(fileIconId(map, 'main.py', 'python', 'dark')).toBe('python');
    expect(fileIconId(map, 'lib.rs', 'rust', 'dark')).toBe('rust');
    expect(folderIconId(map, 'src', false, false, 'dark')).toBe('folder-src');
    expect(folderIconId(map, 'node_modules', false, false, 'dark')).toBe('folder-node');
    expect(folderIconId(map, 'anything', true, true, 'dark')).toBe('folder-root-open');
  });
});
