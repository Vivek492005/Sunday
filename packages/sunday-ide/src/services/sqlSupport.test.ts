import { describe, expect, it } from 'vitest';
import { bareName, blankCommentsAndStrings, sqlAliases, sqlCompletions, sqlDialect, sqlErrorMessage, sqlTables } from './sqlSupport';

const SCHEMA = `-- users of the shop
CREATE TABLE IF NOT EXISTS public.users (
  id SERIAL PRIMARY KEY,
  "email" TEXT NOT NULL,
  price NUMERIC(10, 2),
  PRIMARY KEY (id),
  CONSTRAINT email_unique UNIQUE (email)
);
ALTER TABLE users ADD COLUMN created_at TIMESTAMP;
ALTER TABLE users ADD CONSTRAINT c CHECK (price > 0);
SELECT * FROM orders o JOIN users AS u ON u.id = o.user_id;
`;

describe('sqlSupport', () => {
  it('bareName drops quotes and the schema part', () => {
    expect(bareName('public.users')).toBe('users');
    expect(bareName('"Order Items"')).toBe('Order Items');
    expect(bareName('[dbo].[People]')).toBe('People');
    expect(bareName('`t`')).toBe('t');
  });

  it('blanks comments and strings without moving offsets', () => {
    const text = "SELECT 'FROM x' -- FROM y\nFROM z /* JOIN w */";
    const out = blankCommentsAndStrings(text);
    expect(out).toHaveLength(text.length);
    expect(out).not.toMatch(/FROM x|FROM y|JOIN w/);
    expect(out).toContain('FROM z');
    expect(out.split('\n')).toHaveLength(2);
  });

  it('finds tables, their columns (not constraints), ALTER columns and used tables', () => {
    const tables = sqlTables(SCHEMA);
    expect(tables.map((t) => t.name)).toEqual(['users', 'orders']);
    expect(tables[0].columns).toEqual(['id', 'email', 'price', 'created_at']);
    expect(tables[1].columns).toEqual([]);
  });

  it('ignores tables named only in comments or strings', () => {
    expect(sqlTables("-- CREATE TABLE ghost (a INT)\nSELECT 'FROM nowhere';")).toEqual([]);
  });

  it('reads aliases with and without AS, and not keywords', () => {
    const a = sqlAliases(SCHEMA);
    expect(a.get('o')).toBe('orders');
    expect(a.get('u')).toBe('users');
    expect(sqlAliases('SELECT * FROM users WHERE id = 1').size).toBe(0);
  });

  it('offers the columns of a table or alias after a dot', () => {
    const src = SCHEMA + 'SELECT u.';
    expect(sqlCompletions(src, src.length).map((c) => c.label)).toEqual(['id', 'email', 'price', 'created_at']);
    const direct = SCHEMA + 'SELECT users.em';
    expect(sqlCompletions(direct, direct.length).every((c) => c.kind === 'column' && c.detail === 'users')).toBe(true);
    expect(sqlCompletions('SELECT nothing.', 15)).toEqual([]);
  });

  it('offers tables after FROM / JOIN / INTO / UPDATE', () => {
    for (const kw of ['FROM ', 'JOIN ', 'INSERT INTO ', 'UPDATE ']) {
      const src = SCHEMA + kw;
      expect(sqlCompletions(src, src.length)).toEqual([
        { label: 'users', kind: 'table' },
        { label: 'orders', kind: 'table' },
      ]);
    }
  });

  it('otherwise offers keywords in the typed case, then columns, then tables, each once', () => {
    const upper = sqlCompletions(SCHEMA + 'SEL', SCHEMA.length + 3);
    expect(upper[0]).toEqual({ label: 'SELECT', kind: 'keyword' });
    const lower = sqlCompletions(SCHEMA + 'sel', SCHEMA.length + 3);
    expect(lower[0]).toEqual({ label: 'select', kind: 'keyword' });
    const labels = upper.map((c) => c.label.toLowerCase());
    expect(new Set(labels).size).toBe(labels.length);
    expect(upper.findIndex((c) => c.label === 'email')).toBeLessThan(upper.findIndex((c) => c.label === 'orders'));
  });

  it('chooses a dialect sql-formatter knows, else standard SQL', () => {
    expect(sqlDialect('postgresql', ['sql', 'postgresql'])).toBe('postgresql');
    expect(sqlDialect('oracle', ['sql', 'postgresql'])).toBe('sql');
    expect(sqlDialect(undefined, ['sql'])).toBe('sql');
  });

  it('keeps only the first line of a formatter error', () => {
    expect(sqlErrorMessage(new Error('Parse error at token: ) at line 1 column 9\nUnexpected RPAREN\n...'))).toBe('Parse error at token: ) at line 1 column 9');
    expect(sqlErrorMessage(new Error(''))).toBe('could not format this SQL');
  });
});
