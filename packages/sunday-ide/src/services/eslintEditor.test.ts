import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EslintResult } from '../../electron/preload';

// The service talks to the status bar through window events.
vi.stubGlobal('window', new EventTarget());
const settings = { eslintEnabled: true };
vi.mock('./settingsService', () => ({ currentSettings: () => settings, SETTINGS_APPLIED_EVENT: 'sunday:settings-applied' }));
const commands = new Map<string, () => unknown>();
vi.mock('./commands', () => ({ registerCommand: (c: { id: string; run: () => unknown }) => commands.set(c.id, c.run) }));

const { registerEslint, eslintFixAll, eslintStatusFor, eslintStatusAction, ESLINT_DEBOUNCE_MS } = await import('./eslintEditor');

type Listener = () => void;
class FakeModel {
  version = 1;
  disposed = false;
  private changed: Listener[] = [];
  private disposing: Listener[] = [];
  uri: { scheme: string; fsPath: string; toString(): string };
  constructor(
    public text: string,
    public language: string,
    file: string,
    scheme = 'file',
  ) {
    this.uri = { scheme, fsPath: file, toString: () => `${scheme}://${file}` };
  }
  getValue(): string {
    return this.text;
  }
  getVersionId(): number {
    return this.version;
  }
  isDisposed(): boolean {
    return this.disposed;
  }
  getLanguageId(): string {
    return this.language;
  }
  getEOL(): string {
    return '\n';
  }
  getLineContent(n: number): string {
    return this.text.split('\n')[n - 1] ?? '';
  }
  getPositionAt(offset: number): { lineNumber: number; column: number } {
    const before = this.text.slice(0, offset).split('\n');
    return { lineNumber: before.length, column: before[before.length - 1].length + 1 };
  }
  offsetAt(line: number, column: number): number {
    const lines = this.text.split('\n');
    return lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + column - 1;
  }
  pushEditOperations(_sel: unknown, edits: Array<{ range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }; text: string }>): null {
    for (const e of edits) {
      const a = this.offsetAt(e.range.startLineNumber, e.range.startColumn);
      const b = this.offsetAt(e.range.endLineNumber, e.range.endColumn);
      this.text = this.text.slice(0, a) + e.text + this.text.slice(b);
    }
    this.type();
    return null;
  }
  /** The user (or an edit) changed the text. */
  type(text?: string): void {
    if (text !== undefined) this.text = text;
    this.version++;
    for (const l of this.changed) l();
  }
  onDidChangeContent(l: Listener) {
    this.changed.push(l);
    return { dispose: () => undefined };
  }
  onDidChangeLanguage() {
    return { dispose: () => undefined };
  }
  onWillDispose(l: Listener) {
    this.disposing.push(l);
    return { dispose: () => undefined };
  }
}

const markers = new Map<FakeModel, Array<Record<string, unknown>>>();
const created: Array<(m: FakeModel) => void> = [];
const models: FakeModel[] = [];
interface FakeAction {
  title: string;
  edit: { edits: Array<{ textEdit: { range: Record<string, number>; text: string }; versionId?: number }> };
  command: { arguments: unknown[] };
}
let provider: { provideCodeActions(m: FakeModel, r: unknown, c: { markers: unknown[] }): { actions: FakeAction[] } } | null = null;
const monacoCommands = new Map<string, (acc: unknown, ...args: unknown[]) => void>();
const monaco = {
  Uri: { parse: (s: string) => s },
  editor: {
    getModels: () => models,
    getModel: (uri: string) => models.find((m) => m.uri.toString() === uri) ?? null,
    onDidCreateModel: (cb: (m: FakeModel) => void) => created.push(cb),
    setModelMarkers: (m: FakeModel, owner: string, list: Array<Record<string, unknown>>) => {
      expect(owner).toBe('eslint');
      markers.set(m, list);
    },
    registerCommand: (id: string, fn: (acc: unknown, ...args: unknown[]) => void) => monacoCommands.set(id, fn),
  },
  languages: {
    registerCodeActionProvider: (_sel: unknown, p: typeof provider) => {
      provider = p;
      return { dispose: () => undefined };
    },
  },
};

