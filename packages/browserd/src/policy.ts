/** Browser navigation security policy (§18.2), enforced server-side.
 *
 * Rules:
 *  - `file://` is always blocked; only http:/https: may navigate.
 *  - Loopback (`localhost`, `*.localhost`, `127.0.0.1`, `::1`) is always
 *    allowed.
 *  - User-approved domains (exact or subdomain) are always allowed.
 *  - Addresses outside the public internet (private, link-local such as the
 *    cloud metadata service, carrier-grade NAT, multicast, reserved, and IPv6
 *    forms that embed one of those) are blocked unless user-approved.
 *  - Any other origin: the first navigation returns `needsApproval` and does
 *    NOT navigate; the client retries with `approve: true` to record the
 *    origin as approved for the rest of the session.
 *  - Every request the page then makes (redirect hops, frames, images,
 *    fetch()) goes through `checkRequest` in the driver's request guard, so a
 *    public page cannot redirect or frame its way onto the user's network.
 *
 * Limitation: the guard resolves the hostname of each page and frame before
 * loading it and refuses names that point at a private address, but Chrome
 * resolves again on its own. A DNS-rebinding server that changes its answer
 * between the two lookups can still win; the browser runs in its own profile
 * with downloads disabled, so the blast radius stays small.
 */

export interface BrowserPolicyOptions {
  /** User-approved domains, e.g. ["example.com"] (covers subdomains). */
  approvedDomains?: string[];
}

/** A navigation the policy refuses outright. Surfaced as PolicyDenied. */
export class BrowserPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrowserPolicyError';
  }
}

export type NavigationDecision = { kind: 'allow' } | { kind: 'needsApproval'; origin: string };

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);

function isLoopbackHost(host: string): boolean {
  // RFC 6761: *.localhost always means this machine; Chrome resolves it
  // internally without DNS.
  return LOOPBACK.has(host) || host.endsWith('.localhost');
}

/**
 * Parse a dotted-quad IPv4 literal. The WHATWG URL parser already rewrites
 * the other spellings (2852039166, 0xa9.0xfe.0xa9.0xfe, 169.254.43518) into
 * this form, so URL hostnames only ever reach us as four decimal parts.
 */
export function parseIPv4(host: string): number[] | null {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
  const parts = host.split('.').map(Number);
  return parts.every((p) => p <= 255) ? parts : null;
}

