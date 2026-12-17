import { describe, expect, it } from 'vitest';
import {
  BrowserPolicy,
  BrowserPolicyError,
  isLoopbackAddress,
  isNonPublicAddress,
  parseIPv6,
} from './policy.js';

function decide(url: string, approved: string[] = [], domains: string[] = []) {
  const policy = new BrowserPolicy({ approvedDomains: domains });
  return policy.checkNavigation(url, new Set(approved));
}

describe('BrowserPolicy', () => {
  it('blocks file:// always', () => {
    expect(() => decide('file:///etc/passwd')).toThrow(BrowserPolicyError);
    expect(() => decide('file:///etc/passwd')).toThrow(/file:\/\//);
  });

  it('blocks non-http(s) schemes', () => {
    expect(() => decide('javascript:alert(1)')).toThrow(BrowserPolicyError);
    expect(() => decide('data:text/html,<h1>x</h1>')).toThrow(BrowserPolicyError);
    expect(() => decide('chrome://settings')).toThrow(BrowserPolicyError);
  });

  it('blocks invalid URLs', () => {
    expect(() => decide('not a url')).toThrow(BrowserPolicyError);
    expect(() => decide('http://')).toThrow(BrowserPolicyError);
  });

  it('blocks private IPv4 ranges unless user-approved', () => {
    for (const host of ['192.168.1.10', '10.0.0.5', '172.16.4.2', '172.31.255.1', '169.254.169.254']) {
      expect(() => decide(`http://${host}/`), `host ${host}`).toThrow(/private network/);
    }
  });

  it('blocks private IPv6 ranges', () => {
    expect(() => decide('http://[fc00::1]/')).toThrow(/private network/);
    expect(() => decide('http://[fe80::1]/')).toThrow(/private network/);
  });

  it('always allows loopback', () => {
    expect(decide('http://localhost:3000/')).toEqual({ kind: 'allow' });
    expect(decide('http://127.0.0.1:8080/x')).toEqual({ kind: 'allow' });
    expect(decide('http://[::1]:3000/')).toEqual({ kind: 'allow' });
  });

  it('allows user-approved domains, exact and subdomain', () => {
    expect(decide('https://example.com/', [], ['example.com'])).toEqual({ kind: 'allow' });
    expect(decide('https://app.example.com/a', [], ['example.com'])).toEqual({ kind: 'allow' });
    // lookalike suffix must not match
    const d = decide('https://notexample.com/', [], ['example.com']);
    expect(d.kind).toBe('needsApproval');
  });

  it('allows an approved private IP when the user approved its domain entry', () => {
    // approvedDomains is domain-based; a private IP listed there is an
    // explicit user approval and wins over the private-range block.
    expect(decide('http://192.168.1.10/', [], ['192.168.1.10'])).toEqual({ kind: 'allow' });
  });

  it('returns needsApproval once for a new public origin', () => {
    const d = decide('https://example.com/docs');
    expect(d).toEqual({ kind: 'needsApproval', origin: 'https://example.com' });
    // …and allows it after the client approved the origin.
    expect(decide('https://example.com/other', ['https://example.com'])).toEqual({ kind: 'allow' });
    // A different origin still needs its own approval.
    expect(decide('https://other.org/', ['https://example.com']).kind).toBe('needsApproval');
  });

  it('treats ports as part of the origin', () => {
    const d = decide('http://example.com:4000/');
    expect(d).toEqual({ kind: 'needsApproval', origin: 'http://example.com:4000' });
  });

  it('host matching is case-insensitive', () => {
    expect(decide('http://LOCALHOST:3000/')).toEqual({ kind: 'allow' });
  });

  it('blocks the rest of the non-public IPv4 space', () => {
    for (const host of [
      '100.64.0.1', // carrier-grade NAT
      '100.127.255.254',
      '0.0.0.0',
      '192.0.0.8',
      '198.18.0.1', // benchmarking
      '224.0.0.251', // multicast
      '240.0.0.1', // reserved
      '255.255.255.255', // broadcast
    ]) {
      expect(() => decide(`http://${host}/`), `host ${host}`).toThrow(/private network/);
    }
    // Neighbours of those ranges stay public.
    for (const host of ['100.63.255.255', '100.128.0.1', '198.20.0.1', '223.255.255.255']) {
      expect(decide(`http://${host}/`).kind, `host ${host}`).toBe('needsApproval');
    }
  });

  it('blocks other spellings of the metadata address', () => {
    // The URL parser rewrites these to 169.254.169.254 before the policy runs.
    for (const url of [
      'http://2852039166/',
      'http://0xa9.0xfe.0xa9.0xfe/',
      'http://0251.0376.0251.0376/',
      'http://169.254.43518/',
    ]) {
      expect(() => decide(url), url).toThrow(/private network/);
    }
  });

  it('blocks IPv6 forms that carry a private IPv4 address', () => {
    for (const url of [
      'http://[::ffff:169.254.169.254]/', // IPv4-mapped
      'http://[::ffff:a9fe:a9fe]/',
      'http://[::ffff:10.0.0.1]/',
      'http://[::169.254.169.254]/', // IPv4-compatible
      'http://[64:ff9b::a9fe:a9fe]/', // NAT64
      'http://[2002:c0a8:0101::1]/', // 6to4 of 192.168.1.1
      'http://[::]/',
    ]) {
      expect(() => decide(url), url).toThrow(/private network/);
    }
  });

  it('blocks the whole of fe80::/10, site-local and multicast IPv6', () => {
    for (const url of ['http://[fe90::1]/', 'http://[febf::1]/', 'http://[fec0::1]/', 'http://[ff02::1]/', 'http://[fd12:3456::1]/']) {
      expect(() => decide(url), url).toThrow(/private network/);
    }
  });

  it('leaves public IPv6, and IPv6 forms of public IPv4, alone', () => {
    expect(decide('http://[2606:4700:4700::1111]/').kind).toBe('needsApproval');
    expect(decide('http://[::ffff:8.8.8.8]/').kind).toBe('needsApproval');
    expect(decide('http://[2002:0808:0808::1]/').kind).toBe('needsApproval');
  });

  it('does not mistake hostnames for IPv6 addresses', () => {
    // Before, any host starting with fc, fd or fe80 was refused.
    for (const host of ['fcbarcelona.com', 'fdic.gov', 'fe80.example.com', 'ff.example.org']) {
      expect(decide(`https://${host}/`), host).toEqual({ kind: 'needsApproval', origin: `https://${host}` });
    }
  });

  it('treats *.localhost as loopback', () => {
    expect(decide('http://app.localhost:5173/')).toEqual({ kind: 'allow' });
  });
});

describe('BrowserPolicy.checkRequest', () => {
  const policy = new BrowserPolicy({ approvedDomains: ['intranet.example', '192.168.1.10'] });

  it('blocks private addresses and file://', () => {
    expect(policy.checkRequest('http://169.254.169.254/latest/meta-data/')).toMatch(/private network/);
    expect(policy.checkRequest('http://10.0.0.1/admin')).toMatch(/private network/);
    expect(policy.checkRequest('http://[::ffff:7f00:2]/')).toMatch(/private network/);
    expect(policy.checkRequest('file:///etc/passwd')).toMatch(/file:\/\//);
  });

  it('lets public, loopback, approved and in-page URLs through without a prompt', () => {
    for (const url of [
      'https://cdn.example.net/app.js', // a public origin the agent never approved
      'http://localhost:3000/api',
      'http://127.0.0.1:8080/',
      'http://app.localhost/',
      'https://wiki.intranet.example/',
      'http://192.168.1.10/',
      'data:image/png;base64,AAAA',
      'blob:https://example.com/123',
      'about:blank',
    ]) {
      expect(policy.checkRequest(url), url).toBeNull();
    }
  });
});

describe('BrowserPolicy.hostToResolve', () => {
  const policy = new BrowserPolicy({ approvedDomains: ['intranet.example'] });

  it('asks for a lookup only for untrusted names', () => {
    expect(policy.hostToResolve('https://Evil.Example.com/x')).toBe('evil.example.com');
    expect(policy.hostToResolve('http://localhost:3000/')).toBeNull();
    expect(policy.hostToResolve('http://app.localhost/')).toBeNull();
    expect(policy.hostToResolve('https://wiki.intranet.example/')).toBeNull();
    expect(policy.hostToResolve('http://93.184.216.34/')).toBeNull();
    expect(policy.hostToResolve('http://[2606:4700::1111]/')).toBeNull();
    expect(policy.hostToResolve('data:text/html,x')).toBeNull();
  });
});

describe('address helpers', () => {
  it('parses IPv6 with and without a dotted tail', () => {
    expect(parseIPv6('::ffff:1.2.3.4')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x0102, 0x0304]);
    expect(parseIPv6('fe80::1%eth0')).toEqual([0xfe80, 0, 0, 0, 0, 0, 0, 1]);
    expect(parseIPv6('1:2:3:4:5:6:7:8')).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(parseIPv6('1::2::3')).toBeNull();
    expect(parseIPv6('1:2:3:4:5:6:7:8:9')).toBeNull();
    expect(parseIPv6('example.com')).toBeNull();
  });

  it('knows loopback answers apart from other private ones', () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('127.10.0.1')).toBe(true);
    expect(isLoopbackAddress('::1')).toBe(true);
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('10.0.0.1')).toBe(false);
    expect(isNonPublicAddress('10.0.0.1')).toBe(true);
    expect(isNonPublicAddress('8.8.8.8')).toBe(false);
  });
});
