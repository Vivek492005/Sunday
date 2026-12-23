/**
 * The parts of Sunday's small editor extras with no Monaco in them (as the VS
 * Code extensions Rainbow CSV, indent-rainbow, Better Comments, Path
 * IntelliSense, Bookmarks and Todo Tree give them); editorExtras.ts and the
 * TODO view draw them. Offsets are 0-based UTF-16 positions in one line.
 */

/** Columns of one CSV/TSV line: [start, end) of each field, quotes ("a,b", "say ""hi""") kept whole. */
export function csvFieldRanges(line: string, sep: ',' | '\t'): [number, number][] {
  const out: [number, number][] = [];
  let start = 0;
  let i = 0;
  let quoted = false;
  for (; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') i++;
        else quoted = false;
      }
    } else if (ch === '"' && i === start) {
      quoted = true;
    } else if (ch === sep) {
      out.push([start, i]);
      start = i + 1;
    }
  }
  out.push([start, line.length]);
  return out;
}

/** Each indentation step at the start of a line: [start, end) and its level (0 first). */
export function indentSteps(line: string, tabSize: number): { start: number; end: number; level: number }[] {
  const out: { start: number; end: number; level: number }[] = [];
  let col = 0;
  let i = 0;
  let stepStart = 0;
  let width = 0;
  for (; i < line.length && (line[i] === ' ' || line[i] === '\t'); i++) {
    const w = line[i] === '\t' ? tabSize - (col % tabSize) : 1;
    col += w;
    width += w;
    if (width >= tabSize) {
      out.push({ start: stepStart, end: i + 1, level: out.length });
      stepStart = i + 1;
      width = 0;
    }
  }
  // A blank or whitespace-only line shows no rainbow (as the extension's default).
  if (i === line.length) return [];
  return out;
}

export type CommentTag = 'alert' | 'query' | 'todo' | 'highlight' | 'strike';

/** Line-comment markers by language (block comments are left plain). */
export const LINE_COMMENT: Readonly<Record<string, string>> = {
  javascript: '//', typescript: '//', java: '//', c: '//', cpp: '//', csharp: '//', go: '//', rust: '//', swift: '//', kotlin: '//',
  php: '//', scss: '//', less: '//', dart: '//', vue: '//', svelte: '//',
  python: '#', shell: '#', ruby: '#', yaml: '#', perl: '#', r: '#', makefile: '#', toml: '#', dotenv: '#', dockerfile: '#', powershell: '#',
  sql: '--', lua: '--', haskell: '--',
};

/**
 * Better Comments: a comment whose text starts with "!" (alert), "?" (query),
 * "TODO" (todo), "*" (highlight) or a second comment marker (strike) is drawn
 * so; [start, end) from the comment marker to the line's end.
 */
export function commentTag(line: string, marker: string): { start: number; end: number; tag: CommentTag } | null {
  // The first marker that starts the line or follows a space: "//" inside a URL
  // string ("https://...") is not a comment, but one after it may be.
  let at = line.indexOf(marker);
  while (at > 0 && !/\s/.test(line[at - 1])) at = line.indexOf(marker, at + marker.length);
  if (at < 0) return null;
  const rest = line.slice(at + marker.length).trimStart();
  const tag: CommentTag | null = rest.startsWith(marker)
    ? 'strike'
    : rest.startsWith('!')
      ? 'alert'
      : rest.startsWith('?')
        ? 'query'
        : /^TODO\b/i.test(rest)
          ? 'todo'
          : rest.startsWith('*')
            ? 'highlight'
            : null;
  return tag ? { start: at, end: line.length, tag } : null;
}

/** Words a TODO list collects. */
export const TODO_TAGS = ['TODO', 'FIXME', 'HACK', 'XXX', 'BUG'] as const;
export const TODO_PATTERN = '\\b(TODO|FIXME|HACK|XXX|BUG)\\b';

/** A TODO in one line of text: its tag and what follows, or null. */
export function todoIn(line: string): { tag: (typeof TODO_TAGS)[number]; text: string; column: number } | null {
  const m = /\b(TODO|FIXME|HACK|XXX|BUG)\b[:\s-]*(.*)$/.exec(line);
  if (!m) return null;
  return { tag: m[1] as (typeof TODO_TAGS)[number], text: m[2].trim(), column: m.index };
}

/**
 * Path completion: the path typed so far when the cursor is inside a path in
 * HTML (src=, href=), CSS (url(...)) or Markdown (](...)), or null. Absolute
 * and web paths (/x, http:, #x, data:) are left alone.
 */
export function typedPath(before: string, languageId: string): string | null {
  const patterns: RegExp[] =
    languageId === 'html' || languageId === 'vue' || languageId === 'svelte'
      ? [/\b(?:src|href|srcset|poster|data)\s*=\s*["']([^"']*)$/i]
      : languageId === 'css' || languageId === 'scss' || languageId === 'less'
        ? [/url\(\s*["']?([^"')]*)$/i, /@import\s+["']([^"']*)$/i]
        : languageId === 'markdown'
          ? [/\]\(([^)\s]*)$/]
          : [];
  for (const p of patterns) {
    const m = p.exec(before);
    if (!m) continue;
    const typed = m[1];
    if (/^([a-z]+:|\/|#)/i.test(typed)) return null;
    return typed;
  }
  return null;
}

/** The folder to list for a typed path, relative to the file's folder, and the name typed so far. */
export function folderToList(fileDir: string, typed: string, sep: string): { dir: string; partial: string } {
  const slash = Math.max(typed.lastIndexOf('/'), typed.lastIndexOf('\\'));
  const dirPart = slash >= 0 ? typed.slice(0, slash) : '';
  const partial = slash >= 0 ? typed.slice(slash + 1) : typed;
  const parts = [fileDir, ...dirPart.split(/[\\/]/).filter((p) => p && p !== '.')];
  const stack: string[] = [];
  for (const p of parts.join(sep).split(/[\\/]/)) {
    if (p === '..' && stack.length > 1) stack.pop();
    else if (p !== '..') stack.push(p);
  }
  return { dir: stack.join(sep), partial };
}

export interface Bookmark {
  file: string;
  line: number;
}

/** Adds the line's bookmark, or removes it if there is one. */
export function toggleBookmark(list: readonly Bookmark[], file: string, line: number): Bookmark[] {
  return list.some((b) => b.file === file && b.line === line)
    ? list.filter((b) => !(b.file === file && b.line === line))
    : [...list, { file, line }].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/** The next (or previous) bookmark from a place, across files, wrapping around. */
export function nextBookmark(list: readonly Bookmark[], file: string, line: number, back = false): Bookmark | null {
  if (list.length === 0) return null;
  const sorted = [...list].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const after = (b: Bookmark) => b.file.localeCompare(file) > 0 || (b.file === file && b.line > line);
  const before = (b: Bookmark) => b.file.localeCompare(file) < 0 || (b.file === file && b.line < line);
  return back ? ([...sorted].reverse().find(before) ?? sorted[sorted.length - 1]) : (sorted.find(after) ?? sorted[0]);
}