/** Parse an IPv6 literal (no brackets) into its eight 16-bit groups. */
export function parseIPv6(host: string): number[] | null {
  if (!host.includes(':')) return null;
  let h = host.toLowerCase();
  const zone = h.indexOf('%');
  if (zone >= 0) h = h.slice(0, zone);
  // A dotted IPv4 tail (::ffff:1.2.3.4) becomes two hex groups.
  const lastColon = h.lastIndexOf(':');
  const tail = h.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIPv4(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    h = `${h.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = h.split('::');
  if (halves.length > 2) return null;
  const split = (s: string): string[] => (s === '' ? [] : s.split(':'));
  const head = split(halves[0]);
  const rest = halves.length === 2 ? split(halves[1]) : [];
  let groups: string[];
  if (halves.length === 2) {
    if (head.length + rest.length > 7) return null;
    groups = [...head, ...Array<string>(8 - head.length - rest.length).fill('0'), ...rest];
  } else {
    groups = head;
  }
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

/**
 * True for IPv4 addresses outside the public internet: "this network",
 * RFC 1918, loopback, link-local (169.254/16 holds the cloud metadata
 * service), carrier-grade NAT, IETF protocol assignments, benchmarking,
 * multicast, reserved and broadcast.
 */
function isNonPublicIPv4(b: number[]): boolean {
  const [first, second, third] = b;
  return (
    first === 0 || // 0.0.0.0/8
    first === 10 || // 10.0.0.0/8
    first === 127 || // 127.0.0.0/8
    (first === 100 && second >= 64 && second <= 127) || // 100.64.0.0/10
    (first === 169 && second === 254) || // 169.254.0.0/16
    (first === 172 && second >= 16 && second <= 31) || // 172.16.0.0/12
    (first === 192 && second === 0 && third === 0) || // 192.0.0.0/24
    (first === 192 && second === 168) || // 192.168.0.0/16
    (first === 198 && (second === 18 || second === 19)) || // 198.18.0.0/15
    first >= 224 // 224.0.0.0/4 multicast, 240.0.0.0/4 reserved, broadcast
  );
}

/** True for IPv6 addresses outside the public internet, including the forms
 *  that carry an IPv4 address inside them. */
function isNonPublicIPv6(g: number[]): boolean {
  const zerosUpTo = (n: number): boolean => g.slice(0, n).every((x) => x === 0);
  const embedded = (hi: number, lo: number): number[] => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
  if (zerosUpTo(8)) return true; // :: unspecified
  if (zerosUpTo(7) && g[7] === 1) return true; // ::1 loopback
  if (zerosUpTo(5) && g[5] === 0xffff) return isNonPublicIPv4(embedded(g[6], g[7])); // ::ffff:0:0/96
  if (zerosUpTo(6)) return isNonPublicIPv4(embedded(g[6], g[7])); // ::/96 IPv4-compatible
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
    return isNonPublicIPv4(embedded(g[6], g[7])); // 64:ff9b::/96 NAT64
  }
  if (g[0] === 0x2002) return isNonPublicIPv4(embedded(g[1], g[2])); // 2002::/16 6to4
  return (
    (g[0] & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (g[0] & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (g[0] & 0xffc0) === 0xfec0 || // fec0::/10 site-local (deprecated)
    (g[0] & 0xff00) === 0xff00 // ff00::/8 multicast
  );
}

/**
 * True when `host` is an IP literal outside the public internet. Hostnames
 * are never matched here, so names such as fdic.gov or fe80.example.com are
 * not mistaken for addresses.
 */
export function isNonPublicAddress(host: string): boolean {
  const h = normalizeHost(host);
  const v4 = parseIPv4(h);
  if (v4) return isNonPublicIPv4(v4);
  const v6 = parseIPv6(h);
  if (v6) return isNonPublicIPv6(v6);
  return false;
}

/** True for loopback addresses (127.0.0.0/8, ::1, and ::ffff:127.x). */
export function isLoopbackAddress(address: string): boolean {
  const h = normalizeHost(address);
  const v4 = parseIPv4(h);
  if (v4) return v4[0] === 127;
  const g = parseIPv6(h);
  if (!g) return false;
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true;
  return g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff && g[6] >> 8 === 127;
}

function normalizeHost(raw: string): string {
  let h = raw.toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1); // IPv6 literal
  if (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

function isIpLiteral(host: string): boolean {
  return parseIPv4(host) !== null || parseIPv6(host) !== null;
}

export class BrowserPolicy {
  private readonly approvedDomains: string[];

  constructor(opts: BrowserPolicyOptions = {}) {
    this.approvedDomains = (opts.approvedDomains ?? []).map((d) =>
      normalizeHost(d.trim()).replace(/^\*\./, ''),
    );
  }

  private domainApproved(host: string): boolean {
    return this.approvedDomains.some((d) => host === d || host.endsWith('.' + d));
  }

  /**
   * Classify a navigation target. Throws BrowserPolicyError when the target
   * is blocked; returns needsApproval (without navigating) for first-seen
   * public origins.
   */
  checkNavigation(targetUrl: string, approvedOrigins: ReadonlySet<string>): NavigationDecision {
    let url: URL;
    try {
      url = new URL(targetUrl);
    } catch {
      throw new BrowserPolicyError(`blocked: not a valid URL: ${targetUrl}`);
    }
    if (url.protocol === 'file:') {
      throw new BrowserPolicyError('blocked: file:// URLs are never allowed in the agent browser');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new BrowserPolicyError(`blocked: scheme "${url.protocol}" is not allowed (http/https only)`);
    }
    const host = normalizeHost(url.hostname);
    if (isLoopbackHost(host)) return { kind: 'allow' };
    if (this.domainApproved(host)) return { kind: 'allow' };
    if (isNonPublicAddress(host)) {
      throw new BrowserPolicyError(
        `blocked: private network address "${url.hostname}" is not user-approved`,
      );
    }
    const origin = url.origin;
    if (approvedOrigins.has(origin)) return { kind: 'allow' };
    return { kind: 'needsApproval', origin };
  }

  /**
   * Check one request a page makes after the agent's navigation was allowed:
   * a redirect hop, a frame, an image, a fetch(). Returns why it is blocked,
   * or null to let it through.
   *
   * Public origins pass without an approval prompt (pages load from CDNs and
   * follow links). Only the rules that keep the agent off the user's machine
   * and network apply: file:// and non-public addresses, unless approved.
   * data:, blob: and about: URLs never leave the page, so they pass.
   */
  checkRequest(targetUrl: string): string | null {
    let url: URL;
    try {
      url = new URL(targetUrl);
    } catch {
      return null;
    }
    if (url.protocol === 'file:') return 'file:// URLs are never allowed in the agent browser';
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = normalizeHost(url.hostname);
    if (isLoopbackHost(host) || this.domainApproved(host)) return null;
    if (isNonPublicAddress(host)) return `private network address "${url.hostname}" is not user-approved`;
    return null;
  }

  /**
   * The hostname the request guard should resolve before loading `targetUrl`
   * as a page or frame, or null when no lookup is needed: loopback names,
   * user-approved domains, IP literals (checkRequest already classified
   * them) and non-http URLs.
   */
  hostToResolve(targetUrl: string): string | null {
    let url: URL;
    try {
      url = new URL(targetUrl);
    } catch {
      return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = normalizeHost(url.hostname);
    if (isLoopbackHost(host) || this.domainApproved(host) || isIpLiteral(host)) return null;
    return host;
  }

  /**
   * True when `targetUrl` is on this machine or a user-approved domain. The
   * guard lets those pages load untouched (dev servers keep live reload and
   * streaming), because the user chose them.
   */
  isTrustedTarget(targetUrl: string): boolean {
    let url: URL;
    try {
      url = new URL(targetUrl);
    } catch {
      return false;
    }
    const host = normalizeHost(url.hostname);
    return isLoopbackHost(host) || this.domainApproved(host);
  }
}
