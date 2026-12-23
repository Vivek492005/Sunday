import { describe, expect, it } from 'vitest';
import type * as Monaco from 'monaco-editor';
import { registerExtraLanguages } from './extraLanguages';
import { EXTRA_LANGUAGE_IDS } from './extraLanguageIds';

describe('registerExtraLanguages', () => {
  it('registers exactly the ids languageMap may hand out, each with its own file names', () => {
    const registered: Monaco.languages.ILanguageExtensionPoint[] = [];
    const tokenizers: string[] = [];
    const fake = {
      languages: {
        register: (l: Monaco.languages.ILanguageExtensionPoint) => registered.push(l),
        onLanguage: () => ({ dispose() {} }),
        setMonarchTokensProvider: (id: string) => tokenizers.push(id),
        setLanguageConfiguration: () => ({ dispose() {} }),
      },
    } as unknown as typeof Monaco;
    registerExtraLanguages(fake);
    expect(registered.map((l) => l.id).sort()).toEqual([...EXTRA_LANGUAGE_IDS].sort());
    // .env files are coloured by Sunday's own tokenizer, not shown as plain ini.
    expect(tokenizers).toContain('dotenv');
    expect(registered.find((l) => l.id === 'dotenv')?.filenames).toEqual(['.env']);
    expect(registered.find((l) => l.id === 'csv')?.extensions).toEqual(['.csv']);
    expect(registered.find((l) => l.id === 'tsv')?.extensions).toEqual(['.tsv']);
  });
});
