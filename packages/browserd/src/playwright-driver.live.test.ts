/**
 * The Playwright driver in the browser already on this computer. Opt-in,
 * because it starts Google Chrome or Microsoft Edge:
 *
 *   SUNDAY_BROWSER_LIVE=1 pnpm vitest run src/playwright-driver.live.test.ts
 *
 * Nothing is downloaded: playwright-core drives the installed browser.
 */
import { rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PlaywrightDriver, profileDirFor } from './playwright-driver.js';
import { BrowserPolicy } from './policy.js';

const enabled = process.env.SUNDAY_BROWSER_LIVE === '1';
const workspaceRoot = path.join(tmpdir(), `sunday-browser-live-${process.pid}`);

let server: http.Server;
let port = 0;
let driver: PlaywrightDriver;

beforeAll(async () => {
  if (!enabled) return;
  server = http.createServer((req, res) => {
    // The form page forbids every script, as a strict site would: the scan must still run.
    res.writeHead(200, {
      'content-type': 'text/html',
      ...(req.url === '/form' ? { 'content-security-policy': "script-src 'none'" } : {}),
    });
    res.end(
      req.url === '/form'
        ? '<title>Form</title><main><img src="data:," ><button></button></main>'
        : '<title>Sunday live page</title><main><h1>Hello from the live test</h1><a href="/form">form</a></main>',
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
  driver = new PlaywrightDriver({ workspaceRoot, headless: true, policy: new BrowserPolicy({}) });
});

afterAll(async () => {
  if (!enabled) return;
  await driver?.close().catch(() => undefined);
  await new Promise<void>((r) => server.close(() => r()));
  // The profile this test made (never the user's own browser profile).
  rmSync(profileDirFor(workspaceRoot), { recursive: true, force: true });
});

describe.skipIf(!enabled)('PlaywrightDriver with the installed Chrome or Edge', () => {
  it('opens a local page and reads its title', async () => {
    const r = await driver.open(`http://127.0.0.1:${port}/`);
    expect(r.title).toBe('Sunday live page');
  }, 60_000);

  it('takes a real PNG screenshot', async () => {
    const png = await driver.screenshot();
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(png.length).toBeGreaterThan(2000);
  }, 30_000);

  it('runs an axe accessibility scan that finds the unlabelled button and image, on a page that forbids scripts', async () => {
    await driver.open(`http://127.0.0.1:${port}/form`);
    const scan = await driver.a11yScan();
    const ids = scan.violations.map((v) => v.id);
    expect(ids).toContain('button-name');
    expect(ids).toContain('image-alt');
  }, 60_000);
});
