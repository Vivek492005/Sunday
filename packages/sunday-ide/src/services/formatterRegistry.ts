/**
 * Format Document for every language goes through one Monaco provider per
 * language, with Sunday's formatters behind it in a fixed order: Prettier,
 * then Ruff, then the file's language server. The first one that takes the
 * file formats it; one that returns null lets the next try.
 *
 * Registering each formatter with Monaco directly would leave the choice to
 * Monaco, which prefers whichever registered last: a language server that
 * starts after Prettier would quietly take over its files.
 */
import type * as Monaco from 'monaco-editor';

export interface DocumentFormatter {
  /** Shown as the provider's name while this formatter is first in line. */
  label: string;
  /** Higher runs first (FORMATTER_PRIORITY). */
  priority: number;
  /** Edits (none is fine) when it takes the file; null lets the next formatter try. */
  format(
    model: Monaco.editor.ITextModel,
    options: Monaco.languages.FormattingOptions | undefined,
    token: Monaco.CancellationToken | undefined,
  ): Promise<Monaco.languages.TextEdit[] | null> | Monaco.languages.TextEdit[] | null;
}

export const FORMATTER_PRIORITY = { prettier: 30, sqlFormatter: 25, ruff: 20, languageServer: 10 } as const;

interface LanguageEntry {
  formatters: DocumentFormatter[];
  provider: Monaco.languages.DocumentFormattingEditProvider & { displayName?: string };
  registration: Monaco.IDisposable | null;
}

const languages = new Map<string, LanguageEntry>();

/** Runs formatters in order until one takes the file. */
export async function runFormatters(
  formatters: readonly DocumentFormatter[],
  model: Monaco.editor.ITextModel,
  options?: Monaco.languages.FormattingOptions,
  token?: Monaco.CancellationToken,
): Promise<Monaco.languages.TextEdit[]> {
  for (const f of formatters) {
    if (token?.isCancellationRequested) return [];
    const edits = await f.format(model, options, token);
    if (edits) return edits;
  }
  return [];
}

/** Adds a formatter for a language; dispose() removes it again. */
export function addDocumentFormatter(monaco: typeof Monaco, languageId: string, formatter: DocumentFormatter): Monaco.IDisposable {
  let entry = languages.get(languageId);
  if (!entry) {
    const formatters: DocumentFormatter[] = [];
    entry = {
      formatters,
      provider: { provideDocumentFormattingEdits: (model, options, token) => runFormatters([...formatters], model, options, token) },
      registration: null,
    };
    languages.set(languageId, entry);
  }
  const e = entry;
  e.formatters.push(formatter);
  // Stable: equal priorities keep the order they were added in.
  e.formatters.sort((a, b) => b.priority - a.priority);
  e.provider.displayName = e.formatters[0].label;
  // Monaco offers Format Document only while a language has a formatter.
  if (!e.registration) e.registration = monaco.languages.registerDocumentFormattingEditProvider(languageId, e.provider);
  let removed = false;
  return {
    dispose() {
      if (removed) return;
      removed = true;
      const i = e.formatters.indexOf(formatter);
      if (i >= 0) e.formatters.splice(i, 1);
      if (e.formatters.length > 0) {
        e.provider.displayName = e.formatters[0].label;
        return;
      }
      e.registration?.dispose();
      e.registration = null;
    },
  };
}

/** The formatters a language has now, first in line first (for tests and diagnostics). */
export function formattersFor(languageId: string): readonly DocumentFormatter[] {
  return [...(languages.get(languageId)?.formatters ?? [])];
}

let saving = 0;

/**
 * Runs `fn` as format-on-save. A formatter that needs to ask the user
 * something (Prettier, before it runs a project's code) asks only on an
 * explicit Format Document, never in the middle of a save.
 */
export async function formattingOnSave<T>(fn: () => Promise<T>): Promise<T> {
  saving += 1;
  try {
    return await fn();
  } finally {
    saving -= 1;
  }
}

export function isFormattingOnSave(): boolean {
  return saving > 0;
}
