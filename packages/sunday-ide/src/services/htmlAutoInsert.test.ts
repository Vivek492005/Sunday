import { describe, expect, it } from 'vitest';
import { autoInsertKind, positionAfter } from './htmlAutoInsert';

describe('HTML auto-insert', () => {
  it('asks to close a tag after > or /, and for quotes after =', () => {
    expect(autoInsertKind({ text: '>', rangeLength: 0 })).toBe('autoClose');
    expect(autoInsertKind({ text: '/', rangeLength: 0 })).toBe('autoClose');
    expect(autoInsertKind({ text: '=', rangeLength: 0 })).toBe('autoQuote');
  });

  it('ignores pastes, replacements and other characters', () => {
    expect(autoInsertKind({ text: '<div>', rangeLength: 0 })).toBeNull();
    expect(autoInsertKind({ text: '>', rangeLength: 3 })).toBeNull();
    expect(autoInsertKind({ text: 'v', rangeLength: 0 })).toBeNull();
  });

  it('puts the cursor right after the typed character', () => {
    expect(positionAfter({ range: { startLineNumber: 8, startColumn: 9 }, text: '>' })).toEqual({ lineNumber: 8, column: 10 });
  });
});
