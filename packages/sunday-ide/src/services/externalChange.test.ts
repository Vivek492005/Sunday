import { describe, expect, it } from 'vitest';
import { decideReload, samePath, saveConflict } from './externalChange';

describe('decideReload', () => {
  it('reloads a clean file whose disk copy changed', () => {
    expect(decideReload('old', 'old', 'new')).toBe('reload');
  });
  it('keeps unsaved edits', () => {
    expect(decideReload('mine', 'old', 'new')).toBe('keep-unsaved');
  });
  it('does nothing when disk matches (our own save)', () => {
    expect(decideReload('same', 'same', 'same')).toBe('none');
  });
});

describe('samePath', () => {
  it('ignores case and slash style on Windows paths', () => {
    expect(samePath('C:\\W\\src\\a.ts', 'c:/w/src/a.ts')).toBe(true);
  });
  it('is case-sensitive on POSIX paths', () => {
    expect(samePath('/w/A.ts', '/w/a.ts')).toBe(false);
    expect(samePath('/w/a.ts', '/w/a.ts')).toBe(true);
  });
});

describe('saveConflict', () => {
  it('is a conflict only when the disk has text that is neither the saved nor the new version', () => {
    expect(saveConflict('mine', 'saved', 'saved')).toBe(false); // nobody else wrote
    expect(saveConflict('mine', 'saved', 'mine')).toBe(false); // already on disk
    expect(saveConflict('mine', 'saved', 'theirs')).toBe(true);
    expect(saveConflict('mine', 'saved', null)).toBe(false); // deleted: nothing to lose
  });
});
