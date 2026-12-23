/**
 * Sunday's own SQL help, with no database connection: completion for SQL
 * keywords and for the tables and columns the file itself names (CREATE
 * TABLE, ALTER TABLE ... ADD, FROM/JOIN/INTO/UPDATE), with aliases
 * (`FROM users u` then `u.` offers the columns of users). Pure: no Monaco.
 */

export const SQL_KEYWORDS = [
  'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE', 'TABLE', 'VIEW',
  'INDEX', 'DROP', 'ALTER', 'ADD', 'COLUMN', 'PRIMARY', 'KEY', 'FOREIGN', 'REFERENCES', 'JOIN', 'INNER', 'LEFT',
  'RIGHT', 'FULL', 'OUTER', 'CROSS', 'ON', 'AS', 'AND', 'OR', 'NOT', 'NULL', 'IS', 'IN', 'EXISTS', 'BETWEEN',
  'LIKE', 'ORDER', 'BY', 'GROUP', 'HAVING', 'LIMIT', 'OFFSET', 'DISTINCT', 'UNION', 'ALL', 'CASE', 'WHEN', 'THEN',
  'ELSE', 'END', 'DEFAULT', 'UNIQUE', 'CHECK', 'CONSTRAINT', 'WITH', 'RETURNING', 'BEGIN', 'COMMIT', 'ROLLBACK',
  'INTEGER', 'BIGINT', 'TEXT', 'VARCHAR', 'BOOLEAN', 'DATE', 'TIMESTAMP', 'NUMERIC', 'DECIMAL', 'REAL', 'SERIAL',
  'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'COALESCE', 'ASC', 'DESC', 'IF', 'TRUNCATE', 'CASCADE',
];

export interface SqlTable {
  name: string;
  columns: string[];
}

export interface SqlCompletion {
  label: string;
  kind: 'keyword' | 'table' | 'column';
  /** For a column: its table. */
  detail?: string;
}

/** Words that start a table constraint, not a column, inside CREATE TABLE ( ... ). */
const CONSTRAINT_START = /^(PRIMARY|FOREIGN|UNIQUE|CHECK|CONSTRAINT|KEY|INDEX|EXCLUDE)\b/i;
const IDENT = String.raw`(?:"[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\]|[A-Za-z_][\w$]*)`;
const QUALIFIED = String.raw`${IDENT}(?:\s*\.\s*${IDENT})*`;

