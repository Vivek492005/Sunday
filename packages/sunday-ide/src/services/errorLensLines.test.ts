import { describe, expect, it } from 'vitest';
import { lensLines, lensText, MAX_LENS_CHARS, SEVERITY_ERROR, SEVERITY_INFO, SEVERITY_WARNING } from './errorLensLines';

const m = (line: number, severity: number, message: string, startColumn = 1) => ({ startLineNumber: line, startColumn, severity, message });

describe('lensLines', () => {
  it('shows each line\'s most severe problem, in line order, and never hints', () => {
    expect(
      lensLines([
        m(7, SEVERITY_WARNING, "'x' is declared but never used."),
        m(2, SEVERITY_INFO, 'Unknown word: "teh"'),
        m(2, SEVERITY_ERROR, "Type 'string' is not assignable to type 'number'.", 12),
        m(9, 1, 'a hint'),
      ]),
    ).toEqual([
      { line: 2, severity: 'error', text: "Type 'string' is not assignable to type 'number'. (+1 more)" },
      { line: 7, severity: 'warning', text: "'x' is declared but never used." },
    ]);
  });

  it('picks the first of equally severe problems, and counts one message from two tools once', () => {
    expect(lensLines([m(3, SEVERITY_ERROR, 'second', 9), m(3, SEVERITY_ERROR, 'first', 2)])).toEqual([{ line: 3, severity: 'error', text: 'first (+1 more)' }]);
    expect(lensLines([m(4, SEVERITY_WARNING, 'same'), m(4, SEVERITY_WARNING, 'same', 5)])).toEqual([{ line: 4, severity: 'warning', text: 'same' }]);
  });

  it('skips problems with no text', () => {
    expect(lensLines([m(1, SEVERITY_ERROR, '  \n ')])).toEqual([]);
  });
});

describe('lensText', () => {
  it('shows the first line only, shortened with an ellipsis', () => {
    expect(lensText('\nfirst line\nsecond line')).toBe('first line');
    const long = 'x'.repeat(MAX_LENS_CHARS + 20);
    expect(lensText(long)).toHaveLength(MAX_LENS_CHARS);
    expect(lensText(long).endsWith('…')).toBe(true);
  });
});

describe('what the lens leaves out', () => {
  it('spelling problems keep their squiggle only', () => {
    expect(lensLines([{ ...m(5, SEVERITY_INFO, 'Unknown word "teh"'), owner: 'spell' }, m(6, SEVERITY_INFO, 'An info')])).toEqual([
      { line: 6, severity: 'info', text: 'An info' },
    ]);
  });
});
