// Go Live server: real HTTP requests against a temporary folder.
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LIVE_PREFIX, injectReload, liveRootFor, mimeType, resolveRequest, startLiveServer, type LiveServer } from './liveServer.js';

let dir: string;
let outside: string;
let server: LiveServer;

interface Reply {
  status: number;
  type: string;
  body: string;
  location?: string;
}

/** GET with an explicit Host header (fetch would not let a test set it). */
function get(urlPath: string, host = `127.0.0.1:${server.port}`): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.port, path: urlPath, headers: { host } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, type: String(res.headers['content-type'] ?? ''), body, location: res.headers.location }),
      );
    });
    req.on('error', reject);
    req.end();
  });
}

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sunday-live-'));
  outside = mkdtempSync(path.join(os.tmpdir(), 'sunday-live-out-'));
  writeFileSync(path.join(dir, 'index.html'), '<html><body><h1>Home</h1></body></html>');
  writeFileSync(path.join(dir, 'style.css'), 'h1{color:red}');
  mkdirSync(path.join(dir, 'pages'));
  writeFileSync(path.join(dir, 'pages', 'about page.html'), '<p>About</p>');
  writeFileSync(path.join(outside, 'secret.txt'), 'top secret');
  server = await startLiveServer({ root: dir });
});

afterEach(async () => {
  await server.stop();
  rmSync(dir, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe('Go Live server', () => {
  it('serves index.html with the reload script, and other files with their type', async () => {
    const home = await get('/');
    expect(home.status).toBe(200);
    expect(home.type).toContain('text/html');
    expect(home.body).toContain('<h1>Home</h1>');
    expect(home.body).toContain(`<script src="${LIVE_PREFIX}/reload.js"></script></body>`);
    const css = await get('/style.css');
    expect(css.type).toContain('text/css');
    expect(css.body).toBe('h1{color:red}');
    expect((await get(`${LIVE_PREFIX}/reload.js`)).body).toContain('EventSource');
  });

  it('serves names with spaces and gives the page address for a file', async () => {
    const url = server.urlFor(path.join(dir, 'pages', 'about page.html'));
    expect(url).toBe(`http://127.0.0.1:${server.port}/pages/about%20page.html`);
    const page = await get('/pages/about%20page.html');
    expect(page.status).toBe(200);
    expect(page.body).toContain('<p>About</p>');
    expect(server.urlFor(path.join(outside, 'secret.txt'))).toBe(server.url);
  });

  it('lists a folder without index.html, and redirects a folder without its slash', async () => {
    expect((await get('/pages')).location).toBe('/pages/');
    const list = await get('/pages/');
    expect(list.status).toBe(200);
    expect(list.body).toContain('about page.html');
  });

  it('refuses paths that leave the folder', async () => {
    for (const p of ['/../' + path.basename(outside) + '/secret.txt', '/%2e%2e/%2e%2e/etc/passwd', '/..%5c..%5csecret.txt', '/%E0%A4%A']) {
      const r = await get(p);
      expect(r.body, p).not.toContain('top secret');
      expect([403, 404], p).toContain(r.status);
    }
    expect((await get('/missing.html')).status).toBe(404);
  });

  it('refuses a link inside the folder that points outside it', async () => {
    try {
      symlinkSync(outside, path.join(dir, 'escape'), 'junction');
    } catch {
      return; // links not allowed on this machine
    }
    const r = await get('/escape/secret.txt');
    expect(r.status).toBe(403);
    expect(r.body).not.toContain('top secret');
  });

  it('answers only requests addressed to itself (no DNS rebinding)', async () => {
    expect((await get('/', 'evil.example:80')).status).toBe(403);
    expect((await get('/', `evil.example:${server.port}`)).status).toBe(403);
    expect((await get('/', `localhost:${server.port}`)).status).toBe(200);
  });

  it('tells listening pages about a change: style sheets swap, other files reload', async () => {
    const events: string[] = [];
    const req = http.request({ host: '127.0.0.1', port: server.port, path: `${LIVE_PREFIX}/events`, headers: { host: `127.0.0.1:${server.port}` } });
    const opened = new Promise<void>((resolve) => {
      req.on('response', (res) => {
        res.setEncoding('utf8');
        res.on('data', (c: string) => {
          events.push(c);
          resolve();
        });
      });
    });
    req.end();
    await opened;
    expect(server.clients()).toBe(1);
    server.notifyChange(path.join(dir, 'style.css'));
    server.notifyChange(path.join(dir, 'index.html'));
    await new Promise((r) => setTimeout(r, 100));
    const data = events.join('');
    expect(data).toContain('data: {"css":true}');
    expect(data).toContain('data: {"css":false}');
    req.destroy();
  });

  it('places the reload script before </body>, or at the end', () => {
    expect(injectReload('<p>x</p></BODY></html>')).toMatch(/<p>x<\/p><script [^>]+><\/script><\/BODY>/);
    expect(injectReload('<p>x</p>')).toMatch(/^<p>x<\/p><script /);
    expect(mimeType('a.SVG')).toBe('image/svg+xml');
    expect(mimeType('a.unknown')).toBe('application/octet-stream');
  });
});

describe('liveRootFor', () => {
  const dirs = new Set([path.resolve('/w/site'), path.resolve('/w/other')]);
  const isDir = (p: string) => dirs.has(path.resolve(p));

  it('serves the open folder when the page is inside it', () => {
    expect(liveRootFor('/w/site', '/w/site/pages/a.html', isDir)).toBe(path.resolve('/w/site'));
  });

  it("serves the page's own folder when the page is outside the open folder", () => {
    expect(liveRootFor('/w/site', '/w/other/b.html', isDir)).toBe(path.resolve('/w/other'));
  });

  it("uses the page's folder when no folder is open", () => {
    expect(liveRootFor(null, '/w/other/b.html', isDir)).toBe(path.resolve('/w/other'));
  });

  it('serves the open folder with no page, and refuses relative paths', () => {
    expect(liveRootFor('/w/site', null, isDir)).toBe(path.resolve('/w/site'));
    expect(liveRootFor('site', 'b.html', isDir)).toBeNull();
    expect(liveRootFor(null, null, isDir)).toBeNull();
  });
});

describe('resolveRequest on Windows', () => {
  // posix.normalize already folds "..", so the path check's job is a drive or
  // stream path smuggled into the URL: refused outright, never probed on disk.
  it.runIf(process.platform === 'win32')('refuses a drive path in the URL', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'sunday-live-drive-'));
    try {
      expect(await resolveRequest(root, '/C:/Windows/win.ini')).toBeNull();
      expect(await resolveRequest(root, '/c:%5CWindows%5Cwin.ini')).toBeNull();
      expect(await resolveRequest(root, '/..%2F..%2Fwin.ini')).toBe(path.join(root, 'win.ini'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
