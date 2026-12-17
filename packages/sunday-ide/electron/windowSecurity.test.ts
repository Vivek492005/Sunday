import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  appPageMatcher,
  guardIpc,
  hardenWebview,
  IpcSenderRejected,
  isTrustedIpcSender,
  isWebLink,
  userLanguageServer,
  withoutProgramSettings,
  type FrameLike,
  type IpcEventLike,
} from './windowSecurity.js';

const PROD_INDEX = 'file:///C:/Program%20Files/Sunday/resources/app.asar/dist/index.html';

describe('appPageMatcher', () => {
  const prod = appPageMatcher({ isDev: false, devOrigin: 'http://localhost:5173', indexFileUrl: PROD_INDEX, platform: 'win32' });
  const dev = appPageMatcher({ isDev: true, devOrigin: 'http://localhost:5173', indexFileUrl: PROD_INDEX, platform: 'win32' });

  it('accepts the built app page, with a hash or query', () => {
    expect(prod(PROD_INDEX)).toBe(true);
    expect(prod(`${PROD_INDEX}#/settings`)).toBe(true);
    expect(prod('file:///c:/program files/sunday/resources/app.asar/dist/index.html')).toBe(true);
  });

  it('refuses other files, web pages and lookalikes in a build', () => {
    expect(prod('file:///C:/Program%20Files/Sunday/resources/app.asar/dist/other.html')).toBe(false);
    expect(prod('file:///C:/Users/me/Downloads/index.html')).toBe(false);
    expect(prod('file://evil-host/C:/Program%20Files/Sunday/resources/app.asar/dist/index.html')).toBe(false);
    expect(prod('http://localhost:5173/')).toBe(false);
    expect(prod('https://example.com/dist/index.html')).toBe(false);
    expect(prod('not a url')).toBe(false);
  });

  it('is case-sensitive off Windows', () => {
    const linux = appPageMatcher({
      isDev: false,
      devOrigin: 'http://localhost:5173',
      indexFileUrl: 'file:///opt/Sunday/resources/app.asar/dist/index.html',
      platform: 'linux',
    });
    expect(linux('file:///opt/Sunday/resources/app.asar/dist/index.html')).toBe(true);
    expect(linux('file:///opt/sunday/resources/app.asar/dist/index.html')).toBe(false);
  });

  it('accepts only the dev server origin in development', () => {
    expect(dev('http://localhost:5173/')).toBe(true);
    expect(dev('http://localhost:5173/src/main.tsx')).toBe(true);
    expect(dev('http://localhost:5174/')).toBe(false);
    expect(dev('http://127.0.0.1:5173/')).toBe(false);
    expect(dev(PROD_INDEX)).toBe(false);
  });
});

describe('isWebLink', () => {
  it('allows only http and https', () => {
    expect(isWebLink('https://github.com/Vivek492005/Sunday')).toBe(true);
    expect(isWebLink('http://localhost:3000/')).toBe(true);
    for (const url of ['file:///C:/Windows/System32/calc.exe', 'javascript:alert(1)', 'ms-settings:', 'smb://host/share', '']) {
      expect(isWebLink(url), url).toBe(false);
    }
  });
});

describe('isTrustedIpcSender', () => {
  const windowContents = { id: 1 };
  const isApp = (url: string) => url === 'app://index';
  const top: FrameLike = { url: 'app://index', parent: null };
  const ev = (sender: unknown, senderFrame: FrameLike | null): IpcEventLike => ({ sender, senderFrame });

  it('trusts the window top frame showing the app page', () => {
    expect(isTrustedIpcSender(ev(windowContents, top), windowContents, isApp)).toBe(true);
  });

  it('refuses another web contents, a subframe, another page or a closed frame', () => {
    expect(isTrustedIpcSender(ev({ id: 2 }, top), windowContents, isApp)).toBe(false);
    expect(isTrustedIpcSender(ev(windowContents, { url: 'app://index', parent: top }), windowContents, isApp)).toBe(false);
    expect(isTrustedIpcSender(ev(windowContents, { url: 'https://evil.example/', parent: null }), windowContents, isApp)).toBe(false);
    expect(isTrustedIpcSender(ev(windowContents, null), windowContents, isApp)).toBe(false);
  });

  it('refuses everything once the window is gone', () => {
    expect(isTrustedIpcSender(ev(windowContents, top), null, isApp)).toBe(false);
  });
});

