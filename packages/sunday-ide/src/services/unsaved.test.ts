import { describe, expect, it } from 'vitest';
import { autoSaveOnSettingChange, hasUnsavedModels, type TrackedModel } from './unsaved';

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

describe('autoSaveOnSettingChange', () => {
  it('turned on with unsaved edits, saves them after the delay', () => {
    expect(autoSaveOnSettingChange(false, true, true)).toBe('schedule');
  });

  it('turned on with nothing unsaved, does nothing', () => {
    expect(autoSaveOnSettingChange(false, true, false)).toBe('none');
  });

  it('turned off, drops a save that has not happened yet', () => {
    expect(autoSaveOnSettingChange(true, false, true)).toBe('cancel');
    expect(autoSaveOnSettingChange(true, false, false)).toBe('cancel');
  });

  it('another setting changed (Auto Save as it was), leaves the timer alone', () => {
    expect(autoSaveOnSettingChange(true, true, true)).toBe('none');
    expect(autoSaveOnSettingChange(false, false, true)).toBe('none');
  });
});
