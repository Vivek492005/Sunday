// Downloads for the build-time fetch scripts (js-debug, Ruff, the models, the
// file icons). A busy CDN or GitHub sometimes answers 5xx or drops the
// connection for a moment, which used to fail the whole build. This retries
// those, with a growing wait, and fails at once on answers that will not
// change (404 means a wrong pin, 403 a refused request). What was downloaded
// is still checked against its pinned SHA-256 by the caller.

/** HTTP statuses worth trying again: rate limits and server-side errors. */
export function isRetryableStatus(status) {
  return status === 408 || status === 429 || status >= 500;
}

class HttpError extends Error {
  constructor(status, url) {
    super(`HTTP ${status} from ${url}`);
    this.status = status;
  }
}

/**
 * Fetch `url` and return its body as a Buffer. Network errors and retryable
 * statuses are tried again, up to `attempts` times in all, waiting
 * `delayMs * attempt` between tries. `fetchImpl` and `sleep` are injectable
 * for tests.
 */
export async function download(url, {
  attempts = 4,
  delayMs = 2000,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  let last;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetchImpl(url, { redirect: 'follow' });
      if (!res.ok) throw new HttpError(res.status, url);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      last = err;
      if (err instanceof HttpError && !isRetryableStatus(err.status)) break;
      if (i < attempts) await sleep(delayMs * i);
    }
  }
  throw new Error(`could not download ${url}: ${last?.message ?? last}`);
}
