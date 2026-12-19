/**
 * What the editor's Run button offers for the open file: its main action and
 * the menu under the arrow. Kept apart from the component so the choice is
 * tested on its own.
 *
 * - A page or component in a project with a dev server (Vite, Next…):
 *   Run Dev Server, because served as they are those files show nothing.
 * - Any other HTML page: Go Live.
 * - Code Sunday can run: Run File (and Debug for JS, TS and Python).
 */
export type RunKind = 'devServer' | 'page' | 'code';

export interface RunChoice {
  label: string;
  action: string;
}

export interface RunChoices {
  kind: RunKind;
  primary: RunChoice;
  menu: RunChoice[];
}

export interface RunInput {
  /** The page is HTML (Go Live can serve it). */
  web: boolean;
  /** Run File has a toolchain for the language. */
  runnable: boolean;
  /** Debug File works for the language. */
  debuggable: boolean;
  /** The file belongs to a project with a dev server, and is one that needs it (page or component). */
  devServer: { command: string } | null;
  /** Go Live is serving now. */
  liveRunning: boolean;
}

export function runChoices(i: RunInput): RunChoices | null {
  const codeItems: RunChoice[] = i.runnable
    ? [{ label: 'Run File', action: 'run.file' }, ...(i.debuggable ? [{ label: 'Debug File', action: 'run.debug' }] : [])]
    : [];
  const pageItems: RunChoice[] = i.web
    ? [
        { label: 'Preview in Sunday', action: 'live.preview' },
        { label: 'Open in Browser', action: 'live.browser' },
        ...(i.liveRunning ? [{ label: 'Stop Go Live', action: 'live.stop' }] : []),
      ]
    : [];
  if (i.devServer) {
    const primary = { label: 'Run Dev Server', action: 'run.devServer' };
    return { kind: 'devServer', primary, menu: [primary, ...pageItems, ...codeItems] };
  }
  if (i.web) return { kind: 'page', primary: { label: 'Go Live', action: 'live.preview' }, menu: pageItems };
  if (i.runnable) return { kind: 'code', primary: { label: 'Run', action: 'run.file' }, menu: codeItems };
  return null;
}
