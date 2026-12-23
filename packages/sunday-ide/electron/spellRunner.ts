/**
 * One spell check, as the spell worker (spellWorker.ts) runs it, with
 * cspell-lib (MIT) from the lang-servers folder Sunday ships: its English
 * dictionary and the software-term and programming-language dictionaries it
 * bundles. No config is searched and nothing of the project runs: the words a
 * user or a project added come in the request (spellService.ts reads a
 * project's cspell.json as JSON).
 */
import { firstErrorLine } from './lintTypes.js';

export interface SpellRequest {
  /** cspell-lib's entry, chosen by the main process (never the renderer). */
  lib: string;
  /** file:// URI of the document. */
  uri: string;
  /** cspell's language id (spellProblems.ts maps Monaco's to it). */
  languageId: string;
  text: string;
  /** Words to accept: the user's, then the project's. */
  words: string[];
  /** Words to skip without suggesting anything (a project's ignoreWords). */
  ignoreWords: string[];
}

export interface SpellIssue {
  offset: number;
  word: string;
  suggestions: string[];
}

export type SpellResult = { kind: 'checked'; issues: SpellIssue[] } | { kind: 'error'; error: string };

/** The part of cspell-lib Sunday uses. */
export interface CspellLib {
  spellCheckDocument(
    doc: { uri: string; text: string; languageId: string },
    options: Record<string, unknown>,
    settings: Record<string, unknown>,
  ): Promise<{ issues: { text: string; offset: number; suggestions?: string[] }[] }>;
}

/** Suggestions per word, at most. */
export const MAX_SUGGESTIONS = 5;

export async function runSpell(req: SpellRequest, deps: { load(lib: string): Promise<CspellLib> }): Promise<SpellResult> {
  try {
    const cspell = await deps.load(req.lib);
    const report = await cspell.spellCheckDocument(
      { uri: req.uri, text: req.text, languageId: req.languageId },
      { generateSuggestions: true, noConfigSearch: true },
      { words: req.words, ignoreWords: req.ignoreWords, numSuggestions: MAX_SUGGESTIONS, suggestionsTimeout: 500 },
    );
    return {
      kind: 'checked',
      issues: report.issues.map((i) => ({ offset: i.offset, word: i.text, suggestions: (i.suggestions ?? []).slice(0, MAX_SUGGESTIONS) })),
    };
  } catch (err) {
    return { kind: 'error', error: firstErrorLine(err, 'spell check failed') };
  }
}