/** A name without its quotes, and without the schema part (`public.users` is `users`). */
export function bareName(name: string): string {
  const last = new RegExp('(' + IDENT + ')\\s*$').exec(name.trim())?.[1] ?? name.trim();
  return last.replace(/^["`[]|["`\]]$/g, '');
}

/** The text with comments and string literals blanked out (same length, so offsets still match). */
export function blankCommentsAndStrings(text: string): string {
  return text.replace(/--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:[^']|'')*(?:'|$)/g, (m) => m.replace(/[^\n]/g, ' '));
}

/** The text inside the parenthesis that opens at `open`, or null when it never closes. */
function parenBody(text: string, open: number): string | null {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(open + 1, i);
  }
  return null;
}

/** Split on commas that are not inside parentheses (`NUMERIC(10, 2)` stays whole). */
function topLevelParts(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '(') depth++;
    else if (body[i] === ')') depth--;
    else if (body[i] === ',' && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** Every table the file creates, alters or uses, with the columns it declares. */
export function sqlTables(source: string): SqlTable[] {
  const text = blankCommentsAndStrings(source);
  const tables = new Map<string, SqlTable>();
  const table = (raw: string): SqlTable => {
    const name = bareName(raw);
    const key = name.toLowerCase();
    let t = tables.get(key);
    if (!t) tables.set(key, (t = { name, columns: [] }));
    return t;
  };
  const addColumn = (t: SqlTable, raw: string) => {
    const col = bareName(raw);
    if (!t.columns.some((c) => c.toLowerCase() === col.toLowerCase())) t.columns.push(col);
  };
  const create = new RegExp(String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${QUALIFIED})\s*\(`, 'gi');
  for (const m of text.matchAll(create)) {
    const t = table(m[1]);
    const body = parenBody(text, (m.index ?? 0) + m[0].length - 1);
    for (const part of topLevelParts(body ?? '')) {
      if (CONSTRAINT_START.test(part)) continue;
      const col = new RegExp(`^(${IDENT})`).exec(part);
      if (col) addColumn(t, col[1]);
    }
  }
  const alter = new RegExp(String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(${QUALIFIED})\s+ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(${IDENT})`, 'gi');
  for (const m of text.matchAll(alter)) {
    if (!CONSTRAINT_START.test(m[2])) addColumn(table(m[1]), m[2]);
  }
  const used = new RegExp(String.raw`\b(?:FROM|JOIN|INTO|UPDATE)\s+(${QUALIFIED})`, 'gi');
  for (const m of text.matchAll(used)) {
    if (!/^(SELECT|WITH|LATERAL)$/i.test(m[1])) table(m[1]);
  }
  return [...tables.values()];
}

/** Aliases the text gives tables: `FROM users u`, `JOIN orders AS o`. */
export function sqlAliases(source: string): Map<string, string> {
  const text = blankCommentsAndStrings(source);
  const out = new Map<string, string>();
  const re = new RegExp(String.raw`\b(?:FROM|JOIN)\s+(${QUALIFIED})\s+(?:AS\s+)?(${IDENT})`, 'gi');
  for (const m of text.matchAll(re)) {
    const alias = bareName(m[2]);
    if (SQL_KEYWORDS.includes(alias.toUpperCase())) continue;
    out.set(alias.toLowerCase(), bareName(m[1]));
  }
  return out;
}

/** Keywords in the case the user is typing: lower case when the word so far is. */
function keywordCase(word: string): (k: string) => string {
  return word && word === word.toLowerCase() ? (k) => k.toLowerCase() : (k) => k;
}

/**
 * Completions at `offset`: after `name.` the columns of that table (or alias);
 * after FROM/JOIN/INTO/UPDATE/TABLE the tables; otherwise keywords, then
 * columns, then tables. Each label is offered once.
 */
export function sqlCompletions(source: string, offset: number): SqlCompletion[] {
  const before = blankCommentsAndStrings(source).slice(0, offset);
  const tables = sqlTables(source);
  const find = (name: string) => tables.find((t) => t.name.toLowerCase() === name.toLowerCase());
  const dot = new RegExp(String.raw`(${IDENT})\s*\.\s*[\w$]*$`).exec(before);
  if (dot) {
    const name = bareName(dot[1]);
    const t = find(sqlAliases(source).get(name.toLowerCase()) ?? name);
    return t ? t.columns.map((c) => ({ label: c, kind: 'column', detail: t.name })) : [];
  }
  const word = /[\w$]*$/.exec(before)?.[0] ?? '';
  if (/\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+[\w$]*$/i.test(before)) {
    return tables.map((t) => ({ label: t.name, kind: 'table' }));
  }
  const seen = new Set<string>();
  const out: SqlCompletion[] = [];
  const push = (c: SqlCompletion) => {
    const key = c.label.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(c);
  };
  const kc = keywordCase(word);
  for (const k of SQL_KEYWORDS) push({ label: kc(k), kind: 'keyword' });
  for (const t of tables) for (const c of t.columns) push({ label: c, kind: 'column', detail: t.name });
  for (const t of tables) push({ label: t.name, kind: 'table' });
  return out;
}

/** SQL dialects Settings > Formatting offers (sql-formatter's names). */
export const SQL_DIALECTS = ['sql', 'postgresql', 'mysql', 'mariadb', 'sqlite', 'transactsql', 'plsql', 'bigquery', 'snowflake'] as const;

/** The dialect to format with: the setting when sql-formatter knows it, otherwise standard SQL. */
export function sqlDialect(setting: unknown, supported: readonly string[]): string {
  return typeof setting === 'string' && supported.includes(setting) ? setting : 'sql';
}

/** The first line of a formatter error, without sql-formatter's long token dump. */
export function sqlErrorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.split('\n')[0].trim() || 'could not format this SQL';
}
