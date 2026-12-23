import { describe, expect, it } from 'vitest';
import { emmetApplies, isJsxFile } from './emmetSupport';

describe('emmetApplies', () => {
  it('answers in HTML and the style sheets when the setting is on', () => {
    for (const lang of ['html', 'css', 'scss', 'less']) expect(emmetApplies(lang, `/p/a.${lang}`, true)).toBe(true);
  });

  it('answers in JavaScript and TypeScript only in JSX / TSX files', () => {
    expect(emmetApplies('javascript', '/p/App.jsx', true)).toBe(true);
    expect(emmetApplies('typescript', '/p/App.TSX', true)).toBe(true);
    expect(emmetApplies('javascript', '/p/util.js', true)).toBe(false);
    expect(emmetApplies('typescript', '/p/util.ts', true)).toBe(false);
  });

  it('never answers when the setting is off, or in other languages', () => {
    expect(emmetApplies('html', '/p/a.html', false)).toBe(false);
    expect(emmetApplies('typescript', '/p/App.tsx', false)).toBe(false);
    expect(emmetApplies('markdown', '/p/a.md', true)).toBe(false);
    expect(emmetApplies('python', '/p/a.py', true)).toBe(false);
  });

  it('knows JSX files by extension', () => {
    expect(isJsxFile('a.jsx')).toBe(true);
    expect(isJsxFile('a.tsx')).toBe(true);
    expect(isJsxFile('a.ts')).toBe(false);
    expect(isJsxFile('jsx/a.js')).toBe(false);
  });
});
