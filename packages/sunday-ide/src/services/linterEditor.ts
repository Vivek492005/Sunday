/**
 * A project's own linter in the editor (ESLint, Stylelint), as VS Code's
 * extensions for them give: problems while you type (the project's linter and
 * config, run in a worker of the main process), quick fixes, "Disable <rule>
 * for this line", Fix All, and fix on save. Nothing runs until the user allows
 * the project's folder: the status bar says so ("ESLint: allow?"), and the
 * question is a dialog the main process shows.
 *
 * Each linter is one createLinter(spec): what differs between them is in the
 * spec (eslintEditor.ts, stylelintEditor.ts).
 */
import type * as Monaco from 'monaco-editor';
import type { LintProblem, LintResult } from '../../electron/preload';
import { registerCommand } from './commands';
import { minimalEdit, problemForMarker, problemMarker, statusFromResult, type LintStatus } from './lintProblems';
import { SETTINGS_APPLIED_EVENT } from './settingsService';

/** What the main process offers for one linter. */
export interface LinterApi {
  lint(filePath: string, text: string, fix: boolean): Promise<LintResult>;
  allow(folder: string): Promise<boolean>;
  forget(): Promise<boolean>;
  restart(): Promise<boolean>;
}

export interface LinterSpec {
  /** Marker owner and source, and part of command ids: "eslint". */
  id: string;
  /** "ESLint": in titles and the status bar. */
  name: string;
  /** Monaco language ids it checks. */
  languages: readonly string[];
  /** Its on/off setting. */
  enabled(): boolean;
  /** Fired on window when a file's status may have changed (the status bar listens). */
  statusEvent: string;
  /** How long after the last keystroke the file is checked again. */
  debounceMs: number;
  /** The comment line that turns `ruleId` off for the line below, or null where none fits. */
  disableComment(lineText: string, ruleId: string, languageId: string): string | null;
  /** What the command palette says the restart command does. */
  restartHint: string;
}

export interface Linter {
  statusFor(uri: string): LintStatus;
  lintModel(monaco: typeof Monaco, api: LinterApi, model: Monaco.editor.ITextModel): Promise<void>;
  /** Every auto-fix, as one undoable edit. `ask`: whether a project not allowed yet gets the question (never on save). */
  fixAll(
    monaco: typeof Monaco,
    api: LinterApi,
    model: Monaco.editor.ITextModel,
    ask: boolean,
  ): Promise<'fixed' | 'unchanged' | 'not-allowed' | 'error' | 'none'>;
  /** The status bar item's click: allow the project, or restart a failed linter. */
  statusAction(uri: string): Promise<void>;
  register(monaco: typeof Monaco, options: { activeModel: () => Monaco.editor.ITextModel | null; api: LinterApi }): void;
}

interface FileState {
  /** The model version the problems belong to (their fixes are offsets into that text). */
  version: number;
  problems: LintProblem[];
  status: LintStatus;
}

