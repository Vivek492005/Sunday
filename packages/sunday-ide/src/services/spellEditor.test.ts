import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpellResult } from '../../electron/preload';

vi.stubGlobal('window', new EventTarget());
const settings = { spellCheck: true, spellWords: 'Sunday' };
vi.mock('./settingsService', () => ({ currentSettings: () => settings, SETTINGS_APPLIED_EVENT: 'sunday:settings-applied' }));

const { registerSpellCheck } = await import('./spellEditor');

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
  getValueLength = (): number => this.text.length;
  getVersionId = (): number => this.version;
  getValueInRange(r: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }): string {
    return this.text.slice(this.getOffsetAt({ lineNumber: r.startLineNumber, column: r.startColumn }), this.getOffsetAt({ lineNumber: r.endLineNumber, column: r.endColumn }));
  }
  isDisposed = (): boolean => false;
  getLanguageId = (): string => this.language;
  getPositionAt(offset: number): { lineNumber: number; column: number } {
    const before = this.text.slice(0, offset).split('\n');
    return { lineNumber: before.length, column: before[before.length - 1].length + 1 };
  }
  getOffsetAt(p: { lineNumber: number; column: number }): number {
    return this.text.split('\n').slice(0, p.lineNumber - 1).reduce((n, l) => n + l.length + 1, 0) + p.column - 1;
  }
  onDidChangeContent = () => ({ dispose: () => undefined });
  onDidChangeLanguage = () => ({ dispose: () => undefined });
  onWillDispose = () => ({ dispose: () => undefined });
}

interface FakeAction {
  title: string;
  isPreferred?: boolean;
  edit?: { edits: Array<{ textEdit: { range: Record<string, number>; text: string } }> };
  command?: { id: string; arguments: unknown[] };
}
const markers = new Map<FakeModel, Array<Record<string, unknown>>>();
const created: Array<(m: FakeModel) => void> = [];
const models: FakeModel[] = [];
const commands = new Map<string, (acc: unknown, ...args: unknown[]) => void>();
let provider: { provideCodeActions(m: FakeModel, r: unknown, c: { markers: unknown[] }): { actions: FakeAction[] } } | null = null;
const monaco = {
  editor: {
    getModels: () => models,
    onDidCreateModel: (cb: (m: FakeModel) => void) => created.push(cb),
    setModelMarkers: (m: FakeModel, owner: string, list: Array<Record<string, unknown>>) => {
      expect(owner).toBe('spell');
      markers.set(m, list);
    },
    registerCommand: (id: string, fn: (acc: unknown, ...args: unknown[]) => void) => commands.set(id, fn),
  },
  languages: {
    registerCodeActionProvider: (_sel: unknown, p: typeof provider) => {
      provider = p;
      return { dispose: () => undefined };
    },
  },
};

const calls: Array<{ file: string; languageId: string; words: string[]; folder: string }> = [];
let saved: string | null = null;
const answer: SpellResult = { kind: 'checked', issues: [{ offset: 20, word: 'jumpd', suggestions: ['jump', 'jumps'] }] };
const host = {
  check: async (file: string, _text: string, languageId: string, words: string[], folder: string) => {
    calls.push({ file, languageId, words, folder });
    return answer;
  },
  folder: () => '/p',
  saveWords: async (w: string) => {
    saved = w;
  },
};
const flush = () => new Promise((r) => setTimeout(r, 0));
function open(text: string, language = 'markdown', file = `/p/n${models.length}.md`): FakeModel {
  const m = new FakeModel(text, language, file);
  models.push(m);
  for (const cb of created) cb(m);
  return m;
}

beforeAll(() => registerSpellCheck(monaco as never, host));
beforeEach(() => {
  settings.spellCheck = true;
  calls.length = 0;
  saved = null;
});

describe('spell check in the editor', () => {
  it("underlines unknown words as information, with the user's words and the workspace folder sent", async () => {
    const m = open('The quick brown fox jumpd over the lazy dog.\n');
    const other = open('x = 1', 'brainfuck', '/p/a.bf');
    await flush();
    expect(markers.has(other)).toBe(false);
    expect(markers.get(m)).toEqual([expect.objectContaining({ severity: 2, source: 'spell', message: '"jumpd": Unknown word.', startColumn: 21, endColumn: 26 })]);
    expect(calls[0]).toEqual({ file: '/p/n0.md', languageId: 'markdown', words: ['Sunday'], folder: '/p' });
  });

  it('offers the suggestions (the first preferred) and "Add to your words", which saves the word', async () => {
    const m = open('The quick brown fox jumpd over the lazy dog.\n');
    await flush();
    const { actions } = provider!.provideCodeActions(m, null, { markers: markers.get(m)! });
    expect(actions.map((a) => a.title)).toEqual(['Change to "jump"', 'Change to "jumps"', 'Add "jumpd" to your words']);
    // Only the first suggestion is preferred: Monaco's auto-fix applies that one, never a list.
    expect(actions.map((a) => a.isPreferred === true)).toEqual([true, false, false]);
    expect(actions[0].edit!.edits[0].textEdit).toEqual({ range: { startLineNumber: 1, startColumn: 21, endLineNumber: 1, endColumn: 26 }, text: 'jump' });
    commands.get(actions[2].command!.id)!(null, ...actions[2].command!.arguments);
    expect(saved).toBe('Sunday, jumpd');
    // Typed elsewhere since the check: the word is still there, so its fixes are still offered.
    m.version++;
    expect(provider!.provideCodeActions(m, null, { markers: markers.get(m)! }).actions.map((a) => a.title)).toHaveLength(3);
    // The word itself changed: nothing is offered for what is there now.
    m.text = m.text.replace('jumpd', 'jumps');
    m.version++;
    expect(provider!.provideCodeActions(m, null, { markers: markers.get(m)! }).actions).toEqual([]);
  });

  it('checks nothing with spell check off', async () => {
    settings.spellCheck = false;
    open('The quick brown fox jumpd.\n');
    await flush();
    expect(calls).toEqual([]);
  });
});
