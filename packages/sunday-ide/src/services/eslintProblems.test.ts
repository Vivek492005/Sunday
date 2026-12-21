import { describe, expect, it } from 'vitest';
import {
  disableNextLineComment,
  eslintStatusView,
  MARKER_ERROR,
  MARKER_WARNING,
  minimalEdit,
  problemForMarker,
  problemMarker,
  statusFromResult,
} from './eslintProblems';

describe('problemMarker', () => {
  it('maps severity, rule and the full range', () => {
    expect(problemMarker({ ruleId: 'no-var', severity: 2, message: 'Unexpected var.', line: 3, column: 1, endLine: 3, endColumn: 11 })).toEqual({
      severity: MARKER_ERROR,
      message: 'Unexpected var.',
      source: 'eslint',
      code: 'no-var',
      startLineNumber: 3,
      startColumn: 1,
      endLineNumber: 3,
      endColumn: 11,
    });
  });

  it('keeps a problem with no end (a parse error) at its point, with no rule', () => {
    const m = problemMarker({ ruleId: null, severity: 1, message: 'Parsing error', line: 2, column: 5 });
    expect(m).toMatchObject({ severity: MARKER_WARNING, startLineNumber: 2, startColumn: 5, endLineNumber: 2, endColumn: 5 });
    expect(m.code).toBeUndefined();
  });

  it('finds the problem behind a marker by place, message and rule', () => {
    const a = { ruleId: 'a', severity: 2 as const, message: 'm', line: 1, column: 1 };
    const b = { ruleId: 'b', severity: 2 as const, message: 'm', line: 1, column: 1 };
    expect(problemForMarker([a, b], problemMarker(b))).toBe(b);
    expect(problemForMarker([a, b], { ...problemMarker(b), code: { value: 'a' } })).toBe(a);
    expect(problemForMarker([a], { ...problemMarker(a), startColumn: 2 })).toBeUndefined();
  });
});

describe('disableNextLineComment', () => {
  it("keeps the line's indent", () => {
    expect(disableNextLineComment('    let a = 1;', 'prefer-const')).toBe('    // eslint-disable-next-line prefer-const');
    expect(disableNextLineComment('x()', 'no-undef')).toBe('// eslint-disable-next-line no-undef');
  });
});

describe('status', () => {
  it('follows the result', () => {
    expect(statusFromResult({ kind: 'linted', problems: [], version: '9.1.0' })).toEqual({ state: 'ok', version: '9.1.0' });
    expect(statusFromResult({ kind: 'needs-code', folder: '/p' })).toEqual({ state: 'needs-allow', folder: '/p' });
    expect(statusFromResult({ kind: 'error', error: 'boom' })).toEqual({ state: 'error', error: 'boom' });
    expect(statusFromResult({ kind: 'ignored' })).toEqual({ state: 'ignored' });
    expect(statusFromResult({ kind: 'none' })).toEqual({ state: 'none' });
  });

  it('shows the status bar item only when there is something to do', () => {
    expect(eslintStatusView({ state: 'needs-allow', folder: '/p' })?.label).toBe('ESLint: allow?');
    expect(eslintStatusView({ state: 'error', error: 'boom' })?.title).toContain('boom');
    expect(eslintStatusView({ state: 'ok', version: '9' })).toBeNull();
    expect(eslintStatusView({ state: 'ignored' })).toBeNull();
    expect(eslintStatusView({ state: 'none' })).toBeNull();
  });
});

describe('minimalEdit', () => {
  const apply = (before: string, after: string): string => {
    const e = minimalEdit(before, after);
    return e ? before.slice(0, e.start) + e.text + before.slice(e.end) : before;
  };

  it('changes only the middle', () => {
    // "let" and "const" share their last letter: only "le" becomes "cons".
    expect(minimalEdit('let a = 1;\nlet b;\n', 'const a = 1;\nlet b;\n')).toEqual({ start: 0, end: 2, text: 'cons' });
    expect(minimalEdit('x\nvar y = 2;\nz\n', 'x\nconst y = 2;\nz\n')).toEqual({ start: 2, end: 5, text: 'const' });
  });

  it('handles inserts, deletes, repeats and no change', () => {
    expect(minimalEdit('same', 'same')).toBeNull();
    for (const [a, b] of [
      ['aaa', 'aaaa'],
      ['aaaa', 'aa'],
      ['ab', 'abab'],
      ['', 'x'],
      ['x', ''],
      ['a;b;', 'a;b'],
    ]) {
      expect(apply(a, b)).toBe(b);
    }
  });
});
