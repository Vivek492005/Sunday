import { describe, expect, it, vi } from 'vitest';
import { PreviewWindows, findLocalServerUrl, isLocalUrl, isPreviewableUrl, previewMayNavigate, type PreviewDeps } from './previewWindow.js';

describe('preview URL rules', () => {
  it('previews http(s) only', () => {
    expect(isPreviewableUrl('http://127.0.0.1:5500/')).toBe(true);
    expect(isPreviewableUrl('https://example.com')).toBe(true);
    for (const u of ['file:///C:/a.html', 'javascript:alert(1)', 'data:text/html,hi', 'not a url']) expect(isPreviewableUrl(u), u).toBe(false);
  });

  it('knows local addresses', () => {
    for (const u of ['http://localhost:3000', 'http://127.0.0.1:5500/a', 'http://[::1]:8080', 'http://app.localhost:5173']) expect(isLocalUrl(u), u).toBe(true);
    for (const u of ['http://example.com', 'http://localhost.evil.com', 'http://192.168.1.5:3000', 'file:///x']) expect(isLocalUrl(u), u).toBe(false);
  });

  it('stays on local or same-origin pages, sends the rest outside', () => {
    expect(previewMayNavigate('http://127.0.0.1:5500/', 'http://localhost:3000/login')).toBe(true);
    expect(previewMayNavigate('https://site.dev/a', 'https://site.dev/b')).toBe(true);
    expect(previewMayNavigate('http://127.0.0.1:5500/', 'https://github.com')).toBe(false);
    expect(previewMayNavigate('http://127.0.0.1:5500/', 'file:///C:/secret.txt')).toBe(false);
  });

  it('finds the address a dev server prints, colour codes and all', () => {
    expect(findLocalServerUrl('  \x1b[32m➜\x1b[39m  Local:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m')).toBe('http://localhost:5173/');
    expect(findLocalServerUrl('Server running at http://127.0.0.1:3000.')).toBe('http://127.0.0.1:3000');
    expect(findLocalServerUrl('Listening on http://0.0.0.0:8000/docs')).toBe('http://localhost:8000/docs');
    expect(findLocalServerUrl('see https://example.com')).toBeNull();
  });
});

function fakeElectron() {
  const windows: FakeWin[] = [];
  class FakeWin {
    loads: string[] = [];
    destroyed = false;
    handlers: Record<string, (...a: unknown[]) => void> = {};
    openHandler?: (d: { url: string }) => { action: string };
    focused = 0;
    opts: Record<string, unknown>;
    constructor(opts: Record<string, unknown>) {
      this.opts = opts;
      windows.push(this);
    }
    webContents = {
      getURL: () => this.loads[this.loads.length - 1] ?? '',
      on: (ev: string, fn: (...a: unknown[]) => void) => (this.handlers[ev] = fn),
      setWindowOpenHandler: (fn: (d: { url: string }) => { action: string }) => (this.openHandler = fn),
      reload: () => undefined,
    };
    loadURL(u: string) {
      this.loads.push(u);
      return Promise.resolve();
    }
    isDestroyed() {
      return this.destroyed;
    }
    isMinimized() {
      return false;
    }
    show() {}
    focus() {
      this.focused++;
    }
    setMenu() {}
    setTitle() {}
    on(ev: string, fn: (...a: unknown[]) => void) {
      this.handlers['win:' + ev] = fn;
    }
    close() {
      this.destroyed = true;
      this.handlers['win:closed']?.();
    }
  }
  const openExternal = vi.fn();
  const deps = { BrowserWindow: FakeWin, Menu: { buildFromTemplate: () => ({}) }, openExternal } as unknown as PreviewDeps;
  return { windows, deps, openExternal };
}

describe('PreviewWindows', () => {
  it('opens one sandboxed window and reuses it', () => {
    const { windows, deps } = fakeElectron();
    const p = new PreviewWindows(deps);
    expect(p.open('http://127.0.0.1:5500/')).toBe(true);
    expect(p.open('http://127.0.0.1:5500/about.html')).toBe(true);
    expect(windows).toHaveLength(1);
    const prefs = windows[0].opts.webPreferences as Record<string, unknown>;
    expect(prefs).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'sunday-preview' });
    expect(prefs.preload).toBeUndefined();
    expect(windows[0].loads).toEqual(['http://127.0.0.1:5500/', 'http://127.0.0.1:5500/about.html']);
    expect(p.url()).toBe('http://127.0.0.1:5500/about.html');
  });

  it('refuses non-web URLs and opens a new window after the old one closed', () => {
    const { windows, deps } = fakeElectron();
    const p = new PreviewWindows(deps);
    expect(p.open('file:///C:/x.html')).toBe(false);
    expect(windows).toHaveLength(0);
    p.open('http://localhost:3000');
    windows[0].close();
    expect(p.url()).toBeNull();
    p.open('http://localhost:3000');
    expect(windows).toHaveLength(2);
  });

  it('keeps outside links and popups out of the preview', () => {
    const { windows, deps, openExternal } = fakeElectron();
    new PreviewWindows(deps).open('http://127.0.0.1:5500/');
    const w = windows[0];
    const ev = { preventDefault: vi.fn() };
    w.handlers['will-navigate'](ev, 'https://github.com/');
    expect(ev.preventDefault).toHaveBeenCalled();
    expect(openExternal).toHaveBeenCalledWith('https://github.com/');
    const local = { preventDefault: vi.fn() };
    w.handlers['will-navigate'](local, 'http://127.0.0.1:5500/next.html');
    expect(local.preventDefault).not.toHaveBeenCalled();
    expect(w.openHandler?.({ url: 'https://example.com' })).toEqual({ action: 'deny' });
    expect(openExternal).toHaveBeenCalledWith('https://example.com');
  });
});
