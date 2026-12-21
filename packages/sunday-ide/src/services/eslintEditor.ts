/**
 * ESLint in the editor, as VS Code's ESLint extension gives: problems while
 * you type (the project's own ESLint and config, run in the main process's
 * ESLint worker), quick fixes, "Disable <rule> for this line", Fix All, and
 * fix on save. Nothing runs until the user allows the project's folder: the
 * status bar says so ("ESLint: allow?"), and the question is a dialog the main
 * process shows.
 */
import type * as Monaco from 'monaco-editor';
import type { EslintProblem, EslintResult } from '../../electron/preload';
import { registerCommand } from './commands';
import {
  disableNextLineComment,
  ESLINT_LANGUAGES,
  LINE_COMMENT_LANGUAGES,
  minimalEdit,
  problemForMarker,
  problemMarker,
  statusFromResult,
  type EslintStatus,
} from './eslintProblems';
import { currentSettings, SETTINGS_APPLIED_EVENT } from './settingsService';

export interface EslintApi {
  eslint(filePath: string, text: string, fix: boolean): Promise<EslintResult>;
  eslintAllow(folder: string): Promise<boolean>;
  eslintForget(): Promise<boolean>;
  eslintRestart(): Promise<boolean>;
}

/** Fired on window when a file's ESLint status may have changed (the status bar listens). */
export const ESLINT_STATUS_EVENT = 'sunday:eslint-status';
export const ESLINT_MARKER_OWNER = 'eslint';
/** How long after the last keystroke the file is checked again. */
export const ESLINT_DEBOUNCE_MS = 400;
const FIX_ALL_IN_FILE = 'sunday.eslint.fixAllInFile';

interface FileState {
  /** The model version the problems belong to (their fixes are offsets into that text). */
  version: number;
  problems: EslintProblem[];
  status: EslintStatus;
}
const files = new Map<string, FileState>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
let monacoRef: typeof Monaco | null = null;
let apiRef: EslintApi | null = null;

/** The ESLint status of a file (by model URI). */
export function eslintStatusFor(uri: string): EslintStatus {
  return files.get(uri)?.status ?? { state: 'none' };
}

function statusChanged(): void {
  window.dispatchEvent(new Event(ESLINT_STATUS_EVENT));
}

function eligible(model: Monaco.editor.ITextModel): boolean {
  return model.uri.scheme === 'file' && (ESLINT_LANGUAGES as readonly string[]).includes(model.getLanguageId());
}

/** Clears what ESLint showed for a file (files it never checked are left alone). */
function forget(monaco: typeof Monaco, model: Monaco.editor.ITextModel): void {
  if (!files.delete(model.uri.toString())) return;
  if (!model.isDisposed()) monaco.editor.setModelMarkers(model, ESLINT_MARKER_OWNER, []);
  statusChanged();
}

/** Checks one file now and shows its problems. */
export async function lintModel(monaco: typeof Monaco, api: EslintApi, model: Monaco.editor.ITextModel): Promise<void> {
  if (model.isDisposed()) return;
  if (!currentSettings().eslintEnabled || !eligible(model)) {
    forget(monaco, model);
    return;
  }
  const version = model.getVersionId();
  const r = await api.eslint(model.uri.fsPath, model.getValue(), false);
  // Typing since: a newer check is on its way, and these offsets are stale.
  if (model.isDisposed() || model.getVersionId() !== version) return;
  if (!currentSettings().eslintEnabled) {
    forget(monaco, model);
    return;
  }
  const problems = r.kind === 'linted' ? r.problems : [];
  monaco.editor.setModelMarkers(model, ESLINT_MARKER_OWNER, problems.map(problemMarker));
  files.set(model.uri.toString(), { version, problems, status: statusFromResult(r) });
  statusChanged();
}

function lintSoon(monaco: typeof Monaco, api: EslintApi, model: Monaco.editor.ITextModel): void {
  const uri = model.uri.toString();
  clearTimeout(timers.get(uri));
  timers.set(
    uri,
    setTimeout(() => {
      timers.delete(uri);
      void lintModel(monaco, api, model);
    }, ESLINT_DEBOUNCE_MS),
  );
}

function lintAll(monaco: typeof Monaco, api: EslintApi): void {
  for (const model of monaco.editor.getModels()) void lintModel(monaco, api, model);
}

/**
 * Applies every ESLint auto-fix to the file, as one undoable edit. `ask`:
 * whether a project not allowed yet gets the question (never on save).
 */
export async function eslintFixAll(
  monaco: typeof Monaco,
  api: EslintApi,
  model: Monaco.editor.ITextModel,
  ask: boolean,
): Promise<'fixed' | 'unchanged' | 'not-allowed' | 'error' | 'none'> {
  if (model.isDisposed() || !eligible(model) || !currentSettings().eslintEnabled) return 'none';
  const version = model.getVersionId();
  const text = model.getValue();
  let r = await api.eslint(model.uri.fsPath, text, true);
  if (r.kind === 'needs-code' && ask && (await api.eslintAllow(r.folder))) {
    lintAll(monaco, api);
    r = await api.eslint(model.uri.fsPath, text, true);
  }
  if (r.kind === 'needs-code') return 'not-allowed';
  if (r.kind === 'error') return 'error';
  if (r.kind !== 'fixed') return 'none';
  if (model.isDisposed() || model.getVersionId() !== version) return 'unchanged';
  const edit = minimalEdit(text, r.text);
  if (!edit) return 'unchanged';
  const from = model.getPositionAt(edit.start);
  const to = model.getPositionAt(edit.end);
  model.pushEditOperations(
    [],
    [{ range: { startLineNumber: from.lineNumber, startColumn: from.column, endLineNumber: to.lineNumber, endColumn: to.column }, text: edit.text }],
    () => null,
  );
  return 'fixed';
}

