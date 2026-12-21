/**
 * Applies what the enabled VS Code extensions add without running code:
 *  - colour themes, offered in the theme picker and Settings next to Sunday's,
 *  - snippets, offered by completion in their languages,
 *  - new languages: file names, comment and bracket settings, indentation,
 *  - TextMate grammars, which colour those new languages.
 *
 * Extensions never change a language Sunday already has: its colours,
 * settings and file names stay Sunday's own. Called at startup and after an
 * extension is installed, removed, turned on or turned off.
 */
import { monaco } from './monacoSetup';
import type { ExtensionContributions, ExtensionSummary } from '../../electron/preload';
import { buildTheme, monacoThemeName, setExtensionThemes, type ThemeDef } from '../theme/themes';
import { themeDefFromContribution } from './extensionThemes';
import { fileLanguageTables, snippetSuggestions, toLanguageConfig, type UsedContributions } from './extensionLanguages';
import { setExtensionFileLanguages } from './languageMap';
import { loadOnig, TextMateGrammars, tokensProvider } from './textmateTokens';
import { applySettings, settingsService } from './settingsService';

/** Fired on window after languages or file names from extensions change. */
export const EXTENSION_LANGUAGES_EVENT = 'sunday:extension-languages';

export interface ContributionStatus {
  extensions: ExtensionSummary[];
  /** Files that could not be used, as "<extension id>: <what>". */
  problems: string[];
  /** Languages extensions added that Sunday did not have. */
  languages: string[];
  /** What Sunday uses from each enabled extension, by extension id. */
  used: Record<string, UsedContributions>;
}

let status: ContributionStatus = { extensions: [], problems: [], languages: [], used: {} };
const listeners = new Set<(s: ContributionStatus) => void>();
let disposables: monaco.IDisposable[] = [];
/** Monaco cannot forget a registered language, so each is registered once. */
const registered = new Set<string>();
/** The languages Monaco knew before any extension, read once. */
let sundayLanguages: Set<string> | null = null;

export function contributionStatus(): ContributionStatus {
  return status;
}

export function onContributionsChanged(fn: (s: ContributionStatus) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Languages added by extensions that are on right now. */
export function isExtensionLanguage(id: string): boolean {
  return status.languages.includes(id);
}

/**
 * The language a file should switch to after extensions changed, or null to
 * leave it: plain text gets a language an extension now gives it, and a file
 * in a language whose extension is gone goes back to plain text. A language
 * chosen with Change Language Mode is never touched.
 */
export function relanguageAfterExtensions(current: string, wanted: string): string | null {
  if (current === wanted) return null;
  if (current === 'plaintext') return wanted;
  if (registered.has(current) && !isExtensionLanguage(current) && wanted === 'plaintext') return 'plaintext';
  return null;
}

let running: Promise<void> | null = null;
let queued = false;

/**
 * Reads the enabled extensions again and applies them. Calls that arrive
 * during a load share one more load after it, so the last state always wins.
 */
export function reloadExtensionContributions(): Promise<void> {
  if (running) {
    queued = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        queued = false;
        await applyOnce();
      } while (queued);
    } finally {
      running = null;
    }
  })();
  return running;
}

