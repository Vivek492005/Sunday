import { describe, expect, it } from 'vitest';
import { BrowserPolicy } from './policy.js';
import {
  MAX_REDIRECTS,
  createRequestGuard,
  pageLoadBlockReason,
  redirectPage,
  type GuardResponse,
  type GuardRoute,
  type LookupFn,
} from './request-guard.js';

/** A Playwright-shaped route that records what the guard did with it. */
function fakeRoute(
  url: string,
  resourceType: string,
  response?: { status: number; headers?: Record<string, string> } | 'network-error',
) {
  const calls: string[] = [];
  let fulfilled: GuardResponse | undefined;
  let served: { status: number; contentType: string; body: string } | undefined;
  const route: GuardRoute = {
    request: () => ({ url: () => url, resourceType: () => resourceType }),
    abort: async (code) => {
      calls.push(`abort:${code}`);
    },
    continue: async () => {
      calls.push('continue');
    },
    fetch: async (opts) => {
      calls.push(`fetch:maxRedirects=${opts.maxRedirects}`);
      if (response === 'network-error' || !response) throw new Error('net::ERR_CONNECTION_REFUSED');
      return { status: () => response.status, headers: () => response.headers ?? {} };
    },
    fulfill: async (opts) => {
      calls.push('fulfill');
      if ('response' in opts) fulfilled = opts.response;
      else served = opts;
    },
  };
  return { route, calls, fulfilled: () => fulfilled, served: () => served };
}

/** DNS stub: names map to fixed answers; anything else fails to resolve. */
function fakeLookup(table: Record<string, string[]>): LookupFn {
  return async (host) => {
    const answers = table[host];
    if (!answers) throw new Error(`ENOTFOUND ${host}`);
    return answers.map((address) => ({ address }));
  };
}

const PUBLIC_DNS = fakeLookup({
  'example.com': ['93.184.216.34'],
  'cdn.example.net': ['151.101.1.1'],
  'rebind.attacker.test': ['10.0.0.7'],
  'mixed.attacker.test': ['93.184.216.34', '169.254.169.254'],
  'lvh.me': ['127.0.0.1'],
});

function guardWith(policy = new BrowserPolicy()) {
  const blocked: Array<{ url: string; reason: string; kind: string }> = [];
  const guard = createRequestGuard({
    policy,
    lookup: PUBLIC_DNS,
    onBlocked: (url, reason, kind) => blocked.push({ url, reason, kind }),
  });
  return { guard, blocked };
}

describe('request guard: redirects', () => {
  it('refuses a page that redirects to the cloud metadata address', async () => {
    const { guard, blocked } = guardWith();
    const r = fakeRoute('https://example.com/go', 'document', {
      status: 302,
      headers: { location: 'http://169.254.169.254/latest/meta-data/' },
    });
    await guard(r.route);
    expect(r.calls).toEqual(['fetch:maxRedirects=0', 'abort:blockedbyclient']);
    expect(blocked[0]).toMatchObject({ url: 'http://169.254.169.254/latest/meta-data/', kind: 'page' });
    expect(blocked[0].reason).toMatch(/^redirect to private network address/);
  });

  it('resolves relative redirect targets against the page URL', async () => {
    const { guard } = guardWith();
    const r = fakeRoute('https://example.com/a', 'document', {
      status: 301,
      headers: { location: '//10.0.0.1/admin' },
    });
    await guard(r.route);
    expect(r.calls.at(-1)).toBe('abort:blockedbyclient');
  });

  it('refuses a redirect to a public name that resolves to a private address', async () => {
    const { guard, blocked } = guardWith();
    const r = fakeRoute('https://example.com/a', 'document', {
      status: 307,
      headers: { location: 'https://rebind.attacker.test/' },
    });
    await guard(r.route);
    expect(r.calls.at(-1)).toBe('abort:blockedbyclient');
    expect(blocked[0].reason).toMatch(/resolves to a private network address \(10\.0\.0\.7\)/);
  });

  it('serves an allowed redirect as a page that navigates on, so the next hop is checked too', async () => {
    // Chrome follows an HTTP redirect without asking the guard again, so
    // handing it the 302 would let a second hop reach a private address.
    const { guard, blocked } = guardWith();
    const r = fakeRoute('https://example.com/a', 'document', {
      status: 302,
      headers: { location: 'https://cdn.example.net/next?a=1&b="2"' },
    });
    await guard(r.route);
    expect(r.calls).toEqual(['fetch:maxRedirects=0', 'fulfill']);
    expect(r.fulfilled()).toBeUndefined();
    expect(r.served()).toMatchObject({ status: 200, contentType: 'text/html; charset=utf-8' });
    expect(r.served()?.body).toContain('<meta http-equiv="refresh" content="0;url=https://cdn.example.net/next?a=1&amp;b=%222%22">');
    expect(blocked).toEqual([]);
  });

  it('refuses a redirect to an address that is not a web page', async () => {
    const { guard, blocked } = guardWith();
    const r = fakeRoute('https://example.com/a', 'document', { status: 302, headers: { location: 'javascript:alert(1)' } });
    await guard(r.route);
    expect(r.calls.at(-1)).toBe('abort:blockedbyclient');
    expect(blocked[0].reason).toMatch(/not a web address/);
  });

  it('stops a redirect loop after MAX_REDIRECTS hops from one address', async () => {
    const { guard, blocked } = guardWith();
    for (let i = 0; i < MAX_REDIRECTS; i++) {
      const r = fakeRoute('https://example.com/loop', 'document', { status: 302, headers: { location: '/loop' } });
      await guard(r.route);
      expect(r.calls.at(-1), `hop ${i + 1}`).toBe('fulfill');
    }
    const last = fakeRoute('https://example.com/loop', 'document', { status: 302, headers: { location: '/loop' } });
    await guard(last.route);
    expect(last.calls.at(-1)).toBe('abort:blockedbyclient');
    expect(blocked.at(-1)?.reason).toBe('too many redirects');
  });

  it('serves an ordinary public page from the checked fetch', async () => {
    const { guard } = guardWith();
    const r = fakeRoute('https://example.com/', 'document', { status: 200 });
    await guard(r.route);
    expect(r.calls).toEqual(['fetch:maxRedirects=0', 'fulfill']);
  });

  it('refuses a page it could not fetch to check, instead of loading it unchecked', async () => {
    // Loading it with continue() would let Chrome follow its redirects
    // without the guard: a site could fail the guard's fetch on purpose.
    const { guard, blocked } = guardWith();
    const r = fakeRoute('https://example.com/', 'document', 'network-error');
    await guard(r.route);
    expect(r.calls).toEqual(['fetch:maxRedirects=0', 'abort:blockedbyclient']);
    expect(blocked[0]).toMatchObject({ url: 'https://example.com/', kind: 'page' });
    expect(blocked[0].reason).toMatch(/could not be checked before loading \(net::ERR_CONNECTION_REFUSED\)/);
  });
});

