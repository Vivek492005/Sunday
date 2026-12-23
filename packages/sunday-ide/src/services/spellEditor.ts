/**
 * Spell check in the editor, as the Code Spell Checker extension gives:
 * unknown words in comments, strings, Markdown and text are underlined as
 * information (they never look like errors, and Error Lens leaves them to
 * their squiggle), with fixes on Ctrl+.: the dictionary's suggestions, and
 * "Add to your words". cspell runs in the main process's spell worker
 * (electron/spellService.ts); nothing of the project runs.
 */
import type * as Monaco from 'monaco-editor';
import type { SpellResult } from '../../electron/preload';
import { addWord, issueMarker, parseWords, SPELL_LANGUAGES, SPELL_MAX_CHARS, type SpellIssue } from './spellProblems';
import { currentSettings, SETTINGS_APPLIED_EVENT } from './settingsService';

export interface SpellHost {
  check(filePath: string, text: string, languageId: string, words: string[], folder: string): Promise<SpellResult>;
  /** The workspace folder, whose cspell.json adds words. */
  folder(): string;
  /** Saves Settings > Spell check: your words (and applies it, which checks again). */
  saveWords(words: string): Promise<unknown>;
}

export const SPELL_OWNER = 'spell';
/** How long after the last keystroke a file is checked again. */
export const SPELL_DEBOUNCE_MS = 600;
const ADD_WORD = 'sunday.spell.addWord';

const files = new Map<string, { version: number; issues: SpellIssue[] }>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function enabled(): boolean {
  return currentSettings().spellCheck !== false;
}

function eligible(model: Monaco.editor.ITextModel): boolean {
  return model.uri.scheme === 'file' && model.getLanguageId() in SPELL_LANGUAGES && model.getValueLength() <= SPELL_MAX_CHARS;
}

function clear(monaco: typeof Monaco, model: Monaco.editor.ITextModel): void {
  if (!files.delete(model.uri.toString())) return;
  if (!model.isDisposed()) monaco.editor.setModelMarkers(model, SPELL_OWNER, []);
}

/** Checks one file now and shows its unknown words. */
export async function spellCheckModel(monaco: typeof Monaco, host: SpellHost, model: Monaco.editor.ITextModel): Promise<void> {
  if (model.isDisposed()) return;
  if (!enabled() || !eligible(model)) {
    clear(monaco, model);
    return;
  }
  const version = model.getVersionId();
  const words = parseWords(currentSettings().spellWords);
  const r = await host.check(model.uri.fsPath, model.getValue(), SPELL_LANGUAGES[model.getLanguageId()], words, host.folder());
  // Typed since: a newer check is on its way, and these offsets are stale.
  if (model.isDisposed() || model.getVersionId() !== version) return;
  if (!enabled()) {
    clear(monaco, model);
    return;
  }
  const issues = r.kind === 'checked' ? r.issues : [];
  monaco.editor.setModelMarkers(model, SPELL_OWNER, issues.map((i) => issueMarker(i, (offset) => model.getPositionAt(offset))));
  files.set(model.uri.toString(), { version, issues });
}

let registered = false;

export function registerSpellCheck(monaco: typeof Monaco, host: SpellHost): void {
  if (registered) return;
  registered = true;
  const checkSoon = (model: Monaco.editor.ITextModel): void => {
    const uri = model.uri.toString();
    clearTimeout(timers.get(uri));
    timers.set(
      uri,
      setTimeout(() => {
        timers.delete(uri);
        void spellCheckModel(monaco, host, model);
      }, SPELL_DEBOUNCE_MS),
    );
  };
  const checkAll = (): void => {
    for (const model of monaco.editor.getModels()) void spellCheckModel(monaco, host, model);
  };
  const attach = (model: Monaco.editor.ITextModel): void => {
    const changed = model.onDidChangeContent(() => checkSoon(model));
    const language = model.onDidChangeLanguage(() => void spellCheckModel(monaco, host, model));
    model.onWillDispose(() => {
      changed.dispose();
      language.dispose();
      const uri = model.uri.toString();
      clearTimeout(timers.get(uri));
      timers.delete(uri);
      files.delete(uri);
    });
    void spellCheckModel(monaco, host, model);
  };
  monaco.editor.getModels().forEach(attach);
  monaco.editor.onDidCreateModel(attach);
  // Turned on or off, or a word added, in Settings.
  window.addEventListener(SETTINGS_APPLIED_EVENT, checkAll);

  monaco.editor.registerCommand(ADD_WORD, (_accessor, word: string) => {
    void host.saveWords(addWord(currentSettings().spellWords, word));
  });

  const provider: Monaco.languages.CodeActionProvider = {
    provideCodeActions(model, _range, context) {
      const st = files.get(model.uri.toString());
      const none = { actions: [], dispose: () => undefined };
      if (!st) return none;
      // Typed since the check (its new result is on its way): a word is still
      // offered its fixes when it is still where the check found it.
      const stale = st.version !== model.getVersionId();
      const actions: Monaco.languages.CodeAction[] = [];
      for (const marker of context.markers) {
        if (marker.source !== SPELL_OWNER) continue;
        const range = { startLineNumber: marker.startLineNumber, startColumn: marker.startColumn, endLineNumber: marker.endLineNumber, endColumn: marker.endColumn };
        const offset = model.getOffsetAt({ lineNumber: marker.startLineNumber, column: marker.startColumn });
        const issue = stale ? st.issues.find((i) => i.word === model.getValueInRange(range)) : st.issues.find((i) => i.offset === offset);
        if (!issue) continue;
        issue.suggestions.forEach((s, i) => {
          actions.push({
            title: `Change to "${s}"`,
            kind: 'quickfix',
            diagnostics: [marker],
            isPreferred: i === 0,
            edit: { edits: [{ resource: model.uri, versionId: stale ? undefined : st.version, textEdit: { range, text: s } }] },
          });
        });
        actions.push({
          title: `Add "${issue.word}" to your words`,
          kind: 'quickfix',
          diagnostics: [marker],
          command: { id: ADD_WORD, title: `Add "${issue.word}" to your words`, arguments: [issue.word] },
        });
      }
      return { actions, dispose: () => undefined };
    },
  };
  for (const language of Object.keys(SPELL_LANGUAGES)) {
    monaco.languages.registerCodeActionProvider({ language, scheme: 'file' }, provider, { providedCodeActionKinds: ['quickfix'] });
  }
}