async function applyOnce(): Promise<void> {
  const api = window.sunday?.extensions;
  if (!api) return;
  let c: ExtensionContributions;
  let names = new Map<string, string>();
  try {
    const [contributions, installed] = await Promise.all([api.contributions(), api.list()]);
    c = contributions;
    names = new Map(installed.map((e) => [e.id, e.displayName]));
  } catch {
    return;
  }
  if (!sundayLanguages) sundayLanguages = new Set(monaco.languages.getLanguages().map((l) => l.id));
  for (const d of disposables) d.dispose();
  disposables = [];
  const problems = [...c.problems];

  // Themes: defined in Monaco and listed with Sunday's own.
  // A theme Monaco refuses is reported and left out; it never stops the
  // languages, snippets and grammars below.
  const defs: ThemeDef[] = [];
  for (const t of c.themes) {
    const def = themeDefFromContribution(t, names.get(t.extensionId) ?? t.extensionId);
    try {
      monaco.editor.defineTheme(monacoThemeName(def.id), buildTheme(def).monaco);
      defs.push(def);
    } catch (e) {
      problems.push(`${t.extensionId}: themes: ${t.label} could not be used (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  setExtensionThemes(defs);
  // A saved extension theme only exists from now on; one whose extension is
  // gone falls back to Sunday Dark. Either way, paint it again.
  const saved = await settingsService.get();
  if (saved.theme.startsWith('ext:')) applySettings(saved);

  // Languages Sunday does not have, with their editing settings.
  const added = new Set<string>();
  for (const lang of c.languages) {
    if (sundayLanguages.has(lang.id)) continue;
    added.add(lang.id);
    if (!registered.has(lang.id)) {
      monaco.languages.register({
        id: lang.id,
        extensions: lang.extensions,
        filenames: lang.filenames,
        aliases: lang.aliases,
        ...(lang.firstLine ? { firstLine: lang.firstLine } : {}),
      });
      registered.add(lang.id);
    }
    if (lang.configuration) {
      const { config, problems: p } = toLanguageConfig(lang.configuration);
      for (const m of p) problems.push(`${lang.extensionId}: ${lang.id}: ${m}`);
      disposables.push(monaco.languages.setLanguageConfiguration(lang.id, config as monaco.languages.LanguageConfiguration));
    }
  }
  setExtensionFileLanguages(fileLanguageTables(c.languages));

  // Snippets: one provider for every language, asked per file.
  const snippets = c.snippets;
  if (snippets.length > 0) {
    disposables.push(
      monaco.languages.registerCompletionItemProvider('*', {
        provideCompletionItems(model, position) {
          const items = snippetSuggestions(snippets, model.getLanguageId());
          if (items.length === 0) return { suggestions: [] };
          const word = model.getWordUntilPosition(position);
          const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
          return {
            suggestions: items.map((s) => ({
              label: s.label,
              kind: monaco.languages.CompletionItemKind.Snippet,
              insertText: s.insertText,
              insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
              detail: s.detail,
              documentation: { value: '```\n' + s.documentation + '\n```' },
              range,
            })),
          };
        },
      }),
    );
  }

  const used: Record<string, UsedContributions> = {};
  for (const e of c.extensions) used[e.id] = { themes: 0, snippets: 0, languages: 0, grammars: 0, runsCode: e.runsCode };
  for (const t of c.themes) if (used[t.extensionId]) used[t.extensionId]!.themes++;
  for (const s of c.snippets) if (used[s.extensionId]) used[s.extensionId]!.snippets++;
  for (const l of c.languages) if (added.has(l.id) && used[l.extensionId]) used[l.extensionId]!.languages++;
  for (const g of c.grammars) if (g.language && added.has(g.language) && used[g.extensionId]) used[g.extensionId]!.grammars++;

  status = { extensions: c.extensions, problems, languages: [...added], used };
  for (const fn of listeners) fn(status);
  window.dispatchEvent(new CustomEvent(EXTENSION_LANGUAGES_EVENT));

  // TextMate colours for the added languages, last: it loads WebAssembly.
  const coloured = c.grammars.filter((g) => g.language && added.has(g.language));
  if (coloured.length > 0) {
    const grammars = new TextMateGrammars(
      loadOnig(async () => {
        const bytes = await api.onigWasm();
        if (!bytes) throw new Error('onig.wasm is missing');
        return bytes;
      }),
      c.grammars,
    );
    const mine = disposables;
    for (const language of new Set(coloured.map((g) => g.language as string))) {
      const scope = grammars.scopeForLanguage(language);
      const grammar = scope ? await grammars.grammar(scope).catch(() => null) : null;
      // A newer load replaced this one while the grammar was compiling.
      if (mine !== disposables) return;
      if (grammar) disposables.push(monaco.languages.setTokensProvider(language, tokensProvider(grammar)));
    }
    if (grammars.problems.length > 0) {
      status = { ...status, problems: [...status.problems, ...grammars.problems] };
      for (const fn of listeners) fn(status);
    }
  }
}
