import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runSpell, type CspellLib } from './spellRunner.js';

// Sunday's own copy (scripts/fetch-lang-servers.mjs installs it before the tests).
const LIB = fileURLToPath(new URL('../vendor/lang-servers/node_modules/cspell-lib/dist/lib/index.js', import.meta.url));
const load = (lib: string) => import(pathToFileURL(lib).href) as Promise<CspellLib>;
const req = (over: Partial<Parameters<typeof runSpell>[0]> = {}) => ({
  lib: LIB,
  uri: 'file:///p/notes.md',
  languageId: 'markdown',
  text: 'The quick brown fox jumpd over the lazy dog.\n',
  words: [],
  ignoreWords: [],
  ...over,
});

// The first check loads the dictionaries: slow while the whole suite runs.
describe('runSpell with Sunday\'s cspell', { timeout: 60_000 }, () => {
  it('finds an unknown word, where it is, with suggestions', async () => {
    const r = await runSpell(req(), { load });
    expect(r.kind).toBe('checked');
    if (r.kind !== 'checked') return;
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ word: 'jumpd', offset: 20 });
    expect(r.issues[0].suggestions[0]).toBe('jump');
    expect(r.issues[0].suggestions.length).toBeLessThanOrEqual(5);
  });

  it('checks code by its words: names split at capitals, comments; known names pass', async () => {
    const text = 'const userNmae = fetchUserProfile();\n// recieve the respnse here\n';
    const r = await runSpell(req({ uri: 'file:///p/app.ts', languageId: 'typescript', text }), { load });
    if (r.kind !== 'checked') throw new Error(JSON.stringify(r));
    expect(r.issues.map((i) => i.word)).toEqual(['Nmae', 'recieve', 'respnse']);
  });

  it("accepts the user's and the project's words, and skips ignored ones", async () => {
    const text = 'const userNmae = 1;\n// recieve the respnse here\n';
    const r = await runSpell(req({ uri: 'file:///p/app.ts', languageId: 'typescript', text, words: ['Nmae'], ignoreWords: ['respnse'] }), { load });
    if (r.kind !== 'checked') throw new Error(JSON.stringify(r));
    expect(r.issues.map((i) => i.word)).toEqual(['recieve']);
  });
});

describe('runSpell when cspell cannot load', () => {
  it('says so instead of throwing', async () => {
    const r = await runSpell(req({ lib: 'Z:/nowhere/cspell-lib/index.js' }), { load: async () => Promise.reject(new Error('Cannot find module\nstack')) });
    expect(r).toEqual({ kind: 'error', error: 'Cannot find module' });
  });
});
