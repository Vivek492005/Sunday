import { describe, expect, it } from 'vitest';
import { SECTIONS, SETTINGS_DEFS, isModified, searchSettings } from './settingDefs';
import { DEFAULT_SETTINGS } from '../../services/settingsService';

describe('SETTINGS_DEFS', () => {
  it('every setting has a default, and keys are unique', () => {
    const keys = SETTINGS_DEFS.map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const d of SETTINGS_DEFS) expect(DEFAULT_SETTINGS[d.key], d.key).not.toBeUndefined();
  });
  it('each default fits its control', () => {
    for (const d of SETTINGS_DEFS) {
      const v = DEFAULT_SETTINGS[d.key];
      if (d.control === 'select') expect(d.options?.map((o) => o.value), d.key).toContain(v);
      if (d.control === 'toggle') expect(typeof v, d.key).toBe('boolean');
      if (d.control === 'number') {
        expect(typeof v, d.key).toBe('number');
        expect(v as number, d.key).toBeGreaterThanOrEqual(d.min ?? -Infinity);
        expect(v as number, d.key).toBeLessThanOrEqual(d.max ?? Infinity);
      }
      if (d.control === 'text') expect(typeof v, d.key).toBe('string');
      expect(SECTIONS, d.key).toContain(d.section);
    }
  });
  it('no two settings share a label', () => {
    const labels = SETTINGS_DEFS.map((d) => d.label.toLowerCase());
    expect(new Set(labels).size).toBe(labels.length);
  });
  it('every section has settings, and every new editor setting is shown', () => {
    for (const s of SECTIONS) expect(SETTINGS_DEFS.some((d) => d.section === s), s).toBe(true);
    const shown = new Set(SETTINGS_DEFS.map((d) => d.key));
    const hiddenOnPurpose = new Set(['lspServers']);
    for (const k of Object.keys(DEFAULT_SETTINGS)) if (!hiddenOnPurpose.has(k)) expect(shown.has(k as never), k).toBe(true);
  });
});

describe('searchSettings', () => {
  it('finds by label, section, Sunday key and VS Code id', () => {
    expect(searchSettings(SETTINGS_DEFS, 'ligatures').map((d) => d.key)).toEqual(['editorFontLigatures']);
    expect(searchSettings(SETTINGS_DEFS, 'editor.formatOnSave').map((d) => d.key)).toEqual(['editorFormatOnSave']);
    expect(searchSettings(SETTINGS_DEFS, 'terminal').length).toBeGreaterThanOrEqual(6);
    expect(searchSettings(SETTINGS_DEFS, '   ')).toBe(SETTINGS_DEFS);
    expect(searchSettings(SETTINGS_DEFS, 'zzzz-no-such')).toEqual([]);
  });
});

describe('isModified', () => {
  it('compares values, not references', () => {
    expect(isModified(14, 13.5)).toBe(true);
    expect(isModified('on', 'on')).toBe(false);
    expect(isModified({}, {})).toBe(false);
  });
});
