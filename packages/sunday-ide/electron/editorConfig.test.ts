import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanEditorConfig, editorConfigFor } from './editorConfig.js';

// The copy Sunday ships (scripts/fetch-lang-servers.mjs installs it; npm test runs that first).
const LIB = fileURLToPath(new URL('../vendor/lang-servers/node_modules/editorconfig/lib/index.js', import.meta.url));
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('cleanEditorConfig', () => {
  it('keeps the known properties with allowed values', () => {
    expect(
      cleanEditorConfig({ indent_style: 'Space', indent_size: '4', tab_width: 8, end_of_line: 'CRLF', trim_trailing_whitespace: 'true', insert_final_newline: false, charset: 'utf-8', root: true }),
    ).toEqual({ indent_style: 'space', indent_size: 4, tab_width: 8, end_of_line: 'crlf', trim_trailing_whitespace: true, insert_final_newline: false });
    expect(cleanEditorConfig({ indent_size: 'tab' })).toEqual({ indent_size: 'tab' });
  });

  it('drops values the specification does not allow, and "unset"', () => {
    expect(
      cleanEditorConfig({ indent_style: 'both', indent_size: 0, tab_width: 99, end_of_line: 'cr', trim_trailing_whitespace: 'yes', insert_final_newline: 'unset' }),
    ).toEqual({});
    expect(cleanEditorConfig({ indent_size: '2.5', tab_width: -1 })).toEqual({});
  });
});

describe('editorConfigFor (the real editorconfig parser)', () => {
  const project = () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sunday-ec-'));
    dirs.push(dir);
    mkdirSync(path.join(dir, 'src', 'legacy'), { recursive: true });
    writeFileSync(
      path.join(dir, '.editorconfig'),
      'root = true\n\n[*]\nindent_style = space\nindent_size = 2\nend_of_line = lf\ninsert_final_newline = true\n\n[*.py]\nindent_size = 4\n\n[Makefile]\nindent_style = tab\n',
    );
    writeFileSync(path.join(dir, 'src', 'legacy', '.editorconfig'), '[*.js]\nindent_style = tab\ntab_width = 8\nend_of_line = crlf\ninsert_final_newline = unset\n');
    return dir;
  };

  it('applies sections by file name, nearest file last', async () => {
    const dir = project();
    expect(await editorConfigFor(path.join(dir, 'app.ts'), LIB)).toEqual({ indent_style: 'space', indent_size: 2, tab_width: 2, end_of_line: 'lf', insert_final_newline: true });
    expect(await editorConfigFor(path.join(dir, 'tool.py'), LIB)).toMatchObject({ indent_size: 4 });
    expect(await editorConfigFor(path.join(dir, 'Makefile'), LIB)).toMatchObject({ indent_style: 'tab' });
    const legacy = await editorConfigFor(path.join(dir, 'src', 'legacy', 'old.js'), LIB);
    expect(legacy).toMatchObject({ indent_style: 'tab', tab_width: 8, end_of_line: 'crlf' });
    expect(legacy.insert_final_newline).toBeUndefined();
  });

  it('gives nothing when the library cannot be loaded', async () => {
    expect(await editorConfigFor(path.join(tmpdir(), 'a.ts'), path.join(tmpdir(), 'no-such-lib.js'))).toEqual({});
  });
});
