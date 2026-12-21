import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { badgeForFile, baseName, knownLanguageIds, languageForFile } from './languageMap';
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
    expect(languageForFile('C:\\proj\\.env.local')).toBe('ini');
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
      'Makefile': 'makefile', 'Dockerfile.dev': 'dockerfile', '.env.local': 'ini', 'main.tf': 'hcl', 'a.proto': 'proto',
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
});

describe('baseName', () => {
  it('handles posix and windows separators', () => {
    expect(baseName('/a/b/c.ts')).toBe('c.ts');
    expect(baseName('C:\\a\\b.ts')).toBe('b.ts');
  });
});
