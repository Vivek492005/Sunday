/**
 * What a file's EditorConfig properties (electron/editorConfig.ts) change in
 * the editor. Pure: no Monaco.
 *
 * - Indentation (indent_style, indent_size, tab_width) when the file opens,
 *   over Sunday's own Tab size / Insert spaces / Detect indentation.
 * - On save: trim_trailing_whitespace and insert_final_newline over the
 *   Formatting settings, and end_of_line (changed as one undoable step).
 */
import type { EditorConfigProps } from '../../electron/editorConfig';

export type { EditorConfigProps } from '../../electron/editorConfig';

export interface Indentation {
  insertSpaces: boolean;
  tabSize: number;
  /** Columns per indent level, when it differs from the tab width. */
  indentSize: number;
}

/** The indentation the properties ask for, filled in from `current`; null when they say nothing about it. */
export function editorConfigIndentation(p: EditorConfigProps, current: { insertSpaces: boolean; tabSize: number }): Indentation | null {
  if (p.indent_style === undefined && p.indent_size === undefined && p.tab_width === undefined) return null;
  const insertSpaces = p.indent_style ? p.indent_style === 'space' : current.insertSpaces;
  // The specification: tab_width defaults to indent_size; indent_size "tab" means tab_width.
  const size = typeof p.indent_size === 'number' ? p.indent_size : undefined;
  const tabSize = p.tab_width ?? size ?? current.tabSize;
  const indentSize = size ?? tabSize;
  return { insertSpaces, tabSize, indentSize };
}

export interface SaveRules {
  trimTrailingWhitespace: boolean;
  insertFinalNewline: boolean;
  /** The line ending the file must have, or null to keep its own. */
  eol: 'LF' | 'CRLF' | null;
}

/** The save rules: the properties where they say something, the settings otherwise. */
export function editorConfigSaveRules(p: EditorConfigProps, settings: { trimTrailingWhitespace: boolean; insertFinalNewline: boolean }): SaveRules {
  return {
    trimTrailingWhitespace: p.trim_trailing_whitespace ?? settings.trimTrailingWhitespace,
    insertFinalNewline: p.insert_final_newline ?? settings.insertFinalNewline,
    eol: p.end_of_line === 'lf' ? 'LF' : p.end_of_line === 'crlf' ? 'CRLF' : null,
  };
}

/** A path that is an EditorConfig file: saving one applies it again to open files. */
export function isEditorConfigFile(path: string): boolean {
  return /(^|[\\/])\.editorconfig$/i.test(path);
}
