import { describe, expect, it } from 'vitest';
import { fetchSchema, isNonPublicIp, MAX_BYTES, MAX_REDIRECTS, schemaUrlProblem, type SchemaFetchDeps } from './schemaFetch.js';

/** A fake network: answers by URL, and records every URL fetched. */
function fakeNet(
  answers: Record<string, () => Response>,
  dns: Record<string, string[]> = {},
): SchemaFetchDeps & { fetched: string[] } {
  const fetched: string[] = [];
  return {
    fetched,
    fetch: async (url) => {
      fetched.push(url);
      const answer = answers[url];
      if (!answer) throw new Error(`unexpected fetch ${url}`);
      return answer();
    },
    lookup: async (host) => {
      if (!(host in dns)) throw new Error('ENOTFOUND');
      return dns[host];
    },
  };
}

const redirect = (to: string, status = 302) => () => new Response(null, { status, headers: { location: to } });
const json = (text: string) => () => new Response(text, { status: 200, headers: { 'content-type': 'application/json' } });

describe('isNonPublicIp', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:10.0.0.1', '::ffff:a00:1', '64:ff9b::a00:1', '2002:a00:1::1',
  ])('%s is not public', (ip) => expect(isNonPublicIp(ip)).toBe(true));
  it.each(['8.8.8.8', '172.32.0.1', '104.16.0.1', '2606:4700::1111'])('%s is public', (ip) => expect(isNonPublicIp(ip)).toBe(false));
  it('host names are never treated as addresses', () => {
    expect(isNonPublicIp('fe80.example.com')).toBe(false);
    expect(isNonPublicIp('localhost')).toBe(false);
  });
});

describe('schemaUrlProblem', () => {
  it('https to a public name is fine (its address is checked later)', () => {
    expect(schemaUrlProblem('https://www.schemastore.org/github-workflow.json')).toBeNull();
  });
  it('refuses http, file and other schemes', () => {
    expect(schemaUrlProblem('http://json.schemastore.org/x.json')).toMatch(/https only/);
    expect(schemaUrlProblem('file:///etc/passwd')).toMatch(/https only/);
  });
  it('refuses a user name or password in the URL', () => {
    expect(schemaUrlProblem('https://user:pw@example.com/s.json')).toMatch(/user name or password/);
  });
  it('refuses localhost and non-public address literals', () => {
    expect(schemaUrlProblem('https://localhost/s.json')).toMatch(/not a public address/);
    expect(schemaUrlProblem('https://api.localhost/s.json')).toMatch(/not a public address/);
    expect(schemaUrlProblem('https://127.0.0.1:8443/s.json')).toMatch(/not a public address/);
    expect(schemaUrlProblem('https://[::1]/s.json')).toMatch(/not a public address/);
    expect(schemaUrlProblem('https://[::ffff:169.254.169.254]/latest')).toMatch(/not a public address/);
  });
  it('refuses something that is not a URL', () => {
    expect(schemaUrlProblem('not a url')).toMatch(/not a URL/);
  });
});

