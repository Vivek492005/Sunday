import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuffFormatResult } from '../../electron/preload';

const settings = { pythonFormatWithRuff: true };
vi.mock('./settingsService', () => ({ currentSettings: () => settings }));

const { formatFailureMessage, formattingEdits, registerPythonFormatter } = await import('./pythonFormat');

const FULL = { startLineNumber: 1, startColumn: 1, endLineNumber: 2, endColumn: 1 };

describe('formattingEdits', () => {
  it('replaces the document when Ruff changed it, and does nothing otherwise', () => {
    expect(formattingEdits('x=1\n', 'x = 1\n', FULL)).toEqual([{ range: FULL, text: 'x = 1\n' }]);
    expect(formattingEdits('x = 1\n', 'x = 1\n', FULL)).toEqual([]);
  });
  it('names Ruff in the failure message', () => {
    expect(formatFailureMessage('Failed to parse m.py:1:7: x')).toBe('Ruff could not format this file: Failed to parse m.py:1:7: x');
  });
});

describe('the Python formatting provider', () => {
  type Provider = { displayName?: string; provideDocumentFormattingEdits: (model: unknown) => Promise<unknown> };
  let provider: Provider | null = null;
  let language = '';
  const shown: string[] = [];
  let model: {
    text: string;
    version: number;
    disposed: boolean;
    uri: { fsPath: string };
    getValue(): string;
    getVersionId(): number;
    isDisposed(): boolean;
    getFullModelRange(): typeof FULL;
  };
  const editor = {
    getModel: () => model,
    getPosition: () => ({ lineNumber: 1, column: 1 }),
    getContribution: () => ({ showMessage: (m: string) => shown.push(m) }),
  };
  const monaco = {
    languages: {
      registerDocumentFormattingEditProvider: (lang: string, p: Provider) => {
        language = lang;
        provider = p;
        return { dispose() {} };
      },
    },
    editor: { getEditors: () => [editor] },
  };
  let reply: RuffFormatResult = { ok: true, text: 'x = 1\n', via: 'bundled' };
  const calls: [string, string][] = [];
  const api = {
    python: async (filePath: string, text: string) => {
      calls.push([filePath, text]);
      return reply;
    },
  };

  beforeEach(() => {
    settings.pythonFormatWithRuff = true;
    shown.length = 0;
    calls.length = 0;
    model = {
      text: 'x=1\n',
      version: 1,
      disposed: false,
      uri: { fsPath: 'C:\\proj\\m.py' },
      getValue() { return this.text; },
      getVersionId() { return this.version; },
      isDisposed() { return this.disposed; },
      getFullModelRange: () => FULL,
    };
    if (!provider) registerPythonFormatter(monaco as never, api);
  });

  it('is registered once, for python, as Ruff', () => {
    registerPythonFormatter(monaco as never, api);
    expect(language).toBe('python');
    expect(provider?.displayName).toBe('Ruff');
  });

  it("sends the file's path and text, and applies Ruff's output", async () => {
    reply = { ok: true, text: 'x = 1\n', via: 'bundled' };
    expect(await provider!.provideDocumentFormattingEdits(model)).toEqual([{ range: FULL, text: 'x = 1\n' }]);
    expect(calls).toEqual([['C:\\proj\\m.py', 'x=1\n']]);
  });

  it('formats a notebook cell as Python next to its notebook, so that folder\'s Ruff settings apply', async () => {
    reply = { ok: true, text: 'x = 1\n', via: 'bundled' };
    const cell = { ...model, uri: { scheme: 'sunday-cell', path: `/${encodeURIComponent('C:\\proj\\data.ipynb')}/c1-0`, fsPath: '\\c1-0' } };
    expect(await provider!.provideDocumentFormattingEdits(cell)).toEqual([{ range: FULL, text: 'x = 1\n' }]);
    expect(calls).toEqual([['C:\\proj\\data.py', 'x=1\n']]);
  });

  it('does nothing when the setting is off', async () => {
    settings.pythonFormatWithRuff = false;
    expect(await provider!.provideDocumentFormattingEdits(model)).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('drops the edits when the file changed while Ruff ran', async () => {
    reply = { ok: true, text: 'x = 1\n', via: 'bundled' };
    const original = api.python;
    api.python = async () => {
      model.version = 2; // the user typed while Ruff ran
      return reply;
    };
    try {
      expect(await provider!.provideDocumentFormattingEdits(model)).toEqual([]);
    } finally {
      api.python = original;
    }
  });

  it('shows Ruff\'s error next to the cursor and changes nothing', async () => {
    reply = { ok: false, error: 'Failed to parse m.py:1:7: Expected a parameter' };
    expect(await provider!.provideDocumentFormattingEdits(model)).toEqual([]);
    expect(shown).toEqual(['Ruff could not format this file: Failed to parse m.py:1:7: Expected a parameter']);
  });
});
