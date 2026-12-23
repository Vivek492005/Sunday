/**
 * Spell check in the editor, the parts with no Monaco in them: which files
 * are checked, problems as markers, and the words a user or project added.
 * spellEditor.ts wires them into Monaco.
 */

/** Monaco language ids spell-checked, and the id cspell knows each by. */
export const SPELL_LANGUAGES: Readonly<Record<string, string>> = {
  markdown: 'markdown',
  plaintext: 'plaintext',
  typescript: 'typescript',
  javascript: 'javascript',
  python: 'python',
  html: 'html',
  css: 'css',
  scss: 'scss',
  less: 'less',
  json: 'json',
  yaml: 'yaml',
  go: 'go',
  rust: 'rust',
  java: 'java',
  c: 'c',
  cpp: 'cpp',
  csharp: 'csharp',
  php: 'php',
  ruby: 'ruby',
  shell: 'shellscript',
  vue: 'vue',
  svelte: 'svelte',
};

/** Larger files are left alone: checking them as you type would lag. */
export const SPELL_MAX_CHARS = 500_000;

/** Monaco's MarkerSeverity.Info (kept here so tests need no Monaco). */
export const MARKER_INFO = 2;

export interface SpellIssue {
  /** UTF-16 offset of the word in the text checked. */
  offset: number;
  word: string;
  suggestions: string[];
}

/** The words the user added (Settings > Spell check: words), one list. */
export function parseWords(setting: unknown): string[] {
  const raw = Array.isArray(setting) ? setting.join(' ') : typeof setting === 'string' ? setting : '';
  return [...new Set(raw.split(/[\s,]+/).map((w) => w.trim()).filter(Boolean))];
}

/** The setting's value with one more word (kept as the user wrote the rest). */
export function addWord(setting: unknown, word: string): string {
  const words = parseWords(setting);
  if (!words.includes(word)) words.push(word);
  return words.join(', ');
}

export interface SpellMarker {
  severity: number;
  message: string;
  source: 'spell';
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

/** A problem as a Monaco marker; `positionAt` turns an offset into a line and column (1-based). */
export function issueMarker(issue: SpellIssue, positionAt: (offset: number) => { lineNumber: number; column: number }): SpellMarker {
  const a = positionAt(issue.offset);
  const b = positionAt(issue.offset + issue.word.length);
  return {
    severity: MARKER_INFO,
    message: `"${issue.word}": Unknown word.`,
    source: 'spell',
    startLineNumber: a.lineNumber,
    startColumn: a.column,
    endLineNumber: b.lineNumber,
    endColumn: b.column,
  };
}
