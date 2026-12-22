/**
 * Schema downloads for language servers (YAML today): the server asks Sunday
 * for a schema's text (`vscode/content`) instead of fetching it itself, so
 * every download goes through these rules, whatever URL a file names:
 *
 * - https only, with the certificate checked (Node's fetch never skips it);
 * - no user name or password inside the URL;
 * - never a loopback, private, link-local or other non-public address, before
 *   and after every redirect, whether the URL names the address or a host
 *   name resolves to it (a file in a cloned repo cannot make Sunday call a
 *   router or a cloud metadata service);
 * - at most MAX_BYTES, MAX_REDIRECTS redirects and TIMEOUT_MS in all.
 *
 * Known gap: the address is checked when the name is looked up, and fetch
 * looks it up again, so a host whose DNS answer changes in between (DNS
 * rebinding) is not caught. The renderer checks the "Download schemas"
 * setting before it asks.
 */
import { BlockList, isIP } from 'node:net';

export const MAX_BYTES = 16 * 1024 * 1024;
export const MAX_REDIRECTS = 5;
export const TIMEOUT_MS = 20_000;

const NON_PUBLIC = new BlockList();
const V4: [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];
// IPv6, including every form that carries an IPv4 address inside it
// (compatible, NAT64, 6to4): a schema host never needs those. IPv4-mapped
// addresses (::ffff:a.b.c.d) need no rule: BlockList checks them against
// the IPv4 rules above.
const V6: [string, number][] = [
  ['::', 96],
  ['64:ff9b::', 96],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
];
for (const [net, prefix] of V4) NON_PUBLIC.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of V6) NON_PUBLIC.addSubnet(net, prefix, 'ipv6');

/** True for an IP address outside the public internet; false for names. */
export function isNonPublicIp(address: string): boolean {
  const kind = isIP(address);
  if (kind === 4) return NON_PUBLIC.check(address, 'ipv4');
  if (kind === 6) return NON_PUBLIC.check(address, 'ipv6');
  return false;
}

export interface SchemaFetchDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Every address a host name resolves to. */
  lookup: (host: string) => Promise<string[]>;
  /** Milliseconds; tests make it short. */
  timeoutMs?: number;
}

export type SchemaFetchResult = { ok: true; text: string } | { ok: false; error: string };

/** Why this URL may not be fetched, or null when its address is still to be checked. */
export function schemaUrlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return `not a URL: ${raw}`;
  }
  if (url.protocol !== 'https:') return `Sunday downloads schemas over https only (${url.protocol}//${url.host})`;
  if (url.username || url.password) return 'a schema URL may not carry a user name or password';
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || isNonPublicIp(host)) {
    return `${host} is not a public address`;
  }
  return null;
}

async function addressProblem(host: string, deps: SchemaFetchDeps): Promise<string | null> {
  if (isIP(host)) return null; // checked by schemaUrlProblem
  let addresses: string[];
  try {
    addresses = await deps.lookup(host);
  } catch (e) {
    return `cannot find ${host}: ${e instanceof Error ? e.message : String(e)}`;
  }
  if (!addresses.length) return `cannot find ${host}`;
  const bad = addresses.find(isNonPublicIp);
  return bad ? `${host} resolves to ${bad}, which is not a public address` : null;
}

async function readCapped(res: Response): Promise<SchemaFetchResult> {
  const declared = Number(res.headers.get('content-length') ?? NaN);
  if (declared > MAX_BYTES) return { ok: false, error: `schema is larger than ${MAX_BYTES / 1024 / 1024} MB` };
  if (!res.body) return { ok: true, text: '' };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      return { ok: false, error: `schema is larger than ${MAX_BYTES / 1024 / 1024} MB` };
    }
    chunks.push(value);
  }
  return { ok: true, text: new TextDecoder('utf-8').decode(Buffer.concat(chunks)) };
}

/** Download a schema's text under the rules above. Never throws. */
export async function fetchSchema(raw: string, deps: SchemaFetchDeps): Promise<SchemaFetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? TIMEOUT_MS);
  try {
    let current = raw;
    for (let hop = 0; ; hop++) {
      const urlProblem = schemaUrlProblem(current);
      if (urlProblem) return { ok: false, error: urlProblem };
      const url = new URL(current);
      const hostProblem = await addressProblem(url.hostname.replace(/^\[|\]$/g, ''), deps);
      if (hostProblem) return { ok: false, error: hostProblem };
      const res = await deps.fetch(url.href, {
        redirect: 'manual',
        signal: controller.signal,
        credentials: 'omit',
        headers: { Accept: 'application/json, application/schema+json, */*', 'User-Agent': 'SundayIDE' },
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return { ok: false, error: `HTTP ${res.status} without a location` };
        if (hop >= MAX_REDIRECTS) return { ok: false, error: `more than ${MAX_REDIRECTS} redirects` };
        current = new URL(location, url).href;
        continue;
      }
      if (!res.ok) return { ok: false, error: `HTTP ${res.status} from ${url.host}` };
      return await readCapped(res);
    }
  } catch (e) {
    if (controller.signal.aborted) return { ok: false, error: `no answer within ${(deps.timeoutMs ?? TIMEOUT_MS) / 1000} s` };
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }
}
