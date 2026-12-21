import { describe, expect, it } from 'vitest';
import type * as Monaco from 'monaco-editor';
import { addDocumentFormatter, formattersFor, formattingOnSave, isFormattingOnSave, runFormatters, type DocumentFormatter } from './formatterRegistry';

type Provider = Monaco.languages.DocumentFormattingEditProvider & { displayName?: string };

function fakeMonaco() {
  const live = new Map<string, Provider>();
  let registrations = 0;
  const monaco = {
    languages: {
      registerDocumentFormattingEditProvider: (lang: string, p: Provider) => {
        registrations += 1;
        live.set(lang, p);
        return { dispose: () => live.delete(lang) };
      },
    },
  } as unknown as typeof Monaco;
  return { monaco, live, registrations: () => registrations };
}

const model = {} as Monaco.editor.ITextModel;
const edit = (text: string): Monaco.languages.TextEdit => ({ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }, text });
const formatter = (label: string, priority: number, answer: Monaco.languages.TextEdit[] | null, log: string[] = []): DocumentFormatter => ({
  label,
  priority,
  format: () => {
    log.push(label);
    return answer;
  },
});

describe('the formatter order', () => {
  it('asks the highest priority first, whatever order they were added in', async () => {
    const m = fakeMonaco();
    const log: string[] = [];
    addDocumentFormatter(m.monaco, 'order-a', formatter('language server', 10, [edit('lsp')], log));
    addDocumentFormatter(m.monaco, 'order-a', formatter('Prettier', 30, [edit('prettier')], log));
    const provider = m.live.get('order-a')!;
    expect(await provider.provideDocumentFormattingEdits(model, { tabSize: 2, insertSpaces: true }, undefined as never)).toEqual([edit('prettier')]);
    expect(log).toEqual(['Prettier']);
    expect(provider.displayName).toBe('Prettier');
    // One Monaco provider for the language, however many formatters.
    expect(m.registrations()).toBe(1);
  });

  it('lets the next formatter take a file the first one declines', async () => {
    const m = fakeMonaco();
    const log: string[] = [];
    addDocumentFormatter(m.monaco, 'order-b', formatter('Prettier', 30, null, log));
    addDocumentFormatter(m.monaco, 'order-b', formatter('language server', 10, [edit('lsp')], log));
    expect(await m.live.get('order-b')!.provideDocumentFormattingEdits(model, { tabSize: 2, insertSpaces: true }, undefined as never)).toEqual([edit('lsp')]);
    expect(log).toEqual(['Prettier', 'language server']);
  });

  it('stops at a formatter that takes the file with no edits', async () => {
    const log: string[] = [];
    expect(await runFormatters([formatter('Prettier', 30, [], log), formatter('lsp', 10, [edit('x')], log)], model)).toEqual([]);
    expect(log).toEqual(['Prettier']);
  });

  it('returns nothing once the request is cancelled', async () => {
    const log: string[] = [];
    const token = { isCancellationRequested: true } as Monaco.CancellationToken;
    expect(await runFormatters([formatter('Prettier', 30, [edit('x')], log)], model, undefined, token)).toEqual([]);
    expect(log).toEqual([]);
  });

  it('offers Format Document only while a language has a formatter', () => {
    const m = fakeMonaco();
    const a = addDocumentFormatter(m.monaco, 'order-c', formatter('Prettier', 30, null));
    const b = addDocumentFormatter(m.monaco, 'order-c', formatter('language server', 10, null));
    a.dispose();
    a.dispose(); // twice is harmless
    expect(formattersFor('order-c').map((f) => f.label)).toEqual(['language server']);
    expect(m.live.get('order-c')?.displayName).toBe('language server');
    b.dispose();
    expect(m.live.has('order-c')).toBe(false);
    addDocumentFormatter(m.monaco, 'order-c', formatter('Prettier', 30, null));
    expect(m.live.has('order-c')).toBe(true);
    expect(m.registrations()).toBe(2);
  });
});

describe('formattingOnSave', () => {
  it('marks formatting done for a save, also when it fails', async () => {
    expect(isFormattingOnSave()).toBe(false);
    let during = false;
    await formattingOnSave(async () => {
      during = isFormattingOnSave();
    });
    expect(during).toBe(true);
    expect(isFormattingOnSave()).toBe(false);
    await expect(formattingOnSave(async () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    expect(isFormattingOnSave()).toBe(false);
  });
});
