/**
 * markdownlint in the editor, as VS Code's markdownlint extension gives:
 * problems in Markdown files while you type (as warnings, each with a link to
 * its rule's documentation), a fix on Ctrl+. where the rule has one, and
 * "Fix all markdownlint problems". Sunday's own markdownlint runs in a worker
 * of the main process (electron/markdownlintService.ts); a project's
 * .markdownlint.json(c) is read there as data, so nothing needs allowing.
 */
import type * as Monaco from 'monaco-editor';
import type { MarkdownlintError, MarkdownlintResult } from '../../electron/preload';
import { registerCommand } from './commands';
import { minimalEdit } from './lintProblems';
import { fixEdit, lintProblems } from './markdownLintCore';
import { currentSettings, SETTINGS_APPLIED_EVENT } from './settingsService';

export interface MarkdownlintHost {
  lint(filePath: string, text: string, folder: string, fix: boolean): Promise<MarkdownlintResult>;
  /** The workspace folder: the config search stops there. */
  folder(): string;
}

export const MARKDOWNLINT_OWNER = 'markdownlint';
export const MARKDOWNLINT_LANGUAGES = ['markdown'];
/** How long after the last keystroke a file is checked again. */
export const MARKDOWNLINT_DEBOUNCE_MS = 500;
const FIX_ALL = 'sunday.markdownlint.fixAll';

const files = new Map<string, { version: number; errors: MarkdownlintError[] }>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function enabled(): boolean {
  return currentSettings().markdownlint !== false;
}

function eligible(model: Monaco.editor.ITextModel): boolean {
  return model.uri.scheme === 'file' && MARKDOWNLINT_LANGUAGES.includes(model.getLanguageId());
}

function clear(monaco: typeof Monaco, model: Monaco.editor.ITextModel): void {
  if (!files.delete(model.uri.toString())) return;
  if (!model.isDisposed()) monaco.editor.setModelMarkers(model, MARKDOWNLINT_OWNER, []);
}

/** Checks one file now and shows its problems. */
export async function markdownlintModel(monaco: typeof Monaco, host: MarkdownlintHost, model: Monaco.editor.ITextModel): Promise<void> {
  if (model.isDisposed()) return;
  if (!enabled() || !eligible(model)) {
    clear(monaco, model);
    return;
  }
  const version = model.getVersionId();
  const r = await host.lint(model.uri.fsPath, model.getValue(), host.folder(), false);
  // Typed since: a newer check is on its way, and these lines are stale.
  if (model.isDisposed() || model.getVersionId() !== version) return;
  if (!enabled()) {
    clear(monaco, model);
    return;
  }
  const errors = r.kind === 'linted' ? r.errors : [];
  if (r.kind === 'error') console.warn(`[markdownlint] ${r.error}`);
  const problems = lintProblems(errors, model.getLinesContent());
  monaco.editor.setModelMarkers(
    model,
    MARKDOWNLINT_OWNER,
    problems.map((p) => ({
      severity: monaco.MarkerSeverity.Warning,
      message: p.message,
      source: MARKDOWNLINT_OWNER,
      code: p.link ? { value: p.code, target: monaco.Uri.parse(p.link) } : p.code,
      startLineNumber: p.startLineNumber,
      startColumn: p.startColumn,
      endLineNumber: p.endLineNumber,
      endColumn: p.endColumn,
    })),
  );
  files.set(model.uri.toString(), { version, errors });
}

/** Every fix markdownlint has for the file, as one undoable edit. */
export async function markdownlintFixAll(
  monaco: typeof Monaco,
  host: MarkdownlintHost,
  model: Monaco.editor.ITextModel,
): Promise<'fixed' | 'unchanged' | 'error' | 'none'> {
  if (model.isDisposed() || !eligible(model) || !enabled()) return 'none';
  const version = model.getVersionId();
  const text = model.getValue();
  const r = await host.lint(model.uri.fsPath, text, host.folder(), true);
  if (r.kind === 'error') return 'error';
  if (r.kind !== 'fixed') return 'none';
  if (model.isDisposed() || model.getVersionId() !== version) return 'unchanged';
  const edit = minimalEdit(text, r.text);
  if (!edit) return 'unchanged';
  const from = model.getPositionAt(edit.start);
  const to = model.getPositionAt(edit.end);
  model.pushEditOperations([], [{ range: new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column), text: edit.text }], () => null);
  return 'fixed';
}

