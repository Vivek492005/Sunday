/**
 * Stylelint in the editor, as VS Code's Stylelint extension gives: problems
 * while you type in CSS, SCSS and Less files (the project's own Stylelint and
 * config, run in the main process's Stylelint worker), "Disable <rule> for
 * this line", Fix All and fix on save, once the user allows the project's
 * folder. The editor side every project linter shares is linterEditor.ts.
 */
import type * as Monaco from 'monaco-editor';
import type { LintResult } from '../../electron/preload';
import type { LintStatus } from './lintProblems';
import { createLinter, type LinterApi } from './linterEditor';
import { currentSettings } from './settingsService';

export interface StylelintApi {
  stylelint(filePath: string, text: string, fix: boolean): Promise<LintResult>;
  stylelintAllow(folder: string): Promise<boolean>;
  stylelintForget(): Promise<boolean>;
  stylelintRestart(): Promise<boolean>;
}

/** Monaco language ids Stylelint checks. */
export const STYLELINT_LANGUAGES = ['css', 'scss', 'less'] as const;
/** Fired on window when a file's Stylelint status may have changed (the status bar listens). */
export const STYLELINT_STATUS_EVENT = 'sunday:stylelint-status';
export const STYLELINT_DEBOUNCE_MS = 400;

/** The comment line that turns `ruleId` off for the line below it, with that line's indent. */
export function stylelintDisableComment(lineText: string, ruleId: string): string {
  const indent = /^\s*/.exec(lineText)?.[0] ?? '';
  return `${indent}/* stylelint-disable-next-line ${ruleId} */`;
}

const linter = createLinter({
  id: 'stylelint',
  name: 'Stylelint',
  languages: STYLELINT_LANGUAGES,
  enabled: () => currentSettings().stylelintEnabled,
  statusEvent: STYLELINT_STATUS_EVENT,
  debounceMs: STYLELINT_DEBOUNCE_MS,
  // A block comment fits any line of CSS, SCSS and Less.
  disableComment: (lineText, ruleId) => stylelintDisableComment(lineText, ruleId),
  restartHint: 'Read the project’s Stylelint config again',
});

function linterApi(api: StylelintApi): LinterApi {
  return {
    lint: (filePath, text, fix) => api.stylelint(filePath, text, fix),
    allow: (folder) => api.stylelintAllow(folder),
    forget: () => api.stylelintForget(),
    restart: () => api.stylelintRestart(),
  };
}

export function stylelintStatusFor(uri: string): LintStatus {
  return linter.statusFor(uri);
}

export function stylelintFixAll(
  monaco: typeof Monaco,
  api: StylelintApi,
  model: Monaco.editor.ITextModel,
  ask: boolean,
): Promise<'fixed' | 'unchanged' | 'not-allowed' | 'error' | 'none'> {
  return linter.fixAll(monaco, linterApi(api), model, ask);
}

export function stylelintStatusAction(uri: string): Promise<void> {
  return linter.statusAction(uri);
}

export function registerStylelint(
  monaco: typeof Monaco,
  options: { activeModel: () => Monaco.editor.ITextModel | null; api?: StylelintApi },
): void {
  const api = options.api ?? window.sunday?.lint;
  if (!api) return;
  linter.register(monaco, { activeModel: options.activeModel, api: linterApi(api) });
}
