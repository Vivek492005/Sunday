import { describe, expect, it } from 'vitest';
import { fixEdit, lintProblems, type MarkdownlintError } from './markdownLintCore';

const err = (o: Partial<MarkdownlintError> & Pick<MarkdownlintError, 'lineNumber' | 'ruleNames'>): MarkdownlintError => ({
  ruleDescription: 'desc',
  ruleInformation: null,
  errorDetail: null,
  errorContext: null,
  errorRange: null,
  fixInfo: null,
  ...o,
});
const LINES = ['#Title', '', 'Some text   ', '', '* a', '+ b'];

describe('lintProblems', () => {
  it('turns results into problems in line order, keeping their place in the list', () => {
    const results = [
      err({ lineNumber: 3, ruleNames: ['MD009', 'no-trailing-spaces'], ruleDescription: 'Trailing spaces', errorDetail: 'Expected: 0 or 2; Actual: 3', errorRange: [10, 3], fixInfo: { editColumn: 10, deleteCount: 3 }, ruleInformation: 'https://x/md009.md' }),
      err({ lineNumber: 1, ruleNames: ['MD041', 'first-line-heading', 'first-line-h1'], ruleDescription: 'First line should be a top-level heading' }),
    ];
    const p = lintProblems(results, LINES);
    expect(p.map((x) => [x.code, x.index])).toEqual([
      ['MD041', 1],
      ['MD009', 0],
    ]);
    expect(p[1]).toMatchObject({
      startLineNumber: 3,
      startColumn: 10,
      endColumn: 13,
      message: 'MD009/no-trailing-spaces: Trailing spaces [Expected: 0 or 2; Actual: 3]',
      link: 'https://x/md009.md',
      fixable: true,
    });
    // No range: the whole line; only the first two rule names in the message.
    expect(p[0]).toMatchObject({ startColumn: 1, endColumn: 7, message: 'MD041/first-line-heading: First line should be a top-level heading', fixable: false });
  });

  it('keeps a line number inside the file, and an empty line at least one column wide', () => {
    const p = lintProblems([err({ lineNumber: 99, ruleNames: ['MD047'] }), err({ lineNumber: 2, ruleNames: ['MD012'] })], LINES);
    expect(p.map((x) => [x.startLineNumber, x.startColumn, x.endColumn])).toEqual([
      [2, 1, 2],
      [6, 1, 4],
    ]);
  });
});

describe('fixEdit', () => {
  it('inserts, replaces and deletes on the line', () => {
    expect(fixEdit(err({ lineNumber: 1, ruleNames: ['MD018'], fixInfo: { editColumn: 2, insertText: ' ' } }), LINES, '\n')).toEqual({ startLineNumber: 1, startColumn: 2, endLineNumber: 1, endColumn: 2, text: ' ' });
    expect(fixEdit(err({ lineNumber: 6, ruleNames: ['MD004'], fixInfo: { editColumn: 1, deleteCount: 1, insertText: '*' } }), LINES, '\n')).toEqual({ startLineNumber: 6, startColumn: 1, endLineNumber: 6, endColumn: 2, text: '*' });
    expect(fixEdit(err({ lineNumber: 3, ruleNames: ['MD009'], fixInfo: { editColumn: 10, deleteCount: 3 } }), LINES, '\n')).toEqual({ startLineNumber: 3, startColumn: 10, endLineNumber: 3, endColumn: 13, text: '' });
  });

  it("uses the fix's own line, and the file's line ending in inserted text", () => {
    expect(fixEdit(err({ lineNumber: 5, ruleNames: ['MD032'], fixInfo: { lineNumber: 6, insertText: '\n' } }), LINES, '\r\n')).toEqual({ startLineNumber: 6, startColumn: 1, endLineNumber: 6, endColumn: 1, text: '\r\n' });
  });

  it('removes a whole line (deleteCount -1), including the last and the only line', () => {
    expect(fixEdit(err({ lineNumber: 2, ruleNames: ['MD012'], fixInfo: { deleteCount: -1 } }), LINES, '\n')).toEqual({ startLineNumber: 2, startColumn: 1, endLineNumber: 3, endColumn: 1, text: '' });
    expect(fixEdit(err({ lineNumber: 6, ruleNames: ['MD012'], fixInfo: { deleteCount: -1 } }), LINES, '\n')).toEqual({ startLineNumber: 5, startColumn: 4, endLineNumber: 6, endColumn: 4, text: '' });
    expect(fixEdit(err({ lineNumber: 1, ruleNames: ['MD012'], fixInfo: { deleteCount: -1 } }), ['only'], '\n')).toEqual({ startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 5, text: '' });
  });

  it('clamps columns to the line, and gives nothing without a fix or outside the file', () => {
    expect(fixEdit(err({ lineNumber: 1, ruleNames: ['X'], fixInfo: { editColumn: 50, deleteCount: 9 } }), LINES, '\n')).toMatchObject({ startColumn: 7, endColumn: 7 });
    expect(fixEdit(err({ lineNumber: 1, ruleNames: ['MD041'] }), LINES, '\n')).toBeNull();
    expect(fixEdit(err({ lineNumber: 40, ruleNames: ['X'], fixInfo: { insertText: 'a' } }), LINES, '\n')).toBeNull();
  });
});
