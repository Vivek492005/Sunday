import { describe, expect, it } from 'vitest';
import { hasUnsavedModels, type TrackedModel } from './unsaved';

const tracked = (text: string, saved: string, disposed = false): TrackedModel => ({
  model: { isDisposed: () => disposed, getValue: () => text },
  savedContent: saved,
});

describe('hasUnsavedModels', () => {
  it('is false when every file matches what is on disk', () => {
    expect(hasUnsavedModels(new Map())).toBe(false);
    expect(hasUnsavedModels(new Map([['a', tracked('x', 'x')], ['b', tracked('', '')]]))).toBe(false);
  });

  it('is true when any file has edits', () => {
    expect(hasUnsavedModels(new Map([['a', tracked('x', 'x')], ['b', tracked('y2', 'y')]]))).toBe(true);
  });

  it('ignores disposed models (closed tabs)', () => {
    expect(hasUnsavedModels(new Map([['a', tracked('edited', 'old', true)]]))).toBe(false);
  });
});
