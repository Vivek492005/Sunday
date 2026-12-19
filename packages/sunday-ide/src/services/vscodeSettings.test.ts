import { describe, expect, it } from 'vitest';
import { editorOptionsFor, parseRulers } from './editorOptions';
import { saveEdits } from './saveParticipants';
import { globToRegExp, isExcluded, parseExcludes } from './globExclude';
import { DEFAULT_SETTINGS } from './settingsService';

describe('editorOptionsFor', () => {
  it('maps the defaults to what Sunday looked like before (no visual change)', () => {
    const o = editorOptionsFor(DEFAULT_SETTINGS);
    expect(o).toMatchObject({
      fontSize: 13.5, lineNumbers: 'on', cursorStyle: 'line', cursorBlinking: 'smooth',
      stickyScroll: { enabled: true }, bracketPairColorization: { enabled: true },
      formatOnPaste: true, smoothScrolling: true, scrollBeyondLastLine: false, rulers: [],
      acceptSuggestionOnEnter: 'on', wordWrap: 'off', minimap: { enabled: true },
    });
  });
  it('passes each setting through', () => {
    const o = editorOptionsFor({
      ...DEFAULT_SETTINGS, editorLineNumbers: 'relative', editorRenderWhitespace: 'all', editorCursorStyle: 'block',
      editorRulers: '120, 80, 80', editorQuickSuggestions: false, editorLineHeight: 22, editorFontLigatures: true,
    });
    expect(o).toMatchObject({ lineNumbers: 'relative', renderWhitespace: 'all', cursorStyle: 'block', rulers: [80, 120], quickSuggestions: false, lineHeight: 22, fontLigatures: true });
  });
  it('parseRulers drops what is not a column', () => {
    expect(parseRulers('80 x -3 0 100.5 600 120')).toEqual([80, 120]);
    expect(parseRulers('')).toEqual([]);
  });
});

describe('saveEdits', () => {
  const opts = { trimTrailingWhitespace: true, insertFinalNewline: true, languageId: 'typescript', eol: '\n' };
  it('trims trailing spaces and tabs on each line', () => {
    expect(saveEdits(['a  ', 'b\t', 'c', ''], { ...opts, insertFinalNewline: false })).toEqual([
      { startLineNumber: 1, startColumn: 2, endLineNumber: 1, endColumn: 4, text: '' },
      { startLineNumber: 2, startColumn: 2, endLineNumber: 2, endColumn: 3, text: '' },
    ]);
  });
  it('adds a final newline once, merged with the last line trim', () => {
    expect(saveEdits(['a', 'b'], { ...opts, trimTrailingWhitespace: false })).toEqual([
      { startLineNumber: 2, startColumn: 2, endLineNumber: 2, endColumn: 2, text: '\n' },
    ]);
    expect(saveEdits(['a', 'b  '], opts)).toEqual([
      { startLineNumber: 2, startColumn: 2, endLineNumber: 2, endColumn: 4, text: '\n' },
    ]);
    expect(saveEdits(['a', ''], opts)).toEqual([]);
    expect(saveEdits([''], opts)).toEqual([]);
  });
  it('keeps Markdown trailing spaces (a line break) and does nothing when both are off', () => {
    expect(saveEdits(['line  ', 'next'], { ...opts, languageId: 'markdown', insertFinalNewline: false })).toEqual([]);
    expect(saveEdits(['a  '], { ...opts, trimTrailingWhitespace: false, insertFinalNewline: false })).toEqual([]);
  });
});

describe('files.exclude globs', () => {
  it('matches like VS Code', () => {
    expect(globToRegExp('**/.git').test('.git')).toBe(true);
    expect(globToRegExp('**/.git').test('sub/deep/.git')).toBe(true);
    expect(globToRegExp('**/.git').test('.github')).toBe(false);
    expect(globToRegExp('node_modules').test('node_modules')).toBe(true);
    expect(globToRegExp('node_modules').test('pkg/node_modules')).toBe(false);
    expect(globToRegExp('**/*.{log,tmp}').test('a/b/x.log')).toBe(true);
    expect(globToRegExp('**/*.{log,tmp}').test('x.txt')).toBe(false);
    expect(globToRegExp('build/**').test('build/out/a.js')).toBe(true);
    expect(globToRegExp('?.js').test('a.js')).toBe(true);
  });
  it('isExcluded works on Windows and POSIX paths relative to the folder', () => {
    const g = parseExcludes('**/.git, **/Thumbs.db\n dist/ ');
    expect(isExcluded('C:\\proj', 'C:\\proj\\.git', g)).toBe(true);
    expect(isExcluded('C:\\proj', 'c:\\PROJ\\src\\thumbs.db', g)).toBe(true);
    expect(isExcluded('/home/u/p', '/home/u/p/dist', g)).toBe(true);
    expect(isExcluded('/home/u/p', '/home/u/p/src/dist', g)).toBe(false);
    expect(isExcluded('/home/u/p', '/home/u/p/src/app.ts', g)).toBe(false);
    expect(isExcluded('/x', '/x/.git', [])).toBe(false);
  });
});
