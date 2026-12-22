/**
 * ESLint in the editor, as VS Code's ESLint extension gives: problems while
 * you type (the project's own ESLint and config, run in the main process's
 * ESLint worker), quick fixes, "Disable <rule> for this line", Fix All, and
 * fix on save, once the user allows the project's folder. The editor side
 * every project linter shares is linterEditor.ts; this is ESLint's spec.
 */
import type * as Monaco from 'monaco-editor';
import type { EslintResult } from '../../electron/preload';
import { disableNextLineComment, ESLINT_LANGUAGES, LINE_COMMENT_LANGUAGES, type EslintStatus } from './eslintProblems';
import { createLinter, type LinterApi } from './linterEditor';
import { currentSettings } from './settingsService';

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

const linter = createLinter({
  id: ESLINT_MARKER_OWNER,
  name: 'ESLint',
  languages: ESLINT_LANGUAGES,
  enabled: () => currentSettings().eslintEnabled,
  statusEvent: ESLINT_STATUS_EVENT,
  debounceMs: ESLINT_DEBOUNCE_MS,
  // `// eslint-disable-next-line` fits any line of a script; in a .vue or
  // .svelte file the line may be markup, so none is offered there.
  disableComment: (lineText, ruleId, languageId) =>
    LINE_COMMENT_LANGUAGES.includes(languageId) ? disableNextLineComment(lineText, ruleId) : null,
  restartHint: 'Read the project’s ESLint config again',
});

function linterApi(api: EslintApi): LinterApi {
  return {
    lint: (filePath, text, fix) => api.eslint(filePath, text, fix),
    allow: (folder) => api.eslintAllow(folder),
    forget: () => api.eslintForget(),
    restart: () => api.eslintRestart(),
  };
}

/** The ESLint status of a file (by model URI). */
export function eslintStatusFor(uri: string): EslintStatus {
  return linter.statusFor(uri);
}

/** Checks one file now and shows its problems. */
export function lintModel(monaco: typeof Monaco, api: EslintApi, model: Monaco.editor.ITextModel): Promise<void> {
  return linter.lintModel(monaco, linterApi(api), model);
}

/**
 * Applies every ESLint auto-fix to the file, as one undoable edit. `ask`:
 * whether a project not allowed yet gets the question (never on save).
 */
export function eslintFixAll(
  monaco: typeof Monaco,
  api: EslintApi,
  model: Monaco.editor.ITextModel,
  ask: boolean,
): Promise<'fixed' | 'unchanged' | 'not-allowed' | 'error' | 'none'> {
  return linter.fixAll(monaco, linterApi(api), model, ask);
}

/** The status bar item's click: allow the project, or restart a failed ESLint. */
export function eslintStatusAction(uri: string): Promise<void> {
  return linter.statusAction(uri);
}

export function registerEslint(
  monaco: typeof Monaco,
  options: { activeModel: () => Monaco.editor.ITextModel | null; api?: EslintApi },
): void {
  const api = options.api ?? window.sunday?.lint;
  if (!api) return;
  linter.register(monaco, { activeModel: options.activeModel, api: linterApi(api) });
}