export function createLinter(spec: LinterSpec): Linter {
  const files = new Map<string, FileState>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let monacoRef: typeof Monaco | null = null;
  let apiRef: LinterApi | null = null;
  let registered = false;
  const fixAllInFile = `sunday.${spec.id}.fixAllInFile`;

  const statusChanged = (): void => {
    window.dispatchEvent(new Event(spec.statusEvent));
  };

  const eligible = (model: Monaco.editor.ITextModel): boolean =>
    model.uri.scheme === 'file' && spec.languages.includes(model.getLanguageId());

  /** Clears what the linter showed for a file (files it never checked are left alone). */
  const forget = (monaco: typeof Monaco, model: Monaco.editor.ITextModel): void => {
    if (!files.delete(model.uri.toString())) return;
    if (!model.isDisposed()) monaco.editor.setModelMarkers(model, spec.id, []);
    statusChanged();
  };

  const lintModel = async (monaco: typeof Monaco, api: LinterApi, model: Monaco.editor.ITextModel): Promise<void> => {
    if (model.isDisposed()) return;
    if (!spec.enabled() || !eligible(model)) {
      forget(monaco, model);
      return;
    }
    const version = model.getVersionId();
    const r = await api.lint(model.uri.fsPath, model.getValue(), false);
    // Typing since: a newer check is on its way, and these offsets are stale.
    if (model.isDisposed() || model.getVersionId() !== version) return;
    if (!spec.enabled()) {
      forget(monaco, model);
      return;
    }
    const problems = r.kind === 'linted' ? r.problems : [];
    monaco.editor.setModelMarkers(model, spec.id, problems.map((p) => problemMarker(p, spec.id)));
    files.set(model.uri.toString(), { version, problems, status: statusFromResult(r) });
    statusChanged();
  };

  const lintSoon = (monaco: typeof Monaco, api: LinterApi, model: Monaco.editor.ITextModel): void => {
    const uri = model.uri.toString();
    clearTimeout(timers.get(uri));
    timers.set(
      uri,
      setTimeout(() => {
        timers.delete(uri);
        void lintModel(monaco, api, model);
      }, spec.debounceMs),
    );
  };

  const lintAll = (monaco: typeof Monaco, api: LinterApi): void => {
    for (const model of monaco.editor.getModels()) void lintModel(monaco, api, model);
  };

  const fixAll: Linter['fixAll'] = async (monaco, api, model, ask) => {
    if (model.isDisposed() || !eligible(model) || !spec.enabled()) return 'none';
    const version = model.getVersionId();
    const text = model.getValue();
    let r = await api.lint(model.uri.fsPath, text, true);
    if (r.kind === 'needs-code' && ask && (await api.allow(r.folder))) {
      lintAll(monaco, api);
      r = await api.lint(model.uri.fsPath, text, true);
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
  };

  const statusFor = (uri: string): LintStatus => files.get(uri)?.status ?? { state: 'none' };

  const statusAction = async (uri: string): Promise<void> => {
    const monaco = monacoRef;
    const api = apiRef;
    if (!monaco || !api) return;
    const s = statusFor(uri);
    if (s.state === 'needs-allow') {
      if (await api.allow(s.folder)) lintAll(monaco, api);
    } else if (s.state === 'error') {
      await api.restart();
      lintAll(monaco, api);
    }
  };

  const rangeOf = (model: Monaco.editor.ITextModel, start: number, end: number): Monaco.IRange => {
    const a = model.getPositionAt(start);
    const b = model.getPositionAt(end);
    return { startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column };
  };

  const register: Linter['register'] = (monaco, options) => {
    const api = options.api;
    if (registered) return;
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
    // Turned on or off in Settings.
    window.addEventListener(SETTINGS_APPLIED_EVENT, () => lintAll(monaco, api));

    monaco.editor.registerCommand(fixAllInFile, (_accessor, uri: string) => {
      const model = monaco.editor.getModel(monaco.Uri.parse(uri));
      if (model) void fixAll(monaco, api, model, true);
    });

    const fixAllKind = `source.fixAll.${spec.id}`;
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
          if (marker.source !== spec.id) continue;
          const p = problemForMarker(st.problems, marker);
          if (!p) continue;
          const rule = p.ruleId ?? spec.name;
          if (p.fix) {
            actions.push({ title: `Fix this ${rule} problem`, kind: 'quickfix', diagnostics: [marker], isPreferred: true, edit: edit(rangeOf(model, p.fix.range[0], p.fix.range[1]), p.fix.text) });
          }
          for (const s of p.suggestions ?? []) {
            actions.push({ title: s.desc, kind: 'quickfix', diagnostics: [marker], edit: edit(rangeOf(model, s.fix.range[0], s.fix.range[1]), s.fix.text) });
          }
          const comment = p.ruleId ? spec.disableComment(model.getLineContent(p.line), p.ruleId, model.getLanguageId()) : null;
          if (p.ruleId && comment !== null) {
            const at = { startLineNumber: p.line, startColumn: 1, endLineNumber: p.line, endColumn: 1 };
            actions.push({ title: `Disable ${p.ruleId} for this line`, kind: 'quickfix', diagnostics: [marker], edit: edit(at, comment + model.getEOL()) });
          }
        }
        if (actions.length > 0 && st.problems.some((p) => p.fix || p.fixable)) {
          actions.push({
            title: 'Fix all auto-fixable problems',
            kind: fixAllKind,
            command: { id: fixAllInFile, title: 'Fix all auto-fixable problems', arguments: [model.uri.toString()] },
          });
        }
        return { actions, dispose: () => undefined };
      },
    };
    for (const language of spec.languages) {
      monaco.languages.registerCodeActionProvider({ language, scheme: 'file' }, provider, {
        providedCodeActionKinds: ['quickfix', fixAllKind],
      });
    }

    registerCommand({
      id: `sunday.${spec.id}.fixAll`,
      title: `${spec.name}: Fix All Auto-Fixable Problems`,
      hint: `Apply every fix ${spec.name} knows for this file`,
      run: async () => {
        const model = options.activeModel();
        if (model) await fixAll(monaco, api, model, true);
      },
    });
    registerCommand({
      id: `sunday.${spec.id}.restart`,
      title: `${spec.name}: Restart ${spec.name}`,
      hint: spec.restartHint,
      run: async () => {
        await api.restart();
        lintAll(monaco, api);
      },
    });
    registerCommand({
      id: `sunday.${spec.id}.forgetAllowedFolders`,
      title: `${spec.name}: Forget Folders Allowed to Run ${spec.name}`,
      hint: `Ask again before a project’s ${spec.name} runs`,
      run: async () => {
        await api.forget();
        lintAll(monaco, api);
      },
    });
  };

  return { statusFor, lintModel, fixAll, statusAction, register };
}
