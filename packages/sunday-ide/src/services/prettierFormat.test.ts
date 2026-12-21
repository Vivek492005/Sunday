import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrettierFormatResult } from '../../electron/preload';

const settings = { formatWithPrettier: true };
vi.mock('./settingsService', () => ({ currentSettings: () => settings }));
const commands: Array<{ id: string; title: string; run: () => unknown }> = [];
vi.mock('./commands', () => ({ registerCommand: (c: { id: string; title: string; run: () => unknown }) => commands.push(c) }));

const { formatWithPrettier, prettierMessage, registerPrettierFormatter, PRETTIER_LANGUAGES } = await import('./prettierFormat');
const { formattersFor, formattingOnSave } = await import('./formatterRegistry');

const FULL = { startLineNumber: 1, startColumn: 1, endLineNumber: 2, endColumn: 1 };

const shown: string[] = [];
let model: {
  text: string;
  version: number;
  disposed: boolean;
  uri: { scheme: string; fsPath: string };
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
  languages: { registerDocumentFormattingEditProvider: () => ({ dispose() {} }) },
  editor: { getEditors: () => [editor] },
};

let replies: PrettierFormatResult[] = [];
let allowAnswer = true;
const calls: string[] = [];
const api = {
  prettier: async (filePath: string, text: string): Promise<PrettierFormatResult> => {
    calls.push(`format ${filePath} ${JSON.stringify(text)}`);
    return replies.shift() ?? { kind: 'unsupported' };
  },
  prettierAllow: async (folder: string, reason: string) => {
    calls.push(`allow ${folder} (${reason})`);
    return allowAnswer;
  },
  prettierForget: async () => {
    calls.push('forget');
    return true;
  },
};
const run = () => formatWithPrettier(monaco as never, api, model as never);

beforeEach(() => {
  settings.formatWithPrettier = true;
  shown.length = 0;
  calls.length = 0;
  replies = [];
  allowAnswer = true;
  model = {
    text: 'const a = {b:1}\n',
    version: 1,
    disposed: false,
    uri: { scheme: 'file', fsPath: '/proj/src/a.ts' },
    getValue() { return this.text; },
    getVersionId() { return this.version; },
    isDisposed() { return this.disposed; },
    getFullModelRange: () => FULL,
  };
});

describe('formatWithPrettier', () => {
  it("applies Prettier's output to the whole document (Monaco narrows it)", async () => {
    replies = [{ kind: 'formatted', text: 'const a = { b: 1 };\n', via: 'bundled' }];
    expect(await run()).toEqual([{ range: FULL, text: 'const a = { b: 1 };\n' }]);
    expect(calls).toEqual(['format /proj/src/a.ts "const a = {b:1}\\n"']);
  });

  it('changes nothing when the file is already formatted or ignored', async () => {
    replies = [{ kind: 'formatted', text: model.text, via: 'bundled' }, { kind: 'ignored' }];
    expect(await run()).toEqual([]);
    expect(await run()).toEqual([]);
    expect(shown).toEqual([]);
  });

  it('passes a file Prettier has no parser for to the next formatter', async () => {
    replies = [{ kind: 'unsupported' }];
    expect(await run()).toBeNull();
  });

  it('passes every file on when the setting is off, without asking Prettier', async () => {
    settings.formatWithPrettier = false;
    expect(await run()).toBeNull();
    expect(calls).toEqual([]);
  });

  it('leaves files without a path on disk to other formatters', async () => {
    model.uri = { scheme: 'sunday-cell', fsPath: '/c1' };
    expect(await run()).toBeNull();
    expect(calls).toEqual([]);
  });

  it("shows Prettier's error next to the cursor and changes nothing", async () => {
    replies = [{ kind: 'error', error: 'Unexpected token (1:7)' }];
    expect(await run()).toEqual([]);
    expect(shown).toEqual(['Prettier could not format this file: Unexpected token (1:7)']);
  });

  it('drops the edits when the file changed while Prettier ran', async () => {
    const original = api.prettier;
    api.prettier = async () => {
      model.version = 2;
      return { kind: 'formatted', text: 'x', via: 'bundled' };
    };
    try {
      expect(await run()).toEqual([]);
    } finally {
      api.prettier = original;
    }
  });

  it('asks before running project code on Format Document, then formats', async () => {
    replies = [
      { kind: 'needs-code', folder: '/proj', reason: 'config .prettierrc.cjs is a script' },
      { kind: 'formatted', text: 'const a = { b: 1 }\n', via: 'project' },
    ];
    expect(await run()).toEqual([{ range: FULL, text: 'const a = { b: 1 }\n' }]);
    expect(calls).toEqual([
      'format /proj/src/a.ts "const a = {b:1}\\n"',
      'allow /proj (config .prettierrc.cjs is a script)',
      'format /proj/src/a.ts "const a = {b:1}\\n"',
    ]);
  });

  it('says so when the user does not allow it', async () => {
    allowAnswer = false;
    replies = [{ kind: 'needs-code', folder: '/proj', reason: 'loads the plugin "x"' }];
    expect(await run()).toEqual([]);
    expect(calls).toHaveLength(2);
    expect(shown).toEqual([`Not formatted: this project's Prettier loads the plugin "x", and running it was not allowed.`]);
  });

  it('never opens the question during format-on-save', async () => {
    replies = [{ kind: 'needs-code', folder: '/proj', reason: 'loads the plugin "x"' }];
    expect(await formattingOnSave(run)).toEqual([]);
    expect(calls).toEqual(['format /proj/src/a.ts "const a = {b:1}\\n"']);
    expect(shown).toEqual([`Not formatted: this project's Prettier loads the plugin "x". Run Format Document to decide whether to allow it.`]);
  });
});

describe('prettierMessage', () => {
  it('has nothing to say about a formatted, ignored or unsupported file', () => {
    expect(prettierMessage({ kind: 'formatted', text: '', via: 'bundled' }, false)).toBeNull();
    expect(prettierMessage({ kind: 'ignored' }, true)).toBeNull();
    expect(prettierMessage({ kind: 'unsupported' }, false)).toBeNull();
  });
});

describe('registerPrettierFormatter', () => {
  it('puts Prettier first for its languages and adds the forget command', async () => {
    registerPrettierFormatter(monaco as never, api);
    registerPrettierFormatter(monaco as never, api); // once only
    for (const lang of PRETTIER_LANGUAGES) expect(formattersFor(lang).map((f) => f.label), lang).toEqual(['Prettier']);
    expect(formattersFor('python')).toEqual([]);
    expect(commands.map((c) => c.title)).toEqual(['Prettier: Forget Folders Allowed to Run Code']);
    await commands[0].run();
    expect(calls).toEqual(['forget']);
  });
});
