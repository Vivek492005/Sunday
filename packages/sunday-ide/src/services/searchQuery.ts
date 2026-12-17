/**
 * Search options (Match Case, Match Whole Word, Use Regular Expression,
 * files to include / exclude) and the replacement they drive.
 *
 * Pure, with no Node or DOM imports, so the main process (replace on disk,
 * the search fallback) and the renderer (open editors, highlighting) find
 * exactly the same matches. Like ripgrep, a match never spans lines.
 */

export interface SearchOptions {
  regex?: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  /** Comma-separated globs, as typed ("src/**, *.ts"). */
  include?: string;
  exclude?: string;
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when an option changes what plain search finds. */
export function hasSearchOptions(o: SearchOptions | undefined): boolean {
  return !!o && !!(o.regex || o.caseSensitive || o.wholeWord || globList(o.include).length || globList(o.exclude).length);
}

/**
 * The query as a global RegExp. Whole word means no word character right
 * before or after the match, as ripgrep's --word-regexp. Throws SyntaxError
 * for an invalid regular expression.
 */
export function searchRegExp(query: string, o: SearchOptions = {}): RegExp {
  let source = o.regex ? query : escapeRegExp(query);
  if (o.wholeWord) source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  // The u flag (needed for \p{L}) only with Whole Word: without it, escapes
  // such as \- that ripgrep accepts stay valid here too.
  return new RegExp(source, `g${o.caseSensitive ? '' : 'i'}${o.wholeWord ? 'u' : ''}`);
}

/** Why the query cannot be searched (an invalid regular expression), or null. */
export function queryError(query: string, o: SearchOptions = {}): string | null {
  if (!query) return null;
  try {
    searchRegExp(query, o);
    return null;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // "Invalid regular expression: /(/giu: Unterminated group" -> the reason only.
    return `Invalid regular expression: ${msg.replace(/^Invalid regular expression: \/.*\/[a-z]*: /, '')}`;
  }
}

/** "src/**, *.ts" -> ["src/**", "*.ts"]. */
export function globList(s: string | undefined): string[] {
  return (s ?? '')
    .split(',')
    .map((g) => g.trim())
    .filter(Boolean);
}

/** Start and end of each match in one line, for highlighting. */
export function matchRanges(line: string, query: string, o: SearchOptions = {}): [number, number][] {
  if (!query) return [];
  let re: RegExp;
  try {
    re = searchRegExp(query, o);
  } catch {
    return [];
  }
  const out: [number, number][] = [];
  for (const m of line.matchAll(re)) {
    if (m[0].length === 0) continue;
    out.push([m.index ?? 0, (m.index ?? 0) + m[0].length]);
    if (out.length >= 100) break;
  }
  return out;
}

/**
 * What one match becomes. With regular expressions on, $1, $<name>, $& and
 * $$ work as in JavaScript's String.replace, and \n and \t insert a newline
 * and a tab (as in VS Code); without, the replacement is used exactly as typed.
 */
export function expandReplacement(m: RegExpMatchArray, line: string, replacement: string, o: SearchOptions): string {
  if (!o.regex) return replacement;
  const groups = m.length - 1;
  const at = m.index ?? 0;
  const text = replacement.replace(/\\(\\|n|t)/g, (_s, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : '\\'));
  return text.replace(/\$(\$|&|`|'|\d{1,2}|<[^>]*>)/g, (whole, t: string) => {
    if (t === '$') return '$';
    if (t === '&') return m[0];
    if (t === '`') return line.slice(0, at);
    if (t === "'") return line.slice(at + m[0].length);
    if (t.startsWith('<')) return m.groups ? (m.groups[t.slice(1, -1)] ?? '') : whole;
    // $12 is group 12 when there is one, else group 1 followed by "2".
    const two = Number(t);
    if (t.length === 2 && two >= 1 && two <= groups) return m[two] ?? '';
    const one = Number(t[0]);
    if (one >= 1 && one <= groups) return (m[one] ?? '') + t.slice(1);
    return whole;
  });
}

/** One line with every match replaced, and how many there were. */
function replaceLine(line: string, re: RegExp, replacement: string, o: SearchOptions): { text: string; count: number } {
  let count = 0;
  let out = '';
  let last = 0;
  for (const m of line.matchAll(re)) {
    const at = m.index ?? 0;
    out += line.slice(last, at) + expandReplacement(m, line, replacement, o);
    last = at + m[0].length;
    count += 1;
  }
  return count ? { text: out + line.slice(last), count } : { text: line, count: 0 };
}

/**
 * Replaces every match, line by line (a match never crosses a line end, and
 * line endings are kept as they are). Returns the new text and how many
 * matches were replaced. Throws SyntaxError for an invalid expression.
 */
export function replaceInText(text: string, query: string, o: SearchOptions, replacement: string): { text: string; count: number } {
  if (!query) return { text, count: 0 };
  const re = searchRegExp(query, o);
  let count = 0;
  const parts = text.split(/(\r\n|\n|\r)/);
  for (let i = 0; i < parts.length; i += 2) {
    const r = replaceLine(parts[i], re, replacement, o);
    if (!r.count) continue;
    count += r.count;
    parts[i] = r.text;
  }
  return { text: count ? parts.join('') : text, count };
}

/**
 * The same replacement for an editor: only the lines that change, by index,
 * so the editor applies them as one undoable edit and keeps the rest as is.
 */
export function replaceLines(
  lines: string[],
  query: string,
  o: SearchOptions,
  replacement: string,
): { edits: { index: number; text: string }[]; count: number } {
  const edits: { index: number; text: string }[] = [];
  if (!query) return { edits, count: 0 };
  const re = searchRegExp(query, o);
  let count = 0;
  lines.forEach((line, index) => {
    const r = replaceLine(line, re, replacement, o);
    if (!r.count) return;
    count += r.count;
    edits.push({ index, text: r.text });
  });
  return { edits, count };
}