describe('fetchSchema', () => {
  it('downloads a schema from a public host', async () => {
    const net = fakeNet({ 'https://schemas.example.com/a.json': json('{"type":"object"}') }, { 'schemas.example.com': ['93.184.216.34'] });
    expect(await fetchSchema('https://schemas.example.com/a.json', net)).toEqual({ ok: true, text: '{"type":"object"}' });
  });

  it('never fetches a host whose name resolves to a private address', async () => {
    const net = fakeNet({}, { 'intranet.example.com': ['93.184.216.34', '10.0.0.7'] });
    const r = await fetchSchema('https://intranet.example.com/s.json', net);
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/resolves to 10\.0\.0\.7/) });
    expect(net.fetched).toEqual([]);
  });

  it('checks every redirect: one to a private address is not followed', async () => {
    const net = fakeNet(
      { 'https://schemas.example.com/a.json': redirect('https://169.254.169.254/latest/meta-data') },
      { 'schemas.example.com': ['93.184.216.34'] },
    );
    const r = await fetchSchema('https://schemas.example.com/a.json', net);
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/169\.254\.169\.254 is not a public address/) });
    expect(net.fetched).toEqual(['https://schemas.example.com/a.json']);
  });

  it('a redirect to http is not followed', async () => {
    const net = fakeNet({ 'https://a.example.com/s.json': redirect('http://a.example.com/s.json', 301) }, { 'a.example.com': ['93.184.216.34'] });
    expect(await fetchSchema('https://a.example.com/s.json', net)).toEqual({ ok: false, error: expect.stringMatching(/https only/) });
  });

  it('follows a relative redirect on the same public host', async () => {
    const net = fakeNet(
      { 'https://a.example.com/old.json': redirect('/new.json', 308), 'https://a.example.com/new.json': json('{}') },
      { 'a.example.com': ['93.184.216.34'] },
    );
    expect(await fetchSchema('https://a.example.com/old.json', net)).toEqual({ ok: true, text: '{}' });
  });

  it(`stops after ${MAX_REDIRECTS} redirects`, async () => {
    const answers: Record<string, () => Response> = {};
    for (let i = 0; i <= MAX_REDIRECTS + 1; i++) answers[`https://a.example.com/${i}`] = redirect(`https://a.example.com/${i + 1}`);
    const net = fakeNet(answers, { 'a.example.com': ['93.184.216.34'] });
    expect(await fetchSchema('https://a.example.com/0', net)).toEqual({ ok: false, error: `more than ${MAX_REDIRECTS} redirects` });
    expect(net.fetched).toHaveLength(MAX_REDIRECTS + 1);
  });

  it('refuses a schema larger than the limit, by header or by size read', async () => {
    const host = { 'a.example.com': ['93.184.216.34'] };
    const declared = fakeNet({ 'https://a.example.com/big.json': () => new Response('{}', { headers: { 'content-length': String(MAX_BYTES + 1) } }) }, host);
    expect(await fetchSchema('https://a.example.com/big.json', declared)).toEqual({ ok: false, error: expect.stringMatching(/larger than/) });
    const big = new Uint8Array(MAX_BYTES + 10);
    const streamed = fakeNet({ 'https://a.example.com/big.json': () => new Response(new Blob([big]).stream()) }, host);
    expect(await fetchSchema('https://a.example.com/big.json', streamed)).toEqual({ ok: false, error: expect.stringMatching(/larger than/) });
  });

  it('reports HTTP errors, unknown hosts and time-outs without throwing', async () => {
    const host = { 'a.example.com': ['93.184.216.34'] };
    expect(await fetchSchema('https://a.example.com/x', fakeNet({ 'https://a.example.com/x': () => new Response('no', { status: 404 }) }, host)))
      .toEqual({ ok: false, error: 'HTTP 404 from a.example.com' });
    expect(await fetchSchema('https://nowhere.example.com/x', fakeNet({}))).toEqual({ ok: false, error: expect.stringMatching(/cannot find nowhere/) });
    const slow: SchemaFetchDeps = {
      lookup: async () => ['93.184.216.34'],
      timeoutMs: 50,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
    };
    expect(await fetchSchema('https://a.example.com/x', slow)).toEqual({ ok: false, error: 'no answer within 0.05 s' });
  });

  it('asks fetch not to follow redirects itself and to send no credentials', async () => {
    let seen: RequestInit | undefined;
    const net: SchemaFetchDeps = {
      lookup: async () => ['93.184.216.34'],
      fetch: async (_url, init) => {
        seen = init;
        return new Response('{}');
      },
    };
    await fetchSchema('https://a.example.com/s.json', net);
    expect(seen).toMatchObject({ redirect: 'manual', credentials: 'omit' });
  });
});
