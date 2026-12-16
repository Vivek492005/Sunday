import { describe, expect, it } from 'vitest';
import { sameFilePath, shouldFocusAfterReveal, STALE_REVEAL_MS } from './revealFocus';

describe('shouldFocusAfterReveal', () => {
  it('follows a fresh reveal even from a text field (quick pick, search box)', () => {
    expect(shouldFocusAfterReveal({ ageMs: 50, activeIsEditable: true, activeInsideEditor: false })).toBe(true);
  });
  it('does not pull the keyboard out of a text field for a late reveal', () => {
    expect(shouldFocusAfterReveal({ ageMs: STALE_REVEAL_MS + 1, activeIsEditable: true, activeInsideEditor: false })).toBe(false);
  });
  it('focuses a late reveal when nothing is being typed into', () => {
    expect(shouldFocusAfterReveal({ ageMs: 5000, activeIsEditable: false, activeInsideEditor: false })).toBe(true);
  });
  it('focuses when the keyboard is already in the editor', () => {
    expect(shouldFocusAfterReveal({ ageMs: 5000, activeIsEditable: true, activeInsideEditor: true })).toBe(true);
  });
});

describe('sameFilePath', () => {
  it('ignores slash direction and case', () => {
    expect(sameFilePath('C:\\Work\\src\\a.ts', 'c:/work/src/a.ts')).toBe(true);
  });
  it('tells different files apart', () => {
    expect(sameFilePath('/w/a.ts', '/w/b.ts')).toBe(false);
  });
});