describe('guardIpc', () => {
  type Listener = (event: IpcEventLike, ...args: unknown[]) => unknown;
  function fakeIpcMain() {
    const handlers = new Map<string, Listener>();
    const listeners = new Map<string, Listener>();
    return {
      handlers,
      listeners,
      handle: (channel: string, l: Listener) => void handlers.set(channel, l),
      on: (channel: string, l: Listener) => void listeners.set(channel, l),
    };
  }
  const trusted: IpcEventLike = { sender: 'win', senderFrame: { url: 'app', parent: null } };
  const stranger: IpcEventLike = { sender: 'other', senderFrame: { url: 'https://evil', parent: null } };

  it('runs a handler for the trusted sender and refuses anyone else', async () => {
    const raw = fakeIpcMain();
    const refused: string[] = [];
    const ipc = guardIpc(raw, (e) => e.sender === 'win', (channel) => refused.push(channel));
    let ran = 0;
    ipc.handle('sunday:fs:write', (_e, a: unknown, b: unknown) => {
      ran++;
      return `${a}${b}`;
    });
    const h = raw.handlers.get('sunday:fs:write')!;
    expect(await h(trusted, 'x', 'y')).toBe('xy');
    expect(() => h(stranger, 'x', 'y')).toThrow(IpcSenderRejected);
    expect(ran).toBe(1);
    expect(refused).toEqual(['sunday:fs:write']);
  });

  it('drops plain messages from anyone else', () => {
    const raw = fakeIpcMain();
    const ipc = guardIpc(raw, (e) => e.sender === 'win');
    const got: unknown[] = [];
    ipc.on('sunday:pty:write', (_e, data) => void got.push(data));
    const l = raw.listeners.get('sunday:pty:write')!;
    l(trusted, 'ls');
    l(stranger, 'rm -rf ~');
    expect(got).toEqual(['ls']);
  });
});

describe('hardenWebview', () => {
  it('strips the preload and forces a sandbox, whatever the page asked for', () => {
    const prefs: Record<string, unknown> = {
      preload: 'file:///C:/evil/preload.js',
      nodeIntegration: true,
      contextIsolation: false,
      sandbox: false,
      webSecurity: false,
    };
    expect(hardenWebview(prefs, { src: 'http://localhost:3000/' })).toBe(true);
    expect(prefs).toEqual({
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    });
  });

  it('allows web pages and a blank guest, refuses files and other schemes', () => {
    expect(hardenWebview({}, { src: 'https://example.com/' })).toBe(true);
    expect(hardenWebview({}, { src: 'about:blank' })).toBe(true);
    expect(hardenWebview({}, {})).toBe(true);
    expect(hardenWebview({}, { src: 'file:///C:/Users/me/.ssh/id_rsa' })).toBe(false);
    expect(hardenWebview({}, { src: 'javascript:alert(1)' })).toBe(false);
  });
});

describe('language server settings from the window', () => {
  it('drops lspServers from a settings patch and keeps the rest', () => {
    expect(withoutProgramSettings({ theme: 'sunday-light', lspServers: { rust: ['calc.exe'] } })).toEqual({ theme: 'sunday-light' });
  });

  it('reads a server only from a well-formed settings entry', () => {
    expect(userLanguageServer({ rust: ['rust-analyzer', '--log'] }, 'rust')).toEqual({ command: 'rust-analyzer', args: ['--log'] });
    expect(userLanguageServer({ rust: ['rust-analyzer'] }, 'go')).toBeNull();
    expect(userLanguageServer({ rust: [] }, 'rust')).toBeNull();
    expect(userLanguageServer({ rust: [42] }, 'rust')).toBeNull();
    expect(userLanguageServer({ rust: 'rust-analyzer' }, 'rust')).toBeNull();
    expect(userLanguageServer(undefined, 'rust')).toBeNull();
    // An inherited property is not a configured server.
    expect(userLanguageServer({}, 'constructor')).toBeNull();
  });
});

describe('main.ts registers every IPC handler through the sender check', () => {
  it('has no raw ipcMain.handle / ipcMain.on calls', () => {
    const src = readFileSync(path.join(__dirname, 'main.ts'), 'utf8');
    const raw = src.split('\n').filter((line) => /ipcMain\.(handle|handleOnce|on|once|addListener)\(/.test(line));
    expect(raw).toEqual([]);
    expect((src.match(/^\s*ipc\.(handle|on)\(/gm) ?? []).length).toBeGreaterThan(100);
  });

  it('runs the window sandboxed and never asks the renderer for a language-server command', () => {
    const src = readFileSync(path.join(__dirname, 'main.ts'), 'utf8');
    expect(src).toMatch(/sandbox: true,/);
    expect(src).not.toMatch(/sandbox: false/);
    expect(src).not.toMatch(/'sunday:lsp:start'/);
    expect(src).toMatch(/setWindowOpenHandler/);
    expect(src).toMatch(/'will-navigate'/);
  });
});
