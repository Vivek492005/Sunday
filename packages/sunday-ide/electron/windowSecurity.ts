/**
 * Window and IPC hardening for the IDE window (audit item 2).
 *
 * The window's own page is the only thing that may talk to the main process.
 * Without these checks a page that ended up in the window (a link that
 * navigated it, a `window.open` that inherited the preload) would get the
 * whole `window.sunday` bridge: files, terminals, git, the agent.
 *
 *  - IPC: every handler checks that the message came from the main frame of
 *    the IDE window, showing the app's own page.
 *  - Navigation: the window never leaves the app's page; web links open in
 *    the system browser instead.
 *  - New windows: `window.open` and `target="_blank"` never create an
 *    Electron window; web links go to the system browser.
 *  - <webview> (Design Mode preview): guests get no preload, no Node and a
 *    sandbox, whatever the page asks for, and may only show http(s) pages.
 *
 * Pure functions take Electron objects as plain shapes, so they are tested
 * without Electron.
 */

/** The parts of a WebFrameMain the checks read. */
export interface FrameLike {
  readonly url: string;
  readonly parent: FrameLike | null;
}

/** The parts of an IPC event the checks read. */
export interface IpcEventLike {
  readonly sender: unknown;
  readonly senderFrame: FrameLike | null;
}

/**
 * A matcher for the app's own page. In development the page comes from the
 * Vite dev server; in a build it is dist/index.html inside the app.
 */
export function appPageMatcher(opts: {
  isDev: boolean;
  devOrigin: string;
  indexFileUrl: string;
  platform?: NodeJS.Platform;
}): (url: string) => boolean {
  const caseInsensitive = (opts.platform ?? process.platform) === 'win32';
  const norm = (p: string): string => {
    const decoded = safeDecode(p);
    return caseInsensitive ? decoded.toLowerCase() : decoded;
  };
  const indexPath = norm(new URL(opts.indexFileUrl).pathname);
  return (url: string): boolean => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return false;
    }
    if (opts.isDev) return u.origin === opts.devOrigin;
    return u.protocol === 'file:' && u.host === '' && norm(u.pathname) === indexPath;
  };
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Web links the system browser may open. Everything else is refused. */
export function isWebLink(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * True when an IPC message came from the IDE window's top frame while it
 * shows the app's own page.
 */
export function isTrustedIpcSender(
  event: IpcEventLike,
  windowContents: unknown,
  isAppPage: (url: string) => boolean,
): boolean {
  const frame = event.senderFrame;
  if (!frame || !windowContents || event.sender !== windowContents) return false;
  if (frame.parent) return false;
  return isAppPage(frame.url);
}

/** The parts of ipcMain the guard wraps. `HE` is the event type `handle`
 *  listeners get (IpcMainInvokeEvent), `OE` the one `on` listeners get. */
export interface IpcMainLike<HE, OE> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- IPC arguments arrive untyped
  handle(channel: string, listener: (event: HE, ...args: any[]) => unknown): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- IPC arguments arrive untyped
  on(channel: string, listener: (event: OE, ...args: any[]) => void): unknown;
}

export class IpcSenderRejected extends Error {
  constructor(channel: string) {
    super(`Sunday refused ${channel}: the request did not come from the Sunday window`);
    this.name = 'IpcSenderRejected';
  }
}

/**
 * Wrap ipcMain so every handler registered through it first checks the
 * sender. An invoke from anywhere else is rejected; a plain message is
 * dropped. `onRejected` is told either way, for the log.
 */
export function guardIpc<HE extends IpcEventLike, OE extends IpcEventLike>(
  ipcMain: IpcMainLike<HE, OE>,
  isTrusted: (event: IpcEventLike) => boolean,
  onRejected: (channel: string, event: IpcEventLike) => void = () => undefined,
): IpcMainLike<HE, OE> {
  return {
    handle(channel, listener) {
      ipcMain.handle(channel, (event, ...args) => {
        if (!isTrusted(event)) {
          onRejected(channel, event);
          throw new IpcSenderRejected(channel);
        }
        return listener(event, ...args);
      });
    },
    on(channel, listener) {
      return ipcMain.on(channel, (event, ...args) => {
        if (!isTrusted(event)) {
          onRejected(channel, event);
          return;
        }
        listener(event, ...args);
      });
    },
  };
}

/**
 * A settings patch from the window, minus the keys that name programs to run
 * (`lspServers`). Those are only ever set by editing settings.json.
 */
export function withoutProgramSettings<T extends Record<string, unknown>>(patch: T): Omit<T, 'lspServers'> {
  const rest: Record<string, unknown> = { ...patch };
  delete rest.lspServers;
  return rest as Omit<T, 'lspServers'>;
}

/** The user's server for a language from settings.json `lspServers`, or null. */
export function userLanguageServer(
  servers: unknown,
  languageId: string,
): { command: string; args: string[] } | null {
  if (!servers || typeof servers !== 'object' || !Object.prototype.hasOwnProperty.call(servers, languageId)) return null;
  const entry = (servers as Record<string, unknown>)[languageId];
  if (!Array.isArray(entry) || entry.length === 0) return null;
  if (!entry.every((part) => typeof part === 'string') || !entry[0]) return null;
  return { command: entry[0] as string, args: (entry as string[]).slice(1) };
}

/**
 * Force safe settings onto a <webview> guest before Electron creates it, and
 * say whether it may load `src` at all (http/https pages and about:blank).
 */
export function hardenWebview(
  webPreferences: Record<string, unknown>,
  params: { src?: string },
): boolean {
  delete webPreferences.preload;
  webPreferences.nodeIntegration = false;
  webPreferences.nodeIntegrationInSubFrames = false;
  webPreferences.contextIsolation = true;
  webPreferences.sandbox = true;
  webPreferences.webSecurity = true;
  const src = params.src ?? '';
  return src === '' || src === 'about:blank' || isWebLink(src);
}