const calls: string[] = [];
let answer: (file: string, text: string, fix: boolean) => EslintResult | Promise<EslintResult>;
let allowAnswer = true;
const api = {
  eslint: async (file: string, text: string, fix: boolean) => {
    calls.push(`${fix ? 'fix' : 'lint'} ${file}`);
    return answer(file, text, fix);
  },
  eslintAllow: async (folder: string) => {
    calls.push(`allow ${folder}`);
    return allowAnswer;
  },
  eslintForget: async () => true,
  eslintRestart: async () => {
    calls.push('restart');
    return true;
  },
};
const flush = () => new Promise((r) => setTimeout(r, 0));
function open(text: string, language = 'javascript', file = `/p/f${models.length}.js`, scheme = 'file'): FakeModel {
  const m = new FakeModel(text, language, file, scheme);
  models.push(m);
  for (const cb of created) cb(m);
  return m;
}
/** "let a = 1;" with prefer-const on "let" and a suggestion on "a". */
const preferConst = (text: string): EslintResult => ({
  kind: 'linted',
  version: '9.0.0',
  problems: [
    {
      ruleId: 'prefer-const',
      severity: 2,
      message: "'a' is never reassigned. Use 'const' instead.",
      line: 1,
      column: text.indexOf('a ') + 1,
      endLine: 1,
      endColumn: text.indexOf('a ') + 2,
      fix: { range: [text.indexOf('let'), text.indexOf('let') + 3], text: 'const' },
      suggestions: [{ desc: 'Rename to b', fix: { range: [text.indexOf('a '), text.indexOf('a ') + 1], text: 'b' } }],
    },
  ],
});

beforeAll(() => {
  registerEslint(monaco as never, { activeModel: () => (models.at(-1) as never) ?? null, api });
});
beforeEach(() => {
  settings.eslintEnabled = true;
  calls.length = 0;
  allowAnswer = true;
  answer = (_f, text, fix) => (fix ? { kind: 'fixed', text: text.replace('let', 'const'), version: '9.0.0' } : preferConst(text));
});

