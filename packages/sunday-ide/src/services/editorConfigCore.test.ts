import { describe, expect, it } from 'vitest';
import { editorConfigIndentation, editorConfigSaveRules, isEditorConfigFile } from './editorConfigCore';

const current = { insertSpaces: true, tabSize: 4 };
const settings = { trimTrailingWhitespace: false, insertFinalNewline: false };

describe('editorConfigCore', () => {
  it('says nothing about indentation when the properties do not', () => {
    expect(editorConfigIndentation({ end_of_line: 'lf' }, current)).toBeNull();
  });

  it('follows indent_style, indent_size and tab_width as the specification defines them', () => {
    expect(editorConfigIndentation({ indent_style: 'tab' }, current)).toEqual({ insertSpaces: false, tabSize: 4, indentSize: 4 });
    expect(editorConfigIndentation({ indent_size: 2 }, current)).toEqual({ insertSpaces: true, tabSize: 2, indentSize: 2 });
    expect(editorConfigIndentation({ indent_style: 'space', indent_size: 2, tab_width: 8 }, current)).toEqual({ insertSpaces: true, tabSize: 8, indentSize: 2 });
    // indent_size "tab": as wide as tab_width.
    expect(editorConfigIndentation({ indent_style: 'tab', indent_size: 'tab', tab_width: 3 }, current)).toEqual({ insertSpaces: false, tabSize: 3, indentSize: 3 });
  });

  it('lets the properties override the save settings where they say something', () => {
    expect(editorConfigSaveRules({}, settings)).toEqual({ trimTrailingWhitespace: false, insertFinalNewline: false, eol: null });
    expect(editorConfigSaveRules({ trim_trailing_whitespace: true, insert_final_newline: true, end_of_line: 'crlf' }, settings)).toEqual({
      trimTrailingWhitespace: true,
      insertFinalNewline: true,
      eol: 'CRLF',
    });
    expect(editorConfigSaveRules({ insert_final_newline: false, end_of_line: 'lf' }, { trimTrailingWhitespace: true, insertFinalNewline: true })).toEqual({
      trimTrailingWhitespace: true,
      insertFinalNewline: false,
      eol: 'LF',
    });
  });

  it('knows an EditorConfig file by name', () => {
    expect(isEditorConfigFile('C:\\p\\.editorconfig')).toBe(true);
    expect(isEditorConfigFile('/p/sub/.editorconfig')).toBe(true);
    expect(isEditorConfigFile('/p/x.editorconfig.bak')).toBe(false);
    expect(isEditorConfigFile('/p/editorconfig')).toBe(false);
  });
});
