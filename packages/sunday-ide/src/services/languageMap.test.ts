import { afterEach, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { badgeForFile, baseName, knownLanguageIds, languageForFile, setExtensionFileLanguages } from './languageMap';
import { fileLanguageTables } from './extensionLanguages';
import { EXTRA_LANGUAGE_IDS } from './extraLanguageIds';

describe('languageForFile', () => {
  it('maps common extensions', () => {
    expect(languageForFile('app.ts')).toBe('typescript');
    expect(languageForFile('App.TSX')).toBe('typescript');
    expect(languageForFile('index.js')).toBe('javascript');
    expect(languageForFile('styles.css')).toBe('css');
    expect(languageForFile('README.md')).toBe('markdown');
    expect(languageForFile('main.py')).toBe('python');
  });

  it('maps special filenames', () => {
    expect(languageForFile('Dockerfile')).toBe('dockerfile');
    // Callers pass full paths: only the file name decides.
    expect(languageForFile('C:\\proj\\Dockerfile')).toBe('dockerfile');
    expect(languageForFile('/home/me/app/Makefile')).toBe('makefile');
    expect(languageForFile('C:\\proj\\.env.local')).toBe('dotenv');
    expect(languageForFile('/proj/.env')).toBe('dotenv');
    expect(languageForFile('/proj/prod.env')).toBe('dotenv');
    expect(languageForFile('/proj/data/sales.csv')).toBe('csv');
    expect(languageForFile('/proj/data/sales.tsv')).toBe('tsv');
    expect(languageForFile('/work/my.app/README')).toBe('plaintext');
    expect(languageForFile('/work/v1.2/src/main.py')).toBe('python');
  });

  it('falls back to plaintext', () => {
    expect(languageForFile('LICENSE')).toBe('plaintext');
    expect(languageForFile('data.xyz')).toBe('plaintext');
  });
});

describe('major languages', () => {
  it('maps front-end and back-end files to their languages', () => {
    const cases: Record<string, string> = {
      'index.html': 'html', 'a.css': 'css', 'a.scss': 'scss', 'a.less': 'less', 'App.jsx': 'javascript', 'App.tsx': 'typescript',
      'App.vue': 'vue', 'App.svelte': 'svelte', 'q.graphql': 'graphql', 'main.c': 'c', 'a.h': 'c', 'main.cpp': 'cpp', 'a.hpp': 'cpp',
      'Main.java': 'java', 'main.kt': 'kotlin', 'Program.cs': 'csharp', 'main.go': 'go', 'main.rs': 'rust', 'a.rb': 'ruby',
      'index.php': 'php', 'a.swift': 'swift', 'a.scala': 'scala', 'a.dart': 'dart', 'a.lua': 'lua', 'a.r': 'r', 'a.pl': 'perl',
      'a.ex': 'elixir', 'a.ps1': 'powershell', 'run.bat': 'bat', 'a.sql': 'sql', 'a.yml': 'yaml', 'Cargo.toml': 'toml',
      'Makefile': 'makefile', 'Dockerfile.dev': 'dockerfile', '.env.local': 'dotenv', 'main.tf': 'hcl', 'a.proto': 'proto',
    };
    for (const [file, lang] of Object.entries(cases)) expect([file, languageForFile(file)]).toEqual([file, lang]);
  });

  it('only returns ids Monaco or Sunday registers, so every mapped file gets highlighting', () => {
    // monaco-editor's exports map hides package.json: find the package from its entry point.
    const entry = createRequire(import.meta.url).resolve('monaco-editor');
    const defs = join(dirname(entry), '..', '..', 'esm', 'vs', 'languages', 'definitions');
    const monacoIds = new Set(['json', 'plaintext', ...EXTRA_LANGUAGE_IDS]);
    for (const d of readdirSync(defs, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      for (const m of readFileSync(join(defs, d.name, 'register.js'), 'utf8').matchAll(/id: "([^"]+)"/g)) monacoIds.add(m[1]);
    }
    expect(knownLanguageIds().filter((id) => !monacoIds.has(id))).toEqual([]);
  });
});

describe('badgeForFile', () => {
  it('returns short badges', () => {
    expect(badgeForFile('app.ts')).toBe('TS');
    expect(badgeForFile('pkg.json')).toBe('{}');
    expect(badgeForFile('index.html')).toBe('<>');
  });

  it("gives every built-in server's language its own badge, not the unknown-file dots", () => {
    expect(badgeForFile('page.astro')).toBe('AST');
    expect(badgeForFile('post.mdx')).toBe('MDX');
    expect(badgeForFile('schema.prisma')).toBe('PRI');
    expect(badgeForFile('run.sh')).toBe('SH');
    expect(badgeForFile('notes.txt')).toBe('···');
  });

  it('opens .http and .rest files as REST Client requests', () => {
    expect(languageForFile('api.http')).toBe('http');
    expect(languageForFile('api.rest')).toBe('http');
    expect(badgeForFile('api.http')).toBe('HTTP');
  });
});

describe('baseName', () => {
  it('handles posix and windows separators', () => {
    expect(baseName('/a/b/c.ts')).toBe('c.ts');
    expect(baseName('C:\\a\\b.ts')).toBe('b.ts');
  });
});

describe('languages from extensions', () => {
  afterEach(() => setExtensionFileLanguages(null));

  it('opens files an extension claims in its language, and Sunday keeps its own', () => {
    setExtensionFileLanguages(
      fileLanguageTables([
        { id: 'nim', extensions: ['.nim'], filenames: ['Nakefile', 'nim.cfg'] },
        // An extension cannot take over a file Sunday already knows.
        { id: 'not-python', extensions: ['.py', '.txt'], filenames: ['Dockerfile'] },
      ]),
    );
    expect(languageForFile('C:\\proj\\src\\main.nim')).toBe('nim');
    expect(languageForFile('/proj/Nakefile')).toBe('nim');
    expect(languageForFile('/proj/nim.cfg')).toBe('ini'); // .cfg is already Sunday's
    expect(languageForFile('/proj/app.py')).toBe('python');
    expect(languageForFile('/proj/Dockerfile')).toBe('dockerfile');
    expect(languageForFile('/proj/notes.unknown')).toBe('plaintext');
  });

  it('forgets the claims when the extensions go away', () => {
    setExtensionFileLanguages(fileLanguageTables([{ id: 'nim', extensions: ['.nim'], filenames: [] }]));
    setExtensionFileLanguages(null);
    expect(languageForFile('a.nim')).toBe('plaintext');
  });
});