describe('request guard: pages, frames and subresources', () => {
  it('refuses a frame or page on a private address before any request is made', async () => {
    const { guard, blocked } = guardWith();
    const r = fakeRoute('http://192.168.0.1/', 'document');
    await guard(r.route);
    expect(r.calls).toEqual(['abort:blockedbyclient']);
    expect(blocked[0].kind).toBe('page');
  });

  it('refuses a page whose name has any private answer', async () => {
    const { guard } = guardWith();
    const r = fakeRoute('https://mixed.attacker.test/', 'document');
    await guard(r.route);
    expect(r.calls).toEqual(['abort:blockedbyclient']);
  });

  it('refuses fetch(), images and scripts aimed at private addresses', async () => {
    const { guard, blocked } = guardWith();
    for (const [url, type] of [
      ['http://169.254.169.254/latest/meta-data/iam', 'fetch'],
      ['http://10.1.2.3/logo.png', 'image'],
      ['http://[fd00::5]/x.js', 'script'],
    ] as const) {
      const r = fakeRoute(url, type);
      await guard(r.route);
      expect(r.calls, url).toEqual(['abort:blockedbyclient']);
    }
    expect(blocked.map((b) => b.kind)).toEqual(['resource', 'resource', 'resource']);
  });

  it('passes public subresources straight through, without a lookup or a fetch', async () => {
    const { guard } = guardWith();
    const r = fakeRoute('https://unknown-cdn.invalid/lib.js', 'script');
    await guard(r.route);
    expect(r.calls).toEqual(['continue']);
  });

  it('leaves loopback dev servers and approved domains untouched', async () => {
    const { guard } = guardWith(new BrowserPolicy({ approvedDomains: ['intranet.example'] }));
    for (const url of ['http://localhost:5173/', 'http://127.0.0.1:3000/', 'https://wiki.intranet.example/']) {
      const r = fakeRoute(url, 'document', { status: 302, headers: { location: 'http://10.0.0.1/' } });
      await guard(r.route);
      expect(r.calls, url).toEqual(['continue']);
    }
  });

  it('allows a name that resolves to loopback, like the 127.0.0.1 literal', async () => {
    const { guard } = guardWith();
    const r = fakeRoute('http://lvh.me:3000/', 'document', { status: 200 });
    await guard(r.route);
    expect(r.calls).toEqual(['fetch:maxRedirects=0', 'fulfill']);
  });
});

describe('redirectPage', () => {
  it('escapes the address so it cannot end the attribute', () => {
    const html = redirectPage('https://a.example/x?q=<script>&r="1"');
    expect(html).not.toContain('<script>');
    expect(html).toContain('content="0;url=https://a.example/x?q=&lt;script&gt;&amp;r=&quot;1&quot;"');
  });
});

describe('pageLoadBlockReason', () => {
  const policy = new BrowserPolicy();

  it('leaves names that do not resolve to the browser', async () => {
    expect(await pageLoadBlockReason(policy, 'https://nowhere.invalid/', PUBLIC_DNS)).toBeNull();
  });

  it('never looks up IP literals or trusted hosts', async () => {
    let lookups = 0;
    const counting: LookupFn = async (host) => {
      lookups++;
      return PUBLIC_DNS(host);
    };
    await pageLoadBlockReason(policy, 'http://93.184.216.34/', counting);
    await pageLoadBlockReason(policy, 'http://localhost:3000/', counting);
    expect(lookups).toBe(0);
    await pageLoadBlockReason(policy, 'https://example.com/', counting);
    expect(lookups).toBe(1);
  });
});
