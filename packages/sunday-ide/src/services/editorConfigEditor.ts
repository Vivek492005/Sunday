/**
 * EditorConfig in the editor (Settings > Formatting > Follow .editorconfig):
 * a file's indentation when it opens, and its save rules when it is saved
 * (editorConfigCore.ts). The properties come from the main process, which
 * reads the project's .editorconfig files as data (electron/editorConfig.ts).
 */
import type * as Monaco from 'monaco-editor';
import type { SundaySettings } from '../../electron/preload';
import { editorConfigIndentation, editorConfigSaveRules, type EditorConfigProps, type SaveRules } from './editorConfigCore';
import { applyIndentation } from './editorOptions';

/** The properties each open file got when it was opened (or its .editorconfig saved). */
const known = new Map<string, EditorConfigProps>();

async function propsFor(path: string): Promise<EditorConfigProps> {
  try {
    return (await window.sunday?.editorconfig?.get(path)) ?? {};
  } catch {
    return {};
  }
}

/** Indentation: Sunday's settings, then what the file's EditorConfig says over them. */
export function applyFileIndentation(model: Monaco.editor.ITextModel, path: string, s: SundaySettings): void {
  applyIndentation(model, s);
  if (s.editorconfig === false) return;
  const p = known.get(path);
  const o = p ? editorConfigIndentation(p, model.getOptions()) : null;
  if (o) model.updateOptions({ insertSpaces: o.insertSpaces, tabSize: o.tabSize, indentSize: o.indentSize });
}

/** Reads the file's EditorConfig and applies its indentation (once the answer comes). */
export async function loadEditorConfig(model: Monaco.editor.ITextModel, path: string, settings: () => SundaySettings): Promise<void> {
  const p = await propsFor(path);
  if (model.isDisposed()) return;
  known.set(path, p);
  applyFileIndentation(model, path, settings());
}

/** A file closed: its properties are read again when it opens next. */
export function forgetEditorConfig(path: string): void {
  known.delete(path);
}

/** The save rules for a file, read fresh (an edited .editorconfig counts at once). */
export async function saveRulesFor(path: string | null, s: SundaySettings): Promise<SaveRules> {
  const settings = { trimTrailingWhitespace: s.filesTrimTrailingWhitespace, insertFinalNewline: s.filesInsertFinalNewline };
  if (!path || s.editorconfig === false) return { ...settings, eol: null };
  return editorConfigSaveRules(await propsFor(path), settings);
}
