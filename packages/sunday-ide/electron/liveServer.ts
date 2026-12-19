/**
 * Go Live: a small static file server for the open folder, with live reload.
 *
 * - Listens on 127.0.0.1 only, and answers only requests whose Host header
 *   names this server, so a web page cannot reach it through DNS rebinding.
 * - Serves files inside the root folder only: ".." and links that point
 *   outside the folder are refused.
 * - HTML pages get one small script that reloads the page when a file in the
 *   folder changes (style sheets are swapped in place, without a reload).
 */
import { createReadStream, promises as fsp } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

export const LIVE_PREFIX = '/__sunday_live';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
};

export function mimeType(file: string): string {
  return MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

/** The reload script every served HTML page loads. */
export const RELOAD_SCRIPT = `(() => {
  const es = new EventSource('${LIVE_PREFIX}/events');
  es.onmessage = (e) => {
    let msg = {};
    try { msg = JSON.parse(e.data); } catch { /* reload below */ }
    if (msg.css) {
      const links = [...document.querySelectorAll('link[rel~="stylesheet"]')];
      if (links.length) {
        for (const l of links) {
          const u = new URL(l.href, location.href);
          if (u.origin !== location.origin) continue;
          u.searchParams.set('sunday-live', String(Date.now()));
          l.href = u.pathname + u.search;
        }
        return;
      }
    }
    location.reload();
  };
})();
`;

/** Add the reload script to an HTML page: before </body>, else at the end. */
export function injectReload(html: string): string {
  const tag = `<script src="${LIVE_PREFIX}/reload.js"></script>`;
  const at = html.search(/<\/body\s*>/i);
  return at >= 0 ? html.slice(0, at) + tag + html.slice(at) : html + tag;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * The folder Go Live serves: the open folder when the page is inside it,
 * otherwise the page's own folder, so a page opened from elsewhere is never
 * swapped for the open folder's index.
 */
export function liveRootFor(folder: string | null, file: string | null, isDir: (p: string) => boolean): string | null {
  const page = file && path.isAbsolute(file) ? path.resolve(file) : null;
  const open = folder && path.isAbsolute(folder) ? path.resolve(folder) : null;
  if (open && isDir(open) && (!page || isInside(open, page))) return open;
  if (page) return isDir(page) ? page : path.dirname(page);
  return open && !isDir(open) ? path.dirname(open) : null;
}

/**
 * Map a request path to a file inside root, or null when it is outside, has a
 * NUL byte, or cannot be decoded. Links are followed and checked again.
 */
export async function resolveRequest(root: string, urlPath: string): Promise<string | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const target = path.resolve(root, '.' + path.posix.normalize('/' + decoded.replace(/\\/g, '/')));
  if (!isInside(root, target)) return null;
  try {
    const [realRoot, realTarget] = await Promise.all([fsp.realpath(root), fsp.realpath(target)]);
    return isInside(realRoot, realTarget) ? realTarget : null;
  } catch {
    return target; // does not exist: the caller answers 404
  }
}

export interface LiveServer {
  readonly root: string;
  readonly port: number;
  /** http://127.0.0.1:<port>/ */
  readonly url: string;
  /** The page address for a file inside root. */
  urlFor(file: string): string;
  /** Tell open pages that a file changed: style sheets swap, anything else reloads. */
  notifyChange(file: string): void;
  /** How many pages are listening for changes. */
  clients(): number;
  stop(): Promise<void>;
}

export async function startLiveServer(opts: { root: string; port?: number }): Promise<LiveServer> {
  const root = path.resolve(opts.root);
  const sse = new Set<http.ServerResponse>();
  let port = 0;

  const allowedHosts = (): Set<string> => new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  const send = (res: http.ServerResponse, status: number, body: string, type = 'text/plain; charset=utf-8'): void => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(body);
  };

  const listing = async (dir: string, urlPath: string): Promise<string> => {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    const base = urlPath.endsWith('/') ? urlPath : urlPath + '/';
    const items = entries
      .filter((e) => !e.name.startsWith('.'))
      .map((e) => {
        const name = e.name + (e.isDirectory() ? '/' : '');
        return `<li><a href="${escapeHtml(base + encodeURIComponent(e.name) + (e.isDirectory() ? '/' : ''))}">${escapeHtml(name)}</a></li>`;
      })
      .join('\n');
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(base)}</title>` +
      `<style>body{font:14px system-ui,sans-serif;margin:2rem;color:#222}a{text-decoration:none}li{margin:.2rem 0}</style></head>` +
      `<body><h1 style="font-size:1.1rem">${escapeHtml(base)}</h1><ul>${base !== '/' ? '<li><a href="../">../</a></li>' : ''}${items}</ul></body></html>`;
  };

  const server = http.createServer((req, res) => {
    void (async () => {
      if (!allowedHosts().has(String(req.headers.host ?? '').toLowerCase())) return send(res, 403, 'Forbidden');
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
      const urlPath = (req.url ?? '/').split('?')[0];

      if (urlPath === `${LIVE_PREFIX}/reload.js`) return send(res, 200, RELOAD_SCRIPT, 'text/javascript; charset=utf-8');
      if (urlPath === `${LIVE_PREFIX}/events`) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write(': connected\n\n');
        sse.add(res);
        req.on('close', () => sse.delete(res));
        return;
      }

      const target = await resolveRequest(root, urlPath);
      if (!target) return send(res, 403, 'Forbidden');
      let stat;
      try {
        stat = await fsp.stat(target);
      } catch {
        return send(res, 404, `Not found: ${urlPath}`);
      }
      let file = target;
      if (stat.isDirectory()) {
        if (!urlPath.endsWith('/')) {
          res.writeHead(301, { Location: urlPath + '/' });
          return res.end();
        }
        const index = path.join(target, 'index.html');
        try {
          if ((await fsp.stat(index)).isFile()) file = index;
          else throw new Error('no index');
        } catch {
          const page = injectReload(await listing(target, urlPath));
          return send(res, 200, req.method === 'HEAD' ? '' : page, 'text/html; charset=utf-8');
        }
      }
      const type = mimeType(file);
      if (type.startsWith('text/html')) {
        const html = injectReload(await fsp.readFile(file, 'utf8'));
        return send(res, 200, req.method === 'HEAD' ? '' : html, type);
      }
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      if (req.method === 'HEAD') return res.end();
      createReadStream(file).on('error', () => res.destroy()).pipe(res);
    })().catch(() => {
      if (!res.headersSent) send(res, 500, 'Server error');
      else res.destroy();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}/`;

  return {
    root,
    port,
    url,
    urlFor(file: string): string {
      const rel = path.relative(root, path.resolve(file));
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return url;
      return url + rel.split(path.sep).map(encodeURIComponent).join('/');
    },
    notifyChange(file: string): void {
      const css = path.extname(file).toLowerCase() === '.css';
      const data = `data: ${JSON.stringify({ css })}\n\n`;
      for (const res of sse) res.write(data);
    },
    clients: () => sse.size,
    stop: () =>
      new Promise<void>((resolve) => {
        for (const res of sse) res.end();
        sse.clear();
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}
