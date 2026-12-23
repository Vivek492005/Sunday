import { describe, expect, it } from 'vitest';
import { formatSqlText } from './sqlEditor';

describe('formatSqlText (sql-formatter)', () => {
  it('formats with the given indentation and keeps keyword case', () => {
    const r = formatSqlText('select id, name from users where id = 1', { dialect: 'sql', tabSize: 4, insertSpaces: true });
    expect(r).toEqual({ ok: true, text: 'select\n    id,\n    name\nfrom\n    users\nwhere\n    id = 1' });
  });

  it('uses tabs when the file does', () => {
    const r = formatSqlText('SELECT a FROM t', { dialect: 'sql', tabSize: 2, insertSpaces: false });
    expect(r.ok && r.text).toBe('SELECT\n\ta\nFROM\n\tt');
  });

  it("keeps the file's final newline (LF or CRLF) and adds none", () => {
    const lf = formatSqlText('SELECT a FROM t\n', { dialect: 'sql', tabSize: 2, insertSpaces: true });
    expect(lf.ok && lf.text.endsWith('t\n')).toBe(true);
    const crlf = formatSqlText('SELECT a FROM t\r\n', { dialect: 'sql', tabSize: 2, insertSpaces: true });
    expect(crlf.ok && crlf.text.endsWith('t\r\n')).toBe(true);
    const none = formatSqlText('SELECT a FROM t', { dialect: 'sql', tabSize: 2, insertSpaces: true });
    expect(none.ok && none.text.endsWith('t')).toBe(true);
  });

  it('follows the dialect (PostgreSQL casts, T-SQL brackets)', () => {
    const pg = formatSqlText("SELECT '1'::int", { dialect: 'postgresql', tabSize: 2, insertSpaces: true });
    expect(pg.ok && pg.text).toContain("'1'::int");
    const ts = formatSqlText('SELECT [first name] FROM [People]', { dialect: 'transactsql', tabSize: 2, insertSpaces: true });
    expect(ts.ok && ts.text).toContain('[first name]');
  });

  it('gives a one-line reason for SQL it cannot parse', () => {
    const r = formatSqlText('SELECT (a FROM t', { dialect: 'sql', tabSize: 2, insertSpaces: true });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatch(/^Parse error/);
      expect(r.error).not.toContain('\n');
    }
  });

  it('falls back to standard SQL for an unknown dialect', () => {
    const r = formatSqlText('SELECT a FROM t', { dialect: 'nope', tabSize: 2, insertSpaces: true });
    expect(r.ok).toBe(true);
  });
});
