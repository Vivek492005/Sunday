/**
 * The request guard in real Chrome (audit item 7). Opt-in: Playwright is an
 * optional peer of browserd, so this runs only when SUNDAY_PLAYWRIGHT_CORE
 * names a playwright-core folder and Chrome is installed:
 *
 *   SUNDAY_PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core pnpm vitest run src/request-guard.live.test.ts
 *
 * A local server plays a public site (public.test) and a router on the
 * user's network (router.test, with a /secret page). Chrome reaches both
 * through --host-resolver-rules; the guard's DNS lookup is told public.test
 * is public and router.test private. Nothing may ever ask the router for
 * anything, whatever the public site does.
 */
import dns from 'node:dns';
import { existsSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserPolicy } from './policy.js';
import { createRequestGuard, type GuardRoute } from './request-guard.js';

const pwDir = process.env.SUNDAY_PLAYWRIGHT_CORE ?? '';
const enabled = !!pwDir && existsSync(path.join(pwDir, 'index.mjs'));

/* eslint-disable @typescript-eslint/no-explicit-any */
let chromium: any;
let server: http.Server;
let port = 0;
const hits: string[] = [];
const restoreDns: Array<() => void> = [];

beforeAll(async () => {
  if (!enabled) return;
  ({ chromium } = await import(pathToFileURL(path.join(pwDir, 'index.mjs')).href));
  server = http.createServer((req, res) => {
    hits.push(`${(req.headers.host ?? '').replace(/:\d+$/, '')}${req.url}`);
    const to = (loc: string) => (res.writeHead(302, { location: loc }), res.end());
    const html = (body: string) => (res.writeHead(200, { 'content-type': 'text/html' }), res.end(body));
    switch (req.url) {
      case '/ok':
        return html('<title>ok</title><p>public page</p>');
      case '/to-public':
        return to(`http://public.test:${port}/ok`);
      case '/to-router':
        return to(`http://router.test:${port}/secret`);
      case '/to-metadata':
        return to('http://169.254.169.254/latest/meta-data/');
      case '/chain':
        return to(`http://public.test:${port}/chain2`);
      case '/chain2':
        return to(`http://router.test:${port}/secret`);
      case '/subresources':
        return html(`<title>sub</title>
          <iframe src="http://router.test:${port}/secret"></iframe>
          <img src="http://192.168.1.1/x.png">
          <script>fetch('http://169.254.169.254/').then(() => (document.title = 'fetched'), () => (document.title = 'refused'));</script>`);
      case '/secret':
        return html('<p>ROUTER ADMIN</p>');
      default:
        res.writeHead(404);
        res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
  // Playwright's own requests (the guard's route.fetch) run in this process:
  // let them reach *.test too, except nodns.test, which stays unresolvable.
  const lookupCb = dns.lookup;
  const lookupP = dns.promises.lookup;
  const local = (h: string) => /\.test$/.test(h) && h !== 'nodns.test';
  (dns as any).lookup = (h: string, o: any, cb?: any) => {
    if (typeof o === 'function') [cb, o] = [o, {}];
    if (!local(h)) return lookupCb(h, o, cb);
    return o?.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4);
  };
  (dns.promises as any).lookup = async (h: string, o: any = {}) => {
    if (!local(h)) return lookupP(h, o);
    return o?.all ? [{ address: '127.0.0.1', family: 4 }] : { address: '127.0.0.1', family: 4 };
  };
  restoreDns.push(() => ((dns as any).lookup = lookupCb), () => ((dns.promises as any).lookup = lookupP));
});

afterAll(async () => {
  for (const r of restoreDns) r();
  await new Promise((r) => (server ? server.close(r) : r(undefined)));
});

async function browse(urls: string[], guarded = true) {
  const blocked: string[] = [];
  const guard = createRequestGuard({
    policy: new BrowserPolicy(),
    lookup: async (h) => {
      if (h === 'public.test' || h === 'nodns.test') return [{ address: '93.184.216.34' }];
      if (h === 'router.test') return [{ address: '192.168.1.1' }];
      throw new Error(`ENOTFOUND ${h}`);
    },
    onBlocked: (url, reason) => blocked.push(`${url}: ${reason}`),
  });
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--host-resolver-rules=MAP public.test 127.0.0.1, MAP router.test 127.0.0.1, MAP nodns.test 127.0.0.1'],
  });
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    if (guarded) await ctx.route('**/*', (route: GuardRoute) => guard(route));
    const page = await ctx.newPage();
    const pages: Array<{ url: string; title: string; text: string }> = [];
    for (const url of urls) {
      await page.goto(url, { waitUntil: 'load', timeout: 15_000 }).catch(() => undefined);
      await page.waitForTimeout(1000);
      pages.push({
        url: page.url(),
        title: await page.title().catch(() => ''),
        text: await page.evaluate(() => document.body?.innerText ?? '').catch(() => ''),
      });
    }
    return { blocked, pages };
  } finally {
    await browser.close();
  }
}

const routerHits = () => hits.filter((h) => h.startsWith('router.test'));

describe.skipIf(!enabled)('request guard in real Chrome (live)', () => {
  it('the test can see a leak: with no guard, a redirect chain reaches the router', async () => {
    const before = routerHits().length;
    const { pages } = await browse([`http://public.test:${port}/chain`], false);
    expect(routerHits().length).toBeGreaterThan(before);
    expect(pages[0].text).toContain('ROUTER ADMIN');
  }, 60_000);

  it('no redirect, chain, frame, image or fetch reaches a private address', async () => {
    const before = routerHits().length;
    const { blocked, pages } = await browse([
      `http://public.test:${port}/to-router`,
      `http://public.test:${port}/to-metadata`,
      `http://public.test:${port}/chain`,
      `http://public.test:${port}/subresources`,
    ]);
    expect(routerHits().length).toBe(before);
    for (const p of pages) expect(p.text).not.toContain('ROUTER ADMIN');
    expect(pages[3].title).toBe('refused');
    expect(blocked.some((b) => b.includes('router.test') && /redirect to/.test(b))).toBe(true);
    expect(blocked.some((b) => b.startsWith('http://169.254.169.254/latest/meta-data/'))).toBe(true);
    expect(blocked.some((b) => b.startsWith('http://192.168.1.1/x.png'))).toBe(true);
  }, 90_000);

  it('public pages and redirects between them still load, ending on the right address', async () => {
    const { blocked, pages } = await browse([`http://public.test:${port}/ok`, `http://public.test:${port}/to-public`]);
    expect(blocked).toEqual([]);
    expect(pages.map((p) => p.title)).toEqual(['ok', 'ok']);
    expect(pages[1].url).toBe(`http://public.test:${port}/ok`);
  }, 60_000);

  it('refuses a page it cannot fetch to check, so Chrome never follows its redirects alone', async () => {
    const before = hits.length;
    const { blocked } = await browse([`http://nodns.test:${port}/to-router`]);
    expect(hits.length).toBe(before);
    expect(blocked[0]).toMatch(/could not be checked before loading/);
  }, 60_000);
});
