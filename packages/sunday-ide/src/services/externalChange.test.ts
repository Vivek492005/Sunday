import { describe, expect, it } from 'vitest';
import { decideReload, samePath } from './externalChange';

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
