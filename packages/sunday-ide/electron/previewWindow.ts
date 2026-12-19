/**
 * Sunday Preview: one window that shows a web page the user is building
 * (Go Live, or a dev server such as http://localhost:5173).
 *
 * The page runs like a page in a browser: sandboxed, no preload, no Node, its
 * own storage partition, and no access to the IDE's bridge (the IPC guard
 * only trusts the IDE window). It may move between local addresses; any other
 * link opens in the system browser.
 */
import type { BrowserWindow as BrowserWindowT, MenuItemConstructorOptions } from 'electron';

import { isLocalUrl, isPreviewableUrl, previewMayNavigate } from '../src/services/previewUrls.js';

export { findLocalServerUrl, isLocalUrl, isPreviewableUrl, previewMayNavigate } from '../src/services/previewUrls.js';

export interface PreviewDeps {
  BrowserWindow: typeof BrowserWindowT;
  Menu: { buildFromTemplate(t: MenuItemConstructorOptions[]): Electron.Menu };
  openExternal(url: string): void;
  icon?: string;
}

/** Keeps the single preview window: a second open reuses it. */
export class PreviewWindows {
  private win: BrowserWindowT | null = null;

  constructor(private readonly deps: PreviewDeps) {}

  /** Open (or reuse) the preview at url. Returns false for a URL it refuses. */
  open(url: string): boolean {
    if (!isPreviewableUrl(url)) return false;
    const existing = this.win;
    if (existing && !existing.isDestroyed()) {
      void existing.loadURL(url);
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      return true;
    }
    const { BrowserWindow, Menu } = this.deps;
    const win = new BrowserWindow({
      width: 1100,
      height: 780,
      minWidth: 360,
      minHeight: 320,
      title: 'Sunday Preview',
      backgroundColor: '#ffffff',
      icon: this.deps.icon,
      autoHideMenuBar: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        spellcheck: false,
        // Its own cookies and storage, never the IDE's.
        partition: 'sunday-preview',
      },
    });
    this.win = win;
    const current = () => win.webContents.getURL() || url;
    win.setMenu(
      Menu.buildFromTemplate([
        {
          label: 'Page',
          submenu: [
            { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => win.webContents.reload() },
            { label: 'Reload', accelerator: 'F5', visible: false, click: () => win.webContents.reload() },
            { label: 'Hard Reload', accelerator: 'CmdOrCtrl+Shift+R', click: () => win.webContents.reloadIgnoringCache() },
            { type: 'separator' },
            { label: 'Back', accelerator: 'Alt+Left', click: () => win.webContents.navigationHistory.goBack() },
            { label: 'Forward', accelerator: 'Alt+Right', click: () => win.webContents.navigationHistory.goForward() },
            { type: 'separator' },
            { label: 'Open in Browser', accelerator: 'CmdOrCtrl+Shift+B', click: () => this.deps.openExternal(current()) },
            { label: 'Developer Tools', accelerator: 'F12', click: () => win.webContents.toggleDevTools() },
            { type: 'separator' },
            { label: 'Close', accelerator: 'CmdOrCtrl+W', click: () => win.close() },
          ],
        },
      ]),
    );
    win.webContents.on('will-navigate', (event, target) => {
      if (previewMayNavigate(current(), target)) return;
      event.preventDefault();
      if (isPreviewableUrl(target)) this.deps.openExternal(target);
    });
    win.webContents.setWindowOpenHandler(({ url: target }) => {
      if (isPreviewableUrl(target)) this.deps.openExternal(target);
      return { action: 'deny' };
    });
    win.webContents.on('page-title-updated', (event, title) => {
      event.preventDefault();
      win.setTitle(title ? `${title} — Sunday Preview` : 'Sunday Preview');
    });
    win.on('closed', () => {
      if (this.win === win) this.win = null;
    });
    void win.loadURL(url);
    return true;
  }

  /** The address the preview shows, or null when it is closed. */
  url(): string | null {
    const w = this.win;
    return w && !w.isDestroyed() ? w.webContents.getURL() : null;
  }

  close(): void {
    const w = this.win;
    this.win = null;
    if (w && !w.isDestroyed()) w.close();
  }
}
