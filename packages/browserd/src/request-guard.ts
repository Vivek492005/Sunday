/**
 * Request guard for the agent browser.
 *
 * The policy check in server.ts sees only the URL the agent asked to open.
 * Without this guard, that page could redirect, frame or fetch an address on
 * the user's network (a router admin page, the cloud metadata service at
 * 169.254.169.254) and the agent would read the answer. The guard runs on
 * every request the browser context makes:
 *
 *  - a request to a blocked address is aborted;
 *  - pages and frames from untrusted hosts have their hostname resolved
 *    first, and a name that points at a private address is refused;
 *  - pages and frames from untrusted hosts are fetched with redirects
 *    switched off, so each hop is checked before the browser follows it;
 *  - an allowed redirect is answered with a page that navigates to the next
 *    address, because Chrome follows an HTTP redirect without asking the
 *    guard again: the next hop is a new request, checked like the first;
 *  - a page or frame the guard cannot fetch is refused, because letting it
 *    load unchecked would let Chrome follow its redirects unchecked.
 *
 * Loopback and user-approved hosts load untouched, so dev servers keep live
 * reload and streaming responses.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { isLoopbackAddress, isNonPublicAddress, type BrowserPolicy } from './policy.js';

/** The parts of a Playwright Route the guard uses. */
export interface GuardRoute {
  request(): { url(): string; resourceType(): string };
  abort(errorCode?: string): Promise<void>;
  continue(): Promise<void>;
  fetch(opts: { maxRedirects: number }): Promise<GuardResponse>;
  fulfill(
    opts: { response: GuardResponse } | { status: number; contentType: string; body: string },
  ): Promise<void>;
}

/** The parts of a Playwright APIResponse the guard uses. */
export interface GuardResponse {
  status(): number;
  headers(): Record<string, string>;
}

export type LookupFn = (host: string) => Promise<Array<{ address: string }>>;

export interface RequestGuardOptions {
  policy: BrowserPolicy;
  /** Resolves a hostname to every address it has. Tests inject one. */
  lookup?: LookupFn;
  /** Told about every request the guard refuses: a page or frame load, or
   *  any other resource. */
  onBlocked?: (url: string, reason: string, kind: 'page' | 'resource') => void;
}

const defaultLookup: LookupFn = (host) => dnsLookup(host, { all: true, verbatim: true });

/** How many times one address may redirect within REDIRECT_WINDOW_MS. */
export const MAX_REDIRECTS = 20;
const REDIRECT_WINDOW_MS = 10_000;

function escapeHtmlAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * The page served in place of an allowed redirect: it navigates to `next`
 * at once, as a new request the guard sees. It carries no content from the
 * redirecting site.
 */
export function redirectPage(next: string): string {
  const a = escapeHtmlAttr(next);
  return `<!doctype html><meta http-equiv="refresh" content="0;url=${a}"><title>Redirecting</title><p>Redirecting to <a href="${a}">${a}</a></p>`;
}

/** Resource types that load a page: the main frame and iframes. */
function isPageLoad(resourceType: string): boolean {
  return resourceType === 'document';
}

/**
 * Why loading `url` as a page or frame is blocked, or null. Combines the
 * address rules with a DNS check: a public name that points at a private
 * address is refused. A name that points at loopback is allowed, the same as
 * the 127.0.0.1 literal. A name that does not resolve is left to the browser,
 * which shows its own error page.
 */
export async function pageLoadBlockReason(
  policy: BrowserPolicy,
  url: string,
  lookup: LookupFn = defaultLookup,
): Promise<string | null> {
  const direct = policy.checkRequest(url);
  if (direct) return direct;
  const host = policy.hostToResolve(url);
  if (!host) return null;
  let answers: Array<{ address: string }>;
  try {
    answers = await lookup(host);
  } catch {
    return null;
  }
  for (const { address } of answers) {
    if (isNonPublicAddress(address) && !isLoopbackAddress(address)) {
      return `"${host}" resolves to a private network address (${address})`;
    }
  }
  return null;
}

/** Build the handler to install with `context.route('**\/*', handler)`. */
export function createRequestGuard(opts: RequestGuardOptions): (route: GuardRoute) => Promise<void> {
  const { policy, onBlocked } = opts;
  const lookup = opts.lookup ?? defaultLookup;
  // Chrome stops an HTTP redirect loop after 20 hops; served redirects are
  // separate navigations, so the guard counts them itself.
  const recentRedirects = new Map<string, number[]>();
  const tooManyRedirects = (from: string): boolean => {
    const now = Date.now();
    const times = (recentRedirects.get(from) ?? []).filter((t) => now - t < REDIRECT_WINDOW_MS);
    times.push(now);
    recentRedirects.delete(from);
    recentRedirects.set(from, times);
    if (recentRedirects.size > 500) recentRedirects.delete(recentRedirects.keys().next().value as string);
    return times.length > MAX_REDIRECTS;
  };
  const block = async (
    route: GuardRoute,
    url: string,
    reason: string,
    kind: 'page' | 'resource',
  ): Promise<void> => {
    onBlocked?.(url, reason, kind);
    await route.abort('blockedbyclient');
  };

  return async (route) => {
    const request = route.request();
    const url = request.url();
    if (!isPageLoad(request.resourceType())) {
      const reason = policy.checkRequest(url);
      if (reason) return block(route, url, reason, 'resource');
      return route.continue();
    }

    const reason = await pageLoadBlockReason(policy, url, lookup);
    if (reason) return block(route, url, reason, 'page');
    if (policy.isTrustedTarget(url)) return route.continue();

    // Fetch without following redirects, so the next hop is checked before
    // the browser sees it. The browser follows a fulfilled 3xx itself, and
    // that new request comes back through this guard.
    let response: GuardResponse;
    try {
      response = await route.fetch({ maxRedirects: 0 });
    } catch (err) {
      // Fail closed: a page loaded unchecked would have its redirects
      // followed by Chrome without the guard seeing them.
      const why = String((err as Error)?.message ?? err).split('\n')[0];
      return block(route, url, `it could not be checked before loading (${why})`, 'page');
    }
    const status = response.status();
    const location = response.headers()['location'];
    if (status >= 300 && status < 400 && location) {
      let next: URL | null = null;
      try {
        next = new URL(location, url);
      } catch {
        next = null;
      }
      if (!next || (next.protocol !== 'http:' && next.protocol !== 'https:')) {
        return block(route, url, `redirect to "${location}", which is not a web address`, 'page');
      }
      const hopReason = await pageLoadBlockReason(policy, next.toString(), lookup);
      if (hopReason) return block(route, next.toString(), `redirect to ${hopReason}`, 'page');
      if (tooManyRedirects(url)) return block(route, url, 'too many redirects', 'page');
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: redirectPage(next.toString()) });
    }
    return route.fulfill({ response });
  };
}
