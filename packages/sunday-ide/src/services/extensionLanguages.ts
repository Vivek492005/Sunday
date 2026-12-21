/**
 * Declarative language contributions of VS Code extensions, turned into what
 * the editor takes:
 *  - a language configuration (comments, brackets, auto-closing pairs,
 *    indentation, folding markers, on-enter rules) in Monaco's shape,
 *  - file-name lookups that languageMap falls back to,
 *  - snippet completions,
 *  - one theme scope per TextMate token.
 *
 * Pure: no Monaco import, so all of it runs under vitest. The Monaco wiring
 * lives in extensionContributionsService.ts.
 */

/** A pattern as language-configuration.json writes it. */
type RawRegex = string | { pattern?: unknown; flags?: unknown };

/** Monaco's IndentAction values: None, Indent, IndentOutdent, Outdent. */
export const INDENT_ACTION: Readonly<Record<string, number>> = {
  none: 0,
  indent: 1,
  indentoutdent: 2,
  outdent: 3,
};

/** The parts of monaco.languages.LanguageConfiguration an extension can set. */
export interface LanguageConfig {
  comments?: { lineComment?: string; blockComment?: [string, string] };
  brackets?: [string, string][];
  autoClosingPairs?: { open: string; close: string; notIn?: string[] }[];
  surroundingPairs?: { open: string; close: string }[];
  autoCloseBefore?: string;
  wordPattern?: RegExp;
  indentationRules?: {
    increaseIndentPattern: RegExp;
    decreaseIndentPattern: RegExp;
    indentNextLinePattern?: RegExp;
    unIndentedLinePattern?: RegExp;
  };
  folding?: { offSide?: boolean; markers?: { start: RegExp; end: RegExp } };
  onEnterRules?: {
    beforeText: RegExp;
    afterText?: RegExp;
    previousLineText?: RegExp;
    action: { indentAction: number; appendText?: string; removeText?: number };
  }[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPair = (v: unknown): v is [string, string] =>
  Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string';

/**
 * Builds a RegExp the way VS Code does: a string is the pattern, an object
 * carries pattern and flags. Patterns only TextMate's Oniguruma understands
 * fail here and are reported, never thrown.
 */
function toRegex(raw: unknown, where: string, problems: string[]): RegExp | undefined {
  if (raw === undefined || raw === null) return undefined;
  const value = raw as RawRegex;
  const pattern = typeof value === 'string' ? value : isObject(value) ? value.pattern : undefined;
  const flags = isObject(value) && typeof value.flags === 'string' ? value.flags : '';
  if (typeof pattern !== 'string') {
    problems.push(`${where} is not a pattern`);
    return undefined;
  }
  try {
    return new RegExp(pattern, flags);
  } catch {
    problems.push(`${where} is not a pattern this editor can use`);
    return undefined;
  }
}

/** [open, close] or { open, close, notIn } (notIn may be one string). */
function toPairs(raw: unknown, withNotIn: boolean): { open: string; close: string; notIn?: string[] }[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: { open: string; close: string; notIn?: string[] }[] = [];
  for (const item of raw) {
    if (isPair(item)) {
      out.push({ open: item[0], close: item[1] });
    } else if (isObject(item) && typeof item.open === 'string' && typeof item.close === 'string') {
      const pair: { open: string; close: string; notIn?: string[] } = { open: item.open, close: item.close };
      if (withNotIn) {
        const notIn = typeof item.notIn === 'string' ? [item.notIn] : Array.isArray(item.notIn) ? item.notIn.filter((n): n is string => typeof n === 'string') : [];
        if (notIn.length > 0) pair.notIn = notIn;
      }
      out.push(pair);
    }
  }
  return out;
}

/**
 * Converts an extension's language-configuration.json (already parsed) into
 * Monaco's LanguageConfiguration. Anything malformed is left out and named in
 * `problems`, so one bad pattern never costs the rest of the file.
 */
export function toLanguageConfig(raw: unknown): { config: LanguageConfig; problems: string[] } {
  const config: LanguageConfig = {};
  const problems: string[] = [];
  if (!isObject(raw)) return { config, problems: raw === undefined || raw === null ? [] : ['the language configuration is not an object'] };

  if (isObject(raw.comments)) {
    const comments: NonNullable<LanguageConfig['comments']> = {};
    const line = raw.comments.lineComment;
    // Newer VS Code writes { comment, noIndent }; older a plain string.
    if (typeof line === 'string') comments.lineComment = line;
    else if (isObject(line) && typeof line.comment === 'string') comments.lineComment = line.comment;
    if (isPair(raw.comments.blockComment)) comments.blockComment = [raw.comments.blockComment[0], raw.comments.blockComment[1]];
    if (comments.lineComment !== undefined || comments.blockComment) config.comments = comments;
  }

  if (Array.isArray(raw.brackets)) config.brackets = raw.brackets.filter(isPair).map((p) => [p[0], p[1]]);
  const auto = toPairs(raw.autoClosingPairs, true);
  if (auto) config.autoClosingPairs = auto;
  const surround = toPairs(raw.surroundingPairs, false);
  if (surround) config.surroundingPairs = surround.map(({ open, close }) => ({ open, close }));
  if (typeof raw.autoCloseBefore === 'string') config.autoCloseBefore = raw.autoCloseBefore;

  const word = toRegex(raw.wordPattern, 'wordPattern', problems);
  if (word) config.wordPattern = word;

  if (isObject(raw.indentationRules)) {
    const r = raw.indentationRules;
    const increase = toRegex(r.increaseIndentPattern, 'indentationRules.increaseIndentPattern', problems);
    const decrease = toRegex(r.decreaseIndentPattern, 'indentationRules.decreaseIndentPattern', problems);
    // Monaco needs both; VS Code drops the rules when either is unusable.
    if (increase && decrease) {
      config.indentationRules = { increaseIndentPattern: increase, decreaseIndentPattern: decrease };
      const next = toRegex(r.indentNextLinePattern, 'indentationRules.indentNextLinePattern', problems);
      const unindented = toRegex(r.unIndentedLinePattern, 'indentationRules.unIndentedLinePattern', problems);
      if (next) config.indentationRules.indentNextLinePattern = next;
      if (unindented) config.indentationRules.unIndentedLinePattern = unindented;
    }
  }

  if (isObject(raw.folding)) {
    const folding: NonNullable<LanguageConfig['folding']> = {};
    if (typeof raw.folding.offSide === 'boolean') folding.offSide = raw.folding.offSide;
    if (isObject(raw.folding.markers)) {
      const start = toRegex(raw.folding.markers.start, 'folding.markers.start', problems);
      const end = toRegex(raw.folding.markers.end, 'folding.markers.end', problems);
      if (start && end) folding.markers = { start, end };
    }
    if (folding.offSide !== undefined || folding.markers) config.folding = folding;
  }

  if (Array.isArray(raw.onEnterRules)) {
    const rules: NonNullable<LanguageConfig['onEnterRules']> = [];
    raw.onEnterRules.forEach((rule, i) => {
      if (!isObject(rule) || !isObject(rule.action)) return;
      const where = `onEnterRules[${i}]`;
      const indent = typeof rule.action.indent === 'string' ? INDENT_ACTION[rule.action.indent.toLowerCase()] : undefined;
      if (indent === undefined) {
        problems.push(`${where}.action.indent is not none, indent, indentOutdent or outdent`);
        return;
      }
      const beforeText = toRegex(rule.beforeText, `${where}.beforeText`, problems);
      if (!beforeText) return;
      const out: NonNullable<LanguageConfig['onEnterRules']>[number] = { beforeText, action: { indentAction: indent } };
      const afterText = toRegex(rule.afterText, `${where}.afterText`, problems);
      const previousLineText = toRegex(rule.previousLineText, `${where}.previousLineText`, problems);
      if (afterText) out.afterText = afterText;
      if (previousLineText) out.previousLineText = previousLineText;
      if (typeof rule.action.appendText === 'string') out.action.appendText = rule.action.appendText;
      if (typeof rule.action.removeText === 'number') out.action.removeText = rule.action.removeText;
      rules.push(out);
    });
    if (rules.length > 0) config.onEnterRules = rules;
  }

  return { config, problems };
}

/** What a contributed language declares about the files it owns. */
export interface FileClaims {
  id: string;
  extensions: string[];
  filenames: string[];
}

/** Extension-contributed file lookups, consulted after Sunday's own tables. */
export interface FileLanguageTables {
  /** Lower-case file names, e.g. "justfile". */
  byFileName: Record<string, string>;
  /** Lower-case suffixes with their dot, longest first, e.g. ".d.foo", ".foo". */
  bySuffix: [string, string][];
}

/** The first contribution to claim a suffix or name keeps it, as in VS Code. */
export function fileLanguageTables(languages: readonly FileClaims[]): FileLanguageTables {
  const byFileName: Record<string, string> = {};
  const suffixes = new Map<string, string>();
  for (const lang of languages) {
    for (const name of lang.filenames) {
      const key = name.toLowerCase();
      if (key && !(key in byFileName)) byFileName[key] = lang.id;
    }
    for (const ext of lang.extensions) {
      const key = ext.toLowerCase();
      if (key && !suffixes.has(key)) suffixes.set(key, lang.id);
    }
  }
  const bySuffix = [...suffixes.entries()].sort((a, b) => b[0].length - a[0].length);
  return { byFileName, bySuffix };
}

/** The language an extension gives a file name, or null. */
export function languageFromTables(tables: FileLanguageTables, fileName: string): string | null {
  const lower = fileName.toLowerCase();
  const byName = tables.byFileName[lower];
  if (byName) return byName;
  for (const [suffix, id] of tables.bySuffix) {
    if (lower.endsWith(suffix) && lower.length > suffix.length) return id;
  }
  return null;
}

/** A snippet as electron/extensionContributions.ts reads it. */
export interface SnippetEntry {
  extensionId: string;
  /** Language ids, or ['*'] for every language. */
  languages: string[];
  name: string;
  prefixes: string[];
  body: string;
  description: string;
}

/** One completion item, before Monaco's range and kind are added. */
export interface SnippetSuggestion {
  label: string;
  /** VS Code snippet syntax, which Monaco's snippet parser shares. */
  insertText: string;
  detail: string;
  documentation: string;
}

/** The snippets that complete in a language: one suggestion per prefix. */
export function snippetSuggestions(snippets: readonly SnippetEntry[], languageId: string): SnippetSuggestion[] {
  const out: SnippetSuggestion[] = [];
  for (const s of snippets) {
    if (!s.languages.includes(languageId) && !s.languages.includes('*')) continue;
    for (const prefix of s.prefixes) {
      out.push({
        label: prefix,
        insertText: s.body,
        detail: s.description ? `${s.name}: ${s.description}` : s.name,
        documentation: s.body,
      });
    }
  }
  return out;
}

/**
 * The one scope a TextMate token is coloured by. Monaco themes match one
 * dotted token name, while VS Code matches the whole scope stack, so this
 * picks the deepest scope that says what the text is:
 *  - meta.*, source.* and text.* only describe structure and are skipped;
 *  - the quotes and comment markers (punctuation.definition.*) take the
 *    colour of the string or comment around them, as they do in VS Code.
 * Returns '' when nothing fits, which gets the default text colour.
 */
export function tokenScope(scopes: readonly string[]): string {
  const meaningful = scopes.filter((s) => !/^(meta|source|text)\./.test(s) && s !== 'source' && s !== 'text');
  if (meaningful.length === 0) return '';
  const deepest = meaningful[meaningful.length - 1]!;
  if (deepest.startsWith('punctuation.definition.')) {
    for (let i = meaningful.length - 2; i >= 0; i--) {
      const s = meaningful[i]!;
      if (s.startsWith('string') || s.startsWith('comment')) return s;
    }
  }
  return deepest;
}

/** What Sunday actually uses from one enabled extension. */
export interface UsedContributions {
  themes: number;
  snippets: number;
  /** Languages it adds that Sunday did not have. */
  languages: number;
  /** Grammars that colour those languages. */
  grammars: number;
  /** It has code of its own (package.json "main" or "browser"). */
  runsCode: boolean;
}

/**
 * The line under an installed extension: what it adds, and a note when its
 * own code does not run or nothing of it is used. Languages Sunday already
 * has are not counted, because Sunday keeps its own colours and settings.
 */
export function describeUse(u: UsedContributions): { adds: string | null; note: string | null } {
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const parts: string[] = [];
  if (u.themes > 0) parts.push(count(u.themes, 'colour theme', 'colour themes'));
  if (u.snippets > 0) parts.push(count(u.snippets, 'snippet', 'snippets'));
  if (u.languages > 0) parts.push(count(u.languages, 'language', 'languages'));
  if (u.grammars > 0) parts.push('syntax colours');
  const adds = parts.length > 0 ? `Adds ${parts.join(' · ')}` : null;
  let note: string | null = null;
  if (u.runsCode) note = adds ? 'Its own code does not run in Sunday.' : 'Needs its own code to run, which Sunday does not do.';
  else if (!adds) note = 'Adds nothing Sunday uses.';
  return { adds, note };
}