describe('ESLint in the editor', () => {
  it('checks JavaScript files on open and shows their problems', async () => {
    const m = open('  let a = 1;\n');
    const other = open('x = 1', 'python', '/p/x.py');
    const cell = open('let a = 1;', 'javascript', '/p/nb.ipynb', 'notebook-cell');
    await flush();
    expect(markers.get(m)).toEqual([expect.objectContaining({ code: 'prefer-const', severity: 8, startLineNumber: 1, startColumn: 7, source: 'eslint' })]);
    expect(markers.has(other)).toBe(false);
    expect(markers.has(cell)).toBe(false);
    expect(eslintStatusFor(m.uri.toString())).toEqual({ state: 'ok', version: '9.0.0' });
  });

  it('checks again after typing stops, and drops a result for text that changed meanwhile', async () => {
    const m = open('let a = 1;');
    await flush();
    calls.length = 0;
    m.type('let a = 2;');
    m.type('let a = 3;');
    await new Promise((r) => setTimeout(r, ESLINT_DEBOUNCE_MS + 50));
    expect(calls).toEqual([`lint ${m.uri.fsPath}`]); // once, after the last keystroke

    let release: (r: EslintResult) => void = () => undefined;
    answer = () => new Promise<EslintResult>((r) => (release = r));
    const before = markers.get(m);
    m.type('let a = 4;');
    await new Promise((r) => setTimeout(r, ESLINT_DEBOUNCE_MS + 50));
    m.type('let a = 5;'); // typed while ESLint was checking
    release(preferConst('let a = 4;'));
    await flush();
    expect(markers.get(m)).toBe(before);
  });

  it('offers the fix, the suggestion, "Disable for this line" and Fix All, for the text that was checked', async () => {
    const m = open('  let a = 1;\nuse(a);\n');
    await flush();
    const { actions } = provider!.provideCodeActions(m, null, { markers: markers.get(m)! });
    expect(actions.map((a) => a.title)).toEqual([
      'Fix this prefer-const problem',
      'Rename to b',
      'Disable prefer-const for this line',
      'Fix all auto-fixable problems',
    ]);
    const edit = (i: number) => actions[i].edit.edits[0];
    expect(edit(0).textEdit).toEqual({ range: { startLineNumber: 1, startColumn: 3, endLineNumber: 1, endColumn: 6 }, text: 'const' });
    expect(edit(0).versionId).toBe(m.version);
    expect(edit(2).textEdit).toEqual({ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }, text: '  // eslint-disable-next-line prefer-const\n' });
    expect(actions[3].command.arguments).toEqual([m.uri.toString()]);

    // Not for Vue: a template line is not JavaScript.
    const vue = open('<script>let a = 1;</script>', 'vue', '/p/A.vue');
    await flush();
    const vueTitles = provider!.provideCodeActions(vue, null, { markers: markers.get(vue)! }).actions.map((a) => a.title);
    expect(vueTitles).not.toContain('Disable prefer-const for this line');

    // Stale: the text changed since the check.
    m.version++;
    expect(provider!.provideCodeActions(m, null, { markers: markers.get(m)! }).actions).toEqual([]);
  });

  it('Fix All changes only what ESLint fixed, as one edit', async () => {
    const m = open('// head\nlet a = 1;\nuse(a);\n');
    await flush();
    expect(await eslintFixAll(monaco as never, api, m as never, true)).toBe('fixed');
    expect(m.text).toBe('// head\nconst a = 1;\nuse(a);\n');

    // Typing while ESLint fixes: the fixes are for old text, so none are applied.
    m.type('let b = 2;\n');
    answer = (_f, text, fix) => {
      if (fix) m.type('let b = 2;\nb;\n');
      return fix ? { kind: 'fixed', text: text.replace('let', 'const'), version: '9.0.0' } : preferConst(text);
    };
    expect(await eslintFixAll(monaco as never, api, m as never, true)).toBe('unchanged');
    expect(m.text).toBe('let b = 2;\nb;\n');
  });

  it('asks before a project runs ESLint: from the status bar, never on save', async () => {
    answer = () => ({ kind: 'needs-code', folder: '/p' });
    const m = open('let a = 1;');
    await flush();
    expect(markers.get(m)).toEqual([]);
    expect(eslintStatusFor(m.uri.toString())).toEqual({ state: 'needs-allow', folder: '/p' });

    // On save (ask: false) nothing is asked and nothing changes.
    expect(await eslintFixAll(monaco as never, api, m as never, false)).toBe('not-allowed');
    expect(calls.filter((c) => c.startsWith('allow'))).toEqual([]);

    // Declined in the dialog: still off.
    allowAnswer = false;
    await eslintStatusAction(m.uri.toString());
    expect(calls).toContain('allow /p');
    expect(eslintStatusFor(m.uri.toString()).state).toBe('needs-allow');

    // Allowed: every file is checked again.
    allowAnswer = true;
    answer = (_f, text) => preferConst(text);
    await eslintStatusAction(m.uri.toString());
    await flush();
    expect(markers.get(m)).toHaveLength(1);
  });

  it('a failed ESLint is restarted from the status bar', async () => {
    answer = () => ({ kind: 'error', error: 'Cannot find module eslint-plugin-x' });
    const m = open('let a = 1;');
    await flush();
    expect(eslintStatusFor(m.uri.toString())).toEqual({ state: 'error', error: 'Cannot find module eslint-plugin-x' });
    answer = (_f, text) => preferConst(text);
    await eslintStatusAction(m.uri.toString());
    await flush();
    expect(calls).toContain('restart');
    expect(eslintStatusFor(m.uri.toString()).state).toBe('ok');
  });

  it('turning ESLint off in Settings clears its problems', async () => {
    const m = open('let a = 1;');
    await flush();
    expect(markers.get(m)).toHaveLength(1);
    settings.eslintEnabled = false;
    calls.length = 0;
    window.dispatchEvent(new Event('sunday:settings-applied'));
    await flush();
    expect(markers.get(m)).toEqual([]);
    // Off means off: the project's ESLint is not even asked.
    expect(calls).toEqual([]);
    expect(eslintStatusFor(m.uri.toString())).toEqual({ state: 'none' });
  });
});
