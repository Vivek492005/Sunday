/**
 * EditorConfig, as VS Code's EditorConfig extension gives: the properties the
 * project's .editorconfig files set for a file, from editorconfig (MIT, the
 * EditorConfig team's reference parser for JavaScript) in the lang-servers
 * folder Sunday ships. The files are read as data (INI); nothing runs.
 */
import { createRequire } from 'node:module';

/** The properties Sunday applies, already checked. */
export interface EditorConfigProps {
  indent_style?: 'tab' | 'space';
  /** A width, or "tab": as wide as tab_width. */
  indent_size?: number | 'tab';
  tab_width?: number;
  end_of_line?: 'lf' | 'crlf';
  trim_trailing_whitespace?: boolean;
  insert_final_newline?: boolean;
}

interface EditorConfigLib {
  parse(filePath: string, options?: { unset?: boolean }): Promise<Record<string, unknown>>;
}

const width = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 16 ? n : undefined;
};
const bool = (v: unknown): boolean | undefined => (v === true || v === 'true' ? true : v === false || v === 'false' ? false : undefined);

/** Only the known properties, with values the specification allows (case as the parser gives it). */
export function cleanEditorConfig(raw: Record<string, unknown>): EditorConfigProps {
  const out: EditorConfigProps = {};
  const style = String(raw.indent_style ?? '').toLowerCase();
  if (style === 'tab' || style === 'space') out.indent_style = style;
  const size = String(raw.indent_size ?? '').toLowerCase() === 'tab' ? 'tab' : width(raw.indent_size);
  if (size !== undefined) out.indent_size = size;
  const tab = width(raw.tab_width);
  if (tab !== undefined) out.tab_width = tab;
  const eol = String(raw.end_of_line ?? '').toLowerCase();
  if (eol === 'lf' || eol === 'crlf') out.end_of_line = eol;
  const trim = bool(raw.trim_trailing_whitespace);
  if (trim !== undefined) out.trim_trailing_whitespace = trim;
  const fin = bool(raw.insert_final_newline);
  if (fin !== undefined) out.insert_final_newline = fin;
  return out;
}

let lib: { path: string; mod: EditorConfigLib } | null = null;

/** The properties for one file, or none when the library or the files cannot be read. */
export async function editorConfigFor(filePath: string, libPath: string): Promise<EditorConfigProps> {
  try {
    if (!lib || lib.path !== libPath) lib = { path: libPath, mod: createRequire(libPath)(libPath) as EditorConfigLib };
    return cleanEditorConfig(await lib.mod.parse(filePath, { unset: true }));
  } catch {
    return {};
  }
}
