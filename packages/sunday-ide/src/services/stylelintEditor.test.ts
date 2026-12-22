import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LintResult } from '../../electron/preload';

// The status bar listens through window events.
vi.stubGlobal('window', new EventTarget());
const settings = { stylelintEnabled: true };
vi.mock('./settingsService', () => ({ currentSettings: () => settings, SETTINGS_APPLIED_EVENT: 'sunday:settings-applied' }));
const commands = new Map<string, () => unknown>();
vi.mock('./commands', () => ({ registerCommand: (c: { id: string; run: () => unknown }) => commands.set(c.id, c.run) }));

const { registerStylelint, stylelintFixAll, stylelintStatusFor, stylelintStatusAction, stylelintDisableComment } = await import('./stylelintEditor');

class FakeModel {
  version = 1;
  uri: { scheme: string; fsPath: string; toString(): string };
  constructor(
    public text: string,
    public language: string,
    file: string,
  ) {
    this.uri = { scheme: 'file', fsPath: file, toString: () => `file://${file}` };
  }
  getValue = (): string => this.text;
  getVersionId = (): number => this.version;
  isDisposed = (): boolean => false;
  getLanguageId = (): string => this.language;
  getEOL = (): string => '\n';
  getLineContent = (n: number): string => this.text.split('\n')[n - 1] ?? '';
  getPositionAt(offset: number): { lineNumber: number; column: number } {
    const before = this.text.slice(0, offset).split('\n');
    return { lineNumber: before.length, column: before[before.length - 1].length + 1 };
  }
  private offsetAt(line: number, column: number): number {
    return this.text.split('\n').slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + column - 1;
  }
  pushEditOperations(_s: unknown, edits: Array<{ range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }; text: string }>): null {
    for (const e of edits) {
      const a = this.offsetAt(e.range.startLineNumber, e.range.startColumn);
      const b = this.offsetAt(e.range.endLineNumber, e.range.endColumn);
      this.text = this.text.slice(0, a) + e.text + this.text.slice(b);
    }
    this.version++;
    return null;
  }
  onDidChangeContent = () => ({ dispose: () => undefined });
  onDidChangeLanguage = () => ({ dispose: () => undefined });
  onWillDispose = () => ({ dispose: () => undefined });
}

interface FakeAction {
  title: string;
  kind: string;
  edit?: { edits: Array<{ textEdit: { range: Record<string, number>; text: string } }> };
}
const markers = new Map<FakeModel, Array<Record<string, unknown>>>();
const created: Array<(m: FakeModel) => void> = [];
const models: FakeModel[] = [];
const languagesWithActions: string[] = [];
let provider: { provideCodeActions(m: FakeModel, r: unknown, c: { markers: unknown[] }): { actions: FakeAction[] } } | null = null;
const monaco = {
  Uri: { parse: (s: string) => s },
  editor: {
    getModels: () => models,
    getModel: (uri: string) => models.find((m) => m.uri.toString() === uri) ?? null,
    onDidCreateModel: (cb: (m: FakeModel) => void) => created.push(cb),
    setModelMarkers: (m: FakeModel, owner: string, list: Array<Record<string, unknown>>) => {
      expect(owner).toBe('stylelint');
      markers.set(m, list);
    },
    registerCommand: () => undefined,
  },
  languages: {
    registerCodeActionProvider: (sel: { language: string }, p: typeof provider) => {
      languagesWithActions.push(sel.language);
      provider = p;
      return { dispose: () => undefined };
    },
  },
};

const calls: string[] = [];
let answer: (text: string, fix: boolean) => LintResult;
const api = {
  stylelint: async (file: string, text: string, fix: boolean) => {
    calls.push(`${fix ? 'fix' : 'lint'} ${file}`);
    return answer(text, fix);
  },
  stylelintAllow: async (folder: string) => {
    calls.push(`allow ${folder}`);
    return true;
  },
  stylelintForget: async () => true,
  stylelintRestart: async () => true,
};
const flush = () => new Promise((r) => setTimeout(r, 0));
function open(text: string, language = 'css', file = `/p/s${models.length}.css`): FakeModel {
  const m = new FakeModel(text, language, file);
  models.push(m);
  for (const cb of created) cb(m);
  return m;
}
/** "#ff" is not a colour; "0px" is fixable by Fix All only (no fix of its own). */
const linted: LintResult = {
  kind: 'linted',
  version: '18.2.0',
  problems: [
    { ruleId: 'color-no-invalid-hex', severity: 2, message: 'Invalid hex color "#ff"', line: 2, column: 10, endLine: 2, endColumn: 13 },
    { ruleId: 'length-zero-no-unit', severity: 1, message: 'Disallowed unit', line: 3, column: 12, endLine: 3, endColumn: 14, fixable: true },
  ],
};