let registered = false;

export function registerMarkdownlint(
  monaco: typeof Monaco,
  options: { host: MarkdownlintHost; activeModel: () => Monaco.editor.ITextModel | null },
): void {
  if (registered) return;
  registered = true;
  const { host } = options;
  const checkSoon = (model: Monaco.editor.ITextModel): void => {
    const uri = model.uri.toString();
    clearTimeout(timers.get(uri));
    timers.set(
      uri,
      setTimeout(() => {
        timers.delete(uri);
        void markdownlintModel(monaco, host, model);
      }, MARKDOWNLINT_DEBOUNCE_MS),
    );
  };
  const checkAll = (): void => {
    for (const model of monaco.editor.getModels()) void markdownlintModel(monaco, host, model);
  };
  const attach = (model: Monaco.editor.ITextModel): void => {
    const changed = model.onDidChangeContent(() => checkSoon(model));
    const language = model.onDidChangeLanguage(() => void markdownlintModel(monaco, host, model));
    model.onWillDispose(() => {
      changed.dispose();
      language.dispose();
      const uri = model.uri.toString();
      clearTimeout(timers.get(uri));
      timers.delete(uri);
      files.delete(uri);
    });
    void markdownlintModel(monaco, host, model);
  };
  monaco.editor.getModels().forEach(attach);
  monaco.editor.onDidCreateModel(attach);
  // Turned on or off in Settings.
  window.addEventListener(SETTINGS_APPLIED_EVENT, checkAll);

  monaco.editor.registerCommand(FIX_ALL, (_accessor, uri: string) => {
    const model = monaco.editor.getModel(monaco.Uri.parse(uri));
    if (model) void markdownlintFixAll(monaco, host, model);
  });
  registerCommand({
    id: 'sunday.markdownlint.fixAllInFile',
    title: 'Markdown: Fix All markdownlint Problems',
    hint: 'Apply every fix markdownlint has for this file',
    run: async () => {
      const model = options.activeModel();
      if (model) await markdownlintFixAll(monaco, host, model);
    },
  });

  const provider: Monaco.languages.CodeActionProvider = {
    provideCodeActions(model, _range, context) {
      const st = files.get(model.uri.toString());
      const none = { actions: [], dispose: () => undefined };
      // Typed since the check: its fixes would land in the wrong places.
      if (!st || st.version !== model.getVersionId()) return none;
      const lines = model.getLinesContent();
      const problems = lintProblems(st.errors, lines);
      const actions: Monaco.languages.CodeAction[] = [];
      let fixable = 0;
      for (const marker of context.markers) {
        if (marker.source !== MARKDOWNLINT_OWNER) continue;
        const code = typeof marker.code === 'string' ? marker.code : marker.code?.value;
        const p = problems.find((x) => x.startLineNumber === marker.startLineNumber && x.startColumn === marker.startColumn && x.code === code);
        if (!p?.fixable) continue;
        const edit = fixEdit(st.errors[p.index], lines, model.getEOL());
        if (!edit) continue;
        fixable++;
        actions.push({
          title: `Fix this ${p.code} problem`,
          kind: 'quickfix',
          diagnostics: [marker],
          isPreferred: true,
          edit: {
            edits: [
              {
                resource: model.uri,
                versionId: st.version,
                textEdit: { range: new monaco.Range(edit.startLineNumber, edit.startColumn, edit.endLineNumber, edit.endColumn), text: edit.text },
              },
            ],
          },
        });
      }
      if (fixable > 0 && problems.filter((p) => p.fixable).length > 1) {
        actions.push({
          title: 'Fix all markdownlint problems in this file',
          kind: 'quickfix',
          command: { id: FIX_ALL, title: 'Fix all markdownlint problems in this file', arguments: [model.uri.toString()] },
        });
      }
      return { actions, dispose: () => undefined };
    },
  };
  for (const language of MARKDOWNLINT_LANGUAGES) {
    monaco.languages.registerCodeActionProvider({ language, scheme: 'file' }, provider, { providedCodeActionKinds: ['quickfix'] });
  }
}
