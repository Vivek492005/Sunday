/**
 * REST Client: sends one request written in a .http file, from the main
 * process (no browser CORS rules, as with any HTTP client), and reads at most
 * MAX_BODY_BYTES of the answer. Only http and https; nothing is sent until
 * the person presses Send Request. Headers Node's fetch sets itself (Host,
 * Content-Length, Connection, Transfer-Encoding…) are left out and named in
 * the result, so a request never silently differs from what it shows.
 */

export interface HttpSendRequest {
  method: string;
  url: string;
  headers: [string, string][];
  body?: string;
}

export type HttpSendResult =
  | {
      ok: true;
      status: number;
      statusText: string;
      headers: [string, string][];
      /** UTF-8 text of the body ('' for a binary body). */
      body: string;
      bodyBytes: number;
      truncated: boolean;
      binary: boolean;
      timeMs: number;
      url: string;
      /** Headers the request had that were not sent. */
      notSent: string[];
    }
  | { ok: false; error: string; timeMs: number };

export const MAX_BODY_BYTES = 5 * 1024 * 1024;
export const TIMEOUT_MS = 60_000;
const METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS', 'TRACE']);
const SET_BY_FETCH = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'upgrade']);
const HEADER_NAME = /^[!#$%&'*+.^`|~\w-]+$/;

/** Text types shown as text; anything else with bytes that are not UTF-8 is binary. */
export function looksTextual(contentType: string | null, bytes: Uint8Array): boolean {
  const ct = (contentType ?? '').toLowerCase();
  if (/^text\/|json|xml|javascript|ecmascript|x-www-form-urlencoded|yaml|toml|csv|graphql|html/.test(ct)) return true;
  if (/^(image|audio|video|font)\/|octet-stream|zip|pdf|protobuf/.test(ct)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, 4096));
    return true;
  } catch {
    return false;
  }
}

export async function sendHttpRequest(
  req: HttpSendRequest,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal; timeoutMs?: number; maxBytes?: number; now?: () => number } = {},
): Promise<HttpSendResult> {
  const now = opts.now ?? (() => performance.now());
  const start = now();
  const failed = (error: string): HttpSendResult => ({ ok: false, error, timeMs: Math.round(now() - start) });
  const method = String(req.method).toUpperCase();
  if (!METHODS.has(method)) return failed(`${req.method} requests cannot be sent`);
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    return failed(`${req.url} is not a URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return failed(`${url.protocol} URLs cannot be sent; use http or https`);
  if ((method === 'GET' || method === 'HEAD') && req.body) return failed(`A ${method} request cannot have a body here; use POST, or remove the body`);
  const headers = new Headers();
  const notSent: string[] = [];
  for (const [k, v] of req.headers) {
    if (!HEADER_NAME.test(k)) return failed(`"${k}" is not a header name`);
    if (SET_BY_FETCH.has(k.toLowerCase())) {
      notSent.push(k);
      continue;
    }
    try {
      headers.append(k, v);
    } catch {
      return failed(`The value of ${k} cannot be sent in a header`);
    }
  }
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(url, { method, headers, body: req.body, redirect: 'follow', signal });
  } catch (e) {
    if (opts.signal?.aborted) return failed('Cancelled');
    if (timeout.aborted) {
      const t = opts.timeoutMs ?? TIMEOUT_MS;
      return failed(`No answer within ${t >= 1000 ? `${Math.round(t / 1000)} s` : `${t} ms`}`);
    }
    const err = e as Error & { cause?: { code?: string; message?: string } };
    return failed(err.cause?.code ? `${err.cause.code}: ${err.cause.message ?? err.message}` : err.message);
  }
  const max = opts.maxBytes ?? MAX_BODY_BYTES;
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  let truncated = false;
  try {
    const reader = res.body?.getReader();
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      if (bytes + value.byteLength > max) {
        chunks.push(value.subarray(0, max - bytes));
        bytes = max;
        truncated = true;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      bytes += value.byteLength;
    }
  } catch (e) {
    if (opts.signal?.aborted) return failed('Cancelled');
    return failed(`The answer stopped part way: ${(e as Error).message}`);
  }
  const all = new Uint8Array(bytes);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  const binary = !looksTextual(res.headers.get('content-type'), all);
  return {
    ok: true,
    status: res.status,
    statusText: res.statusText,
    headers: [...res.headers.entries()],
    body: binary ? '' : new TextDecoder('utf-8').decode(all),
    bodyBytes: bytes,
    truncated,
    binary,
    timeMs: Math.round(now() - start),
    url: res.url || url.toString(),
    notSent,
  };
}