beforeAll(() => {
  registerStylelint(monaco as never, { activeModel: () => (models.at(-1) as never) ?? null, api });
});
beforeEach(() => {
  settings.stylelintEnabled = true;
  calls.length = 0;
  answer = (text, fix) => (fix ? { kind: 'fixed', text: text.replace('0px', '0'), version: '18.2.0' } : linted);
});

describe('Stylelint in the editor', () => {
  it('checks CSS, SCSS and Less files only, and marks problems as Stylelint\'s', async () => {
    expect(languagesWithActions).toEqual(['css', 'scss', 'less']);
    const css = open('a {\n  color: #ff;\n  margin: 0px;\n}\n');
    const js = open('let a = 1;', 'javascript', '/p/a.js');
    await flush();
    expect(markers.get(css)).toEqual([
      expect.objectContaining({ code: 'color-no-invalid-hex', severity: 8, startLineNumber: 2, startColumn: 10, source: 'stylelint' }),
      expect.objectContaining({ code: 'length-zero-no-unit', severity: 4, source: 'stylelint' }),
    ]);
    expect(markers.has(js)).toBe(false);
    expect(calls).toEqual([`lint ${css.uri.fsPath}`]);
  });

  it('offers "Disable for this line" as a CSS comment, and Fix All when a rule can fix', async () => {
    const m = open('a {\n  color: #ff;\n  margin: 0px;\n}\n');
    await flush();
    const { actions } = provider!.provideCodeActions(m, null, { markers: markers.get(m)! });
    expect(actions.map((a) => a.title)).toEqual([
      'Disable color-no-invalid-hex for this line',
      'Disable length-zero-no-unit for this line',
      'Fix all auto-fixable problems',
    ]);
    expect(actions[0].edit!.edits[0].textEdit).toEqual({
      range: { startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 1 },
      text: '  /* stylelint-disable-next-line color-no-invalid-hex */\n',
    });
    expect(actions[2].kind).toBe('source.fixAll.stylelint');

    // Nothing Fix All can fix: no Fix All.
    answer = () => ({ kind: 'linted', version: '18.2.0', problems: [linted.kind === 'linted' ? linted.problems[0] : (null as never)] });
    const n = open('a { color: #ff; }\n');
    await flush();
    expect(provider!.provideCodeActions(n, null, { markers: markers.get(n)! }).actions.map((a) => a.title)).toEqual([
      'Disable color-no-invalid-hex for this line',
    ]);
  });

  it('Fix All applies what Stylelint fixed, as one edit', async () => {
    const m = open('a {\n  margin: 0px;\n}\n');
    await flush();
    expect(await stylelintFixAll(monaco as never, api, m as never, true)).toBe('fixed');
    expect(m.text).toBe('a {\n  margin: 0;\n}\n');
    expect(calls).toContain(`fix ${m.uri.fsPath}`);
  });

  it('asks before a project runs Stylelint, from the status bar', async () => {
    answer = () => ({ kind: 'needs-code', folder: '/p' });
    const m = open('a {}\n');
    await flush();
    expect(stylelintStatusFor(m.uri.toString())).toEqual({ state: 'needs-allow', folder: '/p' });
    answer = () => linted;
    await stylelintStatusAction(m.uri.toString());
    expect(calls).toContain('allow /p');
  });

  it('turning Stylelint off in Settings checks nothing', async () => {
    settings.stylelintEnabled = false;
    open('a { color: #ff; }\n');
    await flush();
    expect(calls).toEqual([]);
  });

  it('keeps the line\'s indent in the comment', () => {
    expect(stylelintDisableComment('\t\tcolor: #ff;', 'color-no-invalid-hex')).toBe('\t\t/* stylelint-disable-next-line color-no-invalid-hex */');
  });
});
