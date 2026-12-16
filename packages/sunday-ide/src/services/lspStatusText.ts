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
    return { label: `{ } ${status.name}`, title: `Language server: ${status.name} (errors, completion, go to definition)` };
  }
  if (status.state === 'missing') {
    return {
      label: `⚠ No ${status.name}`,
      title: `${status.name} is not installed: click to see how to install it`,
    };
  }
  return null;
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
