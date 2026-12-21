/**
 * Format Document and format-on-save with the built-in Prettier
 * (electron/prettierFormat.ts) for the languages Prettier knows, first in
 * Sunday's formatter order (formatterRegistry.ts). Files Prettier has no
 * parser for, and every file while the setting is off, go to the language's
 * own formatter instead.
 *
 * A project whose Prettier setup runs code is asked about once per folder, on
 * an explicit Format Document; format-on-save never opens a dialog, it says
 * in the editor why the file was left as it was.
 */
import type * as Monaco from 'monaco-editor';
import type { PrettierFormatResult } from '../../electron/preload';
import { registerCommand } from './commands';
import { showEditorMessage } from './editorMessage';
import { addDocumentFormatter, FORMATTER_PRIORITY, isFormattingOnSave } from './formatterRegistry';
import { currentSettings } from './settingsService';

/** Monaco languages whose files Prettier formats (the file name picks the parser). */
export const PRETTIER_LANGUAGES = [
  'javascript',
  'typescript',
  'css',
  'scss',
  'less',
  'html',
  'vue',
  'json',
  'markdown',
  'mdx',
  'yaml',
  'graphql',
  'handlebars',
] as const;

export interface PrettierFormatApi {
  prettier(filePath: string, text: string): Promise<PrettierFormatResult>;
  prettierAllow(folder: string, reason: string): Promise<boolean>;
  prettierForget(): Promise<boolean>;
}

/** What the editor says when Prettier left the file as it was; null when nothing needs saying. */
export function prettierMessage(r: PrettierFormatResult, onSave: boolean): string | null {
  if (r.kind === 'error') return `Prettier could not format this file: ${r.error}`;
  if (r.kind === 'needs-code') {
    return onSave
      ? `Not formatted: this project's Prettier ${r.reason}. Run Format Document to decide whether to allow it.`
      : `Not formatted: this project's Prettier ${r.reason}, and running it was not allowed.`;
  }
  return null;
}

/**
 * Prettier's answer for one model: edits, or null when Prettier does not
 * take this file (the next formatter tries).
 */
export async function formatWithPrettier(
  monaco: typeof Monaco,
  api: PrettierFormatApi,
  model: Monaco.editor.ITextModel,
): Promise<Monaco.languages.TextEdit[] | null> {
  if (!currentSettings().formatWithPrettier) return null;
  // Prettier needs the file's path: its folder holds the config and ignore file.
  if (model.uri.scheme !== 'file') return null;
  const version = model.getVersionId();
  const text = model.getValue();
  const file = model.uri.fsPath;
  const onSave = isFormattingOnSave();
  let r = await api.prettier(file, text);
  if (r.kind === 'needs-code' && !onSave && (await api.prettierAllow(r.folder, r.reason))) {
    r = await api.prettier(file, text);
  }
  if (r.kind === 'unsupported') return null;
  // The file changed (or closed) while Prettier ran: its edits would land on other text.
  if (model.isDisposed() || model.getVersionId() !== version) return [];
  if (r.kind === 'formatted') return r.text === text ? [] : [{ range: model.getFullModelRange(), text: r.text }];
  const message = prettierMessage(r, onSave);
  if (message) showEditorMessage(monaco, model, message);
  return [];
}

let registered = false;

export function registerPrettierFormatter(monaco: typeof Monaco, api: PrettierFormatApi | undefined = window.sunday?.format): void {
  if (registered || !api) return;
  registered = true;
  for (const language of PRETTIER_LANGUAGES) {
    addDocumentFormatter(monaco, language, {
      label: 'Prettier',
      priority: FORMATTER_PRIORITY.prettier,
      format: (model) => formatWithPrettier(monaco, api, model),
    });
  }
  registerCommand({
    id: 'sunday.prettier.forgetAllowedFolders',
    title: 'Prettier: Forget Folders Allowed to Run Code',
    hint: 'Ask again before a project’s Prettier config or plugins run',
    run: async () => {
      await api.prettierForget();
    },
  });
}
