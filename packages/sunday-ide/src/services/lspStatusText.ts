/**
 * Status-bar wording for the language server of the active file (pure, so it
 * is unit-tested without Monaco). See lspStatusFor in lspService.ts.
 */
export type LspStatusLike =
  | { state: 'server'; name: string }
  | { state: 'missing'; name: string; install: string }
  | { state: 'none' };

export interface LspStatusView {
  label: string;
  title: string;
}

export function lspStatusView(status: LspStatusLike): LspStatusView | null {
  if (status.state === 'server') {
    // The language button beside this item already names the language, so a
    // running server shows only the { } mark; the tooltip names the server.
    return { label: '{ }', title: `Language server: ${status.name} (errors, completion, go to definition)` };
  }
  if (status.state === 'missing') {
    return {
      label: `⚠ No ${status.name}`,
      title: `${status.name} is not installed: click to see how to install it`,
    };
  }
  return null;
}

/**
 * A language id as people read it ("typescript" -> "TypeScript"), from the
 * aliases Monaco registers; an unknown id is returned as it is.
 */
export function languageLabel(id: string, languages: { id: string; aliases?: string[] }[]): string {
  return languages.find((l) => l.id === id)?.aliases?.[0] ?? id;
}

/** What the "how to install" terminal shows for a missing server. */
export function missingServerNotice(language: string, name: string, install: string): string {
  return [
    `${name} is not installed, so ${language} files only get syntax colours:`,
    'no errors, completion, hover or go to definition yet.',
    '',
    `Install it with:  ${install}`,
    'Then restart Sunday. Run File (Ctrl+Alt+N) works without it.',
  ].join('\n');
}
