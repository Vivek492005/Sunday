import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { looksTextual, sendHttpRequest } from './httpClient.js';

let base = '';
let closedPort = 0;
const server = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    const u = new URL(req.url ?? '/', 'http://x');
    if (u.pathname === '/echo') {
      res.setHeader('content-type', 'application/json');
      res.setHeader('x-served', 'yes');
      res.statusCode = 201;
      res.end(JSON.stringify({ method: req.method, query: u.search, host: req.headers.host, auth: req.headers.authorization ?? null, body: Buffer.concat(chunks).toString('utf8') }));
    } else if (u.pathname === '/big') {
      res.setHeader('content-type', 'text/plain');
      res.end('x'.repeat(10_000));
    } else if (u.pathname === '/png') {
      res.setHeader('content-type', 'image/png');
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]));
    } else if (u.pathname === '/redirect') {
      res.statusCode = 302;
      res.setHeader('location', '/echo');
      res.end();
    } else if (u.pathname === '/slow') {
      // Never answers.
    } else {
      res.statusCode = 404;
      res.end('nope');
    }
  });
});

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const probe = http.createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  closedPort = (probe.address() as AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

describe('REST Client: sending a request', () => {
  it('sends the method, headers and body, and returns status, headers, body and time', async () => {
    const r = await sendHttpRequest({ method: 'post', url: `${base}/echo?a=1`, headers: [['Authorization', 'Bearer t'], ['Content-Type', 'application/json']], body: '{"x":1}' });
    if (!r.ok) throw new Error(r.error);
    expect(r.status).toBe(201);
    expect(r.headers).toContainEqual(['x-served', 'yes']);
    expect(JSON.parse(r.body)).toMatchObject({ method: 'POST', query: '?a=1', auth: 'Bearer t', body: '{"x":1}' });
    expect(r).toMatchObject({ binary: false, truncated: false, notSent: [] });
    expect(r.bodyBytes).toBe(Buffer.byteLength(r.body));
    expect(r.timeMs).toBeGreaterThanOrEqual(0);
  });

  it('leaves out the headers fetch sets itself, and says which', async () => {
    const r = await sendHttpRequest({ method: 'POST', url: `${base}/echo`, headers: [['Host', 'example.test'], ['Content-Length', '99'], ['X-Kept', '1']], body: 'abc' });
    if (!r.ok) throw new Error(r.error);
    expect(r.notSent).toEqual(['Host', 'Content-Length']);
    expect(JSON.parse(r.body).host).toBe(new URL(base).host);
  });

  it('follows redirects and reports the final URL', async () => {
    const r = await sendHttpRequest({ method: 'GET', url: `${base}/redirect`, headers: [] });
    expect(r.ok && r.url).toBe(`${base}/echo`);
  });

  it('stops reading at the size limit, and marks a binary body', async () => {
    const big = await sendHttpRequest({ method: 'GET', url: `${base}/big`, headers: [] }, { maxBytes: 1000 });
    expect(big).toMatchObject({ ok: true, bodyBytes: 1000, truncated: true });
    expect(big.ok && big.body).toHaveLength(1000);
    const png = await sendHttpRequest({ method: 'GET', url: `${base}/png`, headers: [] });
    expect(png).toMatchObject({ ok: true, binary: true, body: '', bodyBytes: 8 });
  });

  it('refuses what cannot be sent, before sending anything', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response('');
    }) as unknown as typeof fetch;
    const cases: [Parameters<typeof sendHttpRequest>[0], RegExp][] = [
      [{ method: 'GET', url: 'file:///etc/passwd', headers: [] }, /file: URLs cannot be sent/],
      [{ method: 'GET', url: 'not a url', headers: [] }, /not a URL/],
      [{ method: 'BREW', url: `${base}/`, headers: [] }, /BREW requests cannot be sent/],
      [{ method: 'GET', url: `${base}/`, headers: [], body: 'x' }, /GET request cannot have a body/],
      [{ method: 'GET', url: `${base}/`, headers: [['Bad Name', 'x']] }, /not a header name/],
    ];
    for (const [req, msg] of cases) {
      const r = await sendHttpRequest(req, { fetchImpl });
      expect(r.ok ? 'sent' : r.error, req.url).toMatch(msg);
    }
    expect(calls).toBe(0);
  });

  it('gives up after the time limit, can be cancelled, and names a refused connection', async () => {
    const slow = await sendHttpRequest({ method: 'GET', url: `${base}/slow`, headers: [] }, { timeoutMs: 300 });
    expect(slow).toMatchObject({ ok: false, error: 'No answer within 300 ms' });
    const ac = new AbortController();
    const pending = sendHttpRequest({ method: 'GET', url: `${base}/slow`, headers: [] }, { signal: ac.signal });
    setTimeout(() => ac.abort(), 100);
    expect(await pending).toMatchObject({ ok: false, error: 'Cancelled' });
    const refused = await sendHttpRequest({ method: 'GET', url: `http://127.0.0.1:${closedPort}/`, headers: [] });
    expect(refused.ok ? '' : refused.error).toMatch(/ECONNREFUSED/);
  });

  it('decides what is text by content type, else by whether the bytes are UTF-8', () => {
    const utf8 = new TextEncoder().encode('héllo');
    expect(looksTextual('application/vnd.api+json', utf8)).toBe(true);
    expect(looksTextual('image/svg+xml', utf8)).toBe(true);
    expect(looksTextual('application/octet-stream', utf8)).toBe(false);
    expect(looksTextual(null, utf8)).toBe(true);
    expect(looksTextual(null, new Uint8Array([0xff, 0xfe, 0x00]))).toBe(false);
  });
});