/** The status bar item's click: allow the project, or restart a failed ESLint. */
export async function eslintStatusAction(uri: string): Promise<void> {
  const monaco = monacoRef;
  const api = apiRef;
  if (!monaco || !api) return;
  const s = eslintStatusFor(uri);
  if (s.state === 'needs-allow') {
    if (await api.eslintAllow(s.folder)) lintAll(monaco, api);
  } else if (s.state === 'error') {
    await api.eslintRestart();
    lintAll(monaco, api);
  }
}

function rangeOf(model: Monaco.editor.ITextModel, start: number, end: number): Monaco.IRange {
  const a = model.getPositionAt(start);
  const b = model.getPositionAt(end);
  return { startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column };
}

let registered = false;

export function registerEslint(
  monaco: typeof Monaco,
  options: { activeModel: () => Monaco.editor.ITextModel | null; api?: EslintApi },
): void {
  const api = options.api ?? window.sunday?.lint;
  if (registered || !api) return;
  registered = true;
  monacoRef = monaco;
  apiRef = api;

  const attach = (model: Monaco.editor.ITextModel): void => {
    const changed = model.onDidChangeContent(() => lintSoon(monaco, api, model));
    const language = model.onDidChangeLanguage(() => void lintModel(monaco, api, model));
    model.onWillDispose(() => {
      changed.dispose();
      language.dispose();
      const uri = model.uri.toString();
      clearTimeout(timers.get(uri));
      timers.delete(uri);
      if (files.delete(uri)) statusChanged();
    });
    void lintModel(monaco, api, model);
  };
  monaco.editor.getModels().forEach(attach);
  monaco.editor.onDidCreateModel(attach);
  // ESLint turned on or off in Settings.
  window.addEventListener(SETTINGS_APPLIED_EVENT, () => lintAll(monaco, api));

  monaco.editor.registerCommand(FIX_ALL_IN_FILE, (_accessor, uri: string) => {
    const model = monaco.editor.getModel(monaco.Uri.parse(uri));
    if (model) void eslintFixAll(monaco, api, model, true);
  });

  const provider: Monaco.languages.CodeActionProvider = {
    provideCodeActions(model, _range, context) {
      const st = files.get(model.uri.toString());
      const none = { actions: [], dispose: () => undefined };
      // Fixes are offsets into the text that was checked: only offered for it.
      if (!st || st.version !== model.getVersionId()) return none;
      const actions: Monaco.languages.CodeAction[] = [];
      const edit = (range: Monaco.IRange, text: string): Monaco.languages.WorkspaceEdit => ({
        edits: [{ resource: model.uri, versionId: st.version, textEdit: { range, text } }],
      });
      for (const marker of context.markers) {
        if (marker.source !== 'eslint') continue;
        const p = problemForMarker(st.problems, marker);
        if (!p) continue;
        const rule = p.ruleId ?? 'ESLint';
        if (p.fix) {
          actions.push({ title: `Fix this ${rule} problem`, kind: 'quickfix', diagnostics: [marker], isPreferred: true, edit: edit(rangeOf(model, p.fix.range[0], p.fix.range[1]), p.fix.text) });
        }
        for (const s of p.suggestions ?? []) {
          actions.push({ title: s.desc, kind: 'quickfix', diagnostics: [marker], edit: edit(rangeOf(model, s.fix.range[0], s.fix.range[1]), s.fix.text) });
        }
        if (p.ruleId && LINE_COMMENT_LANGUAGES.includes(model.getLanguageId())) {
          const at = { startLineNumber: p.line, startColumn: 1, endLineNumber: p.line, endColumn: 1 };
          actions.push({
            title: `Disable ${p.ruleId} for this line`,
            kind: 'quickfix',
            diagnostics: [marker],
            edit: edit(at, disableNextLineComment(model.getLineContent(p.line), p.ruleId) + model.getEOL()),
          });
        }
      }
      if (actions.length > 0 && st.problems.some((p) => p.fix)) {
        actions.push({
          title: 'Fix all auto-fixable problems',
          kind: 'source.fixAll.eslint',
          command: { id: FIX_ALL_IN_FILE, title: 'Fix all auto-fixable problems', arguments: [model.uri.toString()] },
        });
      }
      return { actions, dispose: () => undefined };
    },
  };
  for (const language of ESLINT_LANGUAGES) {
    monaco.languages.registerCodeActionProvider({ language, scheme: 'file' }, provider, {
      providedCodeActionKinds: ['quickfix', 'source.fixAll.eslint'],
    });
  }

  registerCommand({
    id: 'sunday.eslint.fixAll',
    title: 'ESLint: Fix All Auto-Fixable Problems',
    hint: 'Apply every fix ESLint knows for this file',
    run: async () => {
      const model = options.activeModel();
      if (model) await eslintFixAll(monaco, api, model, true);
    },
  });
  registerCommand({
    id: 'sunday.eslint.restart',
    title: 'ESLint: Restart ESLint',
    hint: 'Read the project’s ESLint config again',
    run: async () => {
      await api.eslintRestart();
      lintAll(monaco, api);
    },
  });
  registerCommand({
    id: 'sunday.eslint.forgetAllowedFolders',
    title: 'ESLint: Forget Folders Allowed to Run ESLint',
    hint: 'Ask again before a project’s ESLint runs',
    run: async () => {
      await api.eslintForget();
      lintAll(monaco, api);
    },
  });
}
