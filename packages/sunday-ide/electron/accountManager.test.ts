/**
 * Sunday IDE — accountManager tests (SIGN-IN / ACCOUNT feature).
 *
 * Vitest with stubbed fetch (session.ts HttpFetch shape) and a temp HOME
 * via the manager's homeDir override. No network, no daemon, no Electron.
 * Assertions cover REAL manager behavior: persistence (0600, atomic),
 * JWT-freshness short-circuit, refresh rotation, 401 clearing, offline
 * staleness, quota mapping, and machineId stability.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  configureDaemonWithSession,
  getAccountStatus,
  googleClientSecret,
  signIn,
  SIGN_IN_UNAVAILABLE,
  getQuota,
  gatewayCall,
  signOut,
  machineId,
  sessionFilePath,
  saveStoredSession,
  type StoredSession,
} from './accountManager.js';
import type {
  HttpFetch,
  HttpResponse,
} from './gatewaySession.js';

// -- helpers -----------------------------------------------------------------

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** Craft an unsigned JWT with the given exp (seconds since epoch). */
function makeJwt(expSeconds: number): string {
  return `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ sub: 'u_1', exp: expSeconds })}.sig`;
}

const futureExp = () => Math.floor(Date.now() / 1000) + 3600;
const pastExp = () => Math.floor(Date.now() / 1000) - 3600;

function jsonResponse(status: number, body: unknown): HttpResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

interface RecordedCall {
  url: string;
  method: string;
  body: unknown;
}

function makeFetch(
  handler: (url: string, body: unknown) => HttpResponse | Promise<HttpResponse>,
): HttpFetch & { calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fn: HttpFetch = async (url, init) => {
    let body: unknown;
    if (init.body) {
      try {
        body = JSON.parse(init.body) as unknown;
      } catch {
        body = init.body;
      }
    }
    calls.push({ url, method: init.method, body });
    return handler(url, body);
  };
  return Object.assign(fn, { calls });
}

const failingFetch: HttpFetch & { calls: RecordedCall[] } = Object.assign(
  async (): Promise<HttpResponse> => {
    throw new Error('fetch failed (offline)');
  },
  { calls: [] as RecordedCall[] },
);

function storedSession(overrides: Partial<StoredSession> = {}): StoredSession {
  return {
    session_token: makeJwt(futureExp()),
    refresh_token: 'refresh-1',
    user: {
      id: 'u_1',
      email: 'vivek@example.com',
      display_name: 'Vivek',
      avatar_url: 'https://example.com/a.png',
    },
    plan: 'basic',
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

let homeDir: string;

beforeEach(() => {
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunday-account-test-'));
});

afterEach(() => {
  fs.rmSync(homeDir, { recursive: true, force: true });
});

// -- getAccountStatus ----------------------------------------------------------

describe('getAccountStatus', () => {
  it('returns signed out when there is no session file (and never throws)', async () => {
    const status = await getAccountStatus({ homeDir, fetchImpl: failingFetch });
    expect(status).toEqual({ signedIn: false });
  });

  it('returns signed out for a corrupt session file (loader never throws)', async () => {
    fs.mkdirSync(path.join(homeDir, '.sunday-ide'), { recursive: true });
    fs.writeFileSync(sessionFilePath(homeDir), '{not json', 'utf-8');
    const status = await getAccountStatus({ homeDir, fetchImpl: failingFetch });
    expect(status.signedIn).toBe(false);
  });

  it('fresh JWT → signed in WITHOUT any network call', async () => {
    saveStoredSession(storedSession(), homeDir);
    let calls = 0;
    const fetchImpl: HttpFetch = async () => {
      calls++;
      return jsonResponse(200, {});
    };
    const status = await getAccountStatus({ homeDir, fetchImpl });
    expect(calls).toBe(0);
    expect(status.signedIn).toBe(true);
    expect(status.stale).toBeUndefined();
    expect(status.plan).toBe('basic');
    expect(status.user).toEqual({
      id: 'u_1',
      email: 'vivek@example.com',
      displayName: 'Vivek',
      avatarUrl: 'https://example.com/a.png',
    });
  });

  it('expired JWT + refresh success → rotated pair saved, file mode is 0600', async () => {
    saveStoredSession(
      storedSession({ session_token: makeJwt(pastExp()), refresh_token: 'refresh-old' }),
      homeDir,
    );
    const newJwt = makeJwt(futureExp());
    const fetchImpl = makeFetch((url, body) => {
      expect(url).toContain('/auth/refresh');
      expect(body).toEqual({ refresh_token: 'refresh-old' });
      return jsonResponse(200, { session_token: newJwt, refresh_token: 'refresh-new' });
    });
    const status = await getAccountStatus({ homeDir, fetchImpl });
    expect(status.signedIn).toBe(true);
    expect(status.user?.id).toBe('u_1');

    const raw = JSON.parse(fs.readFileSync(sessionFilePath(homeDir), 'utf-8')) as StoredSession;
    expect(raw.session_token).toBe(newJwt);
    expect(raw.refresh_token).toBe('refresh-new');
    if (process.platform !== 'win32') {
      expect(fs.statSync(sessionFilePath(homeDir)).mode & 0o777).toBe(0o600);
    }
  });

  it('refresh 401 → session file deleted, signed out', async () => {
    saveStoredSession(
      storedSession({ session_token: makeJwt(pastExp()), refresh_token: 'replayed' }),
      homeDir,
    );
    const fetchImpl = makeFetch(() =>
      jsonResponse(401, { error: { code: 'invalid_refresh_token' } }),
    );
    const status = await getAccountStatus({ homeDir, fetchImpl });
    expect(status).toEqual({ signedIn: false });
    expect(fs.existsSync(sessionFilePath(homeDir))).toBe(false);
  });

  it('refresh network failure → signed in with stale=true, tokens kept on disk', async () => {
    saveStoredSession(storedSession({ session_token: makeJwt(pastExp()) }), homeDir);
    const status = await getAccountStatus({ homeDir, fetchImpl: failingFetch });
    expect(status.signedIn).toBe(true);
    expect(status.stale).toBe(true);
    expect(status.user?.email).toBe('vivek@example.com');
    expect(fs.existsSync(sessionFilePath(homeDir))).toBe(true);
  });
});

// -- getQuota ------------------------------------------------------------------

describe('getQuota', () => {
  it('maps /me/usage/today fields to QuotaOut and sends the Bearer header', async () => {
    saveStoredSession(storedSession(), homeDir);
    let authHeader: string | undefined;
    const fetchImpl: HttpFetch & { calls: RecordedCall[] } = Object.assign(
      async (url: string, init: { headers: Record<string, string> }) => {
        expect(url).toContain('/me/usage/today?streak_days=0');
        authHeader = init.headers.Authorization;
        return jsonResponse(200, {
          requests: 12,
          tokens_in: 1000,
          tokens_out: 500,
          base_requests: 10,
          bonus_requests: 2,
          streak_days: 0,
          streak_bonus: 50,
          base_quota: 200,
          total_quota: 250,
          quota_remaining: 238,
          quota_reset_after_ms: 12345,
        });
      },
      { calls: [] as RecordedCall[] },
    );
    const quota = await getQuota({ homeDir, fetchImpl });
    expect(quota).toEqual({
      requestsUsed: 12,
      tokensIn: 1000,
      tokensOut: 500,
      baseQuota: 200,
      totalQuota: 250,
      quotaRemaining: 238,
    });
    expect(authHeader).toMatch(/^Bearer .+\..+\..+$/);
  });

  it('sends the real local streak length so the gateway can apply the bonus', async () => {
    saveStoredSession(storedSession(), homeDir);
    const urls: string[] = [];
    const fetchImpl = makeFetch((url: string) => {
      urls.push(url);
      return jsonResponse(200, { requests: 0, base_quota: 200, total_quota: 300, quota_remaining: 300 });
    });
    await getQuota({ homeDir, fetchImpl, streakDays: () => 14 });
    expect(urls[0]).toContain('/me/usage/today?streak_days=14');
    // Garbage from the streak source never reaches the URL.
    await getQuota({ homeDir, fetchImpl, streakDays: () => Number.NaN });
    expect(urls[1]).toContain('streak_days=0');
    await getQuota({ homeDir, fetchImpl, streakDays: () => -3.7 });
    expect(urls[2]).toContain('streak_days=0');
  });

  it('returns not-signed-in error when there is no session', async () => {
    const quota = await getQuota({ homeDir, fetchImpl: failingFetch });
    expect(quota).toEqual({ error: 'not signed in' });
  });

  it('401 from quota endpoint → session cleared + session expired error', async () => {
    saveStoredSession(storedSession(), homeDir);
    const fetchImpl = makeFetch(() => jsonResponse(401, { error: 'unauthorized' }));
    const quota = await getQuota({ homeDir, fetchImpl });
    expect(quota).toEqual({ error: 'session expired' });
    expect(fs.existsSync(sessionFilePath(homeDir))).toBe(false);
  });
});

// -- signOut -------------------------------------------------------------------

describe('signOut', () => {
  it('logs out at the gateway, revokes Google tokens, and deletes the file', async () => {
    saveStoredSession(
      storedSession({ google_access_token: 'g-access', google_refresh_token: 'g-refresh' }),
      homeDir,
    );
    const fetchImpl = makeFetch((url) => {
      if (url.includes('/auth/logout')) return jsonResponse(200, { ok: true });
      if (url.includes('oauth2.googleapis.com/revoke')) return jsonResponse(200, {});
      return jsonResponse(200, {});
    });
    await signOut({ homeDir, fetchImpl });
    expect(fs.existsSync(sessionFilePath(homeDir))).toBe(false);
    const urls = fetchImpl.calls.map((c) => c.url);
    expect(urls.some((u) => u.includes('/auth/logout'))).toBe(true);
    // Both Google tokens revoked (access-only revoke would leave refresh live).
    expect(urls.filter((u) => u.includes('/revoke')).length).toBe(2);
    const logout = fetchImpl.calls.find((c) => c.url.includes('/auth/logout'));
    expect(logout?.body).toEqual({ refresh_token: 'refresh-1' });
  });

  it('never throws when the gateway is unreachable', async () => {
    saveStoredSession(storedSession(), homeDir);
    await expect(signOut({ homeDir, fetchImpl: failingFetch })).resolves.toBeUndefined();
    expect(fs.existsSync(sessionFilePath(homeDir))).toBe(false);
  });
});

// -- machineId -----------------------------------------------------------------

// Wiring gap i: sign-out sent no token field, so a running daemon kept the
// old token. It now sends null, which the daemon treats as "remove".
describe('configureDaemonWithSession', () => {
  it('sends the token on sign-in and null on sign-out', async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const rpc = async (method: string, params: Record<string, unknown>) => {
      calls.push([method, params]);
      return { ok: true };
    };
    await configureDaemonWithSession('/ws', 'tok-1', rpc);
    await configureDaemonWithSession('/ws', '', rpc);
    expect(calls).toEqual([
      ['daemon/configure', { workspaceRoot: '/ws', sundayApiToken: 'tok-1' }],
      ['daemon/configure', { workspaceRoot: '/ws', sundayApiToken: null }],
    ]);
  });
});

describe('machineId', () => {
  it('is stable across calls and is a sha256 hex string', () => {
    const a = machineId(homeDir);
    const b = machineId(homeDir);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    // Different home → different id (homedir is part of the hash input).
    expect(machineId(path.join(homeDir, 'other'))).not.toBe(a);
  });
});

// -- signIn --------------------------------------------------------------------

describe('signIn', () => {
  /** Plays the browser: follows Google's redirect back to the loopback callback. */
  const browser = (code = 'auth-code-1') =>
    async (authUrl: string): Promise<void> => {
      const u = new URL(authUrl);
      const back = new URL(u.searchParams.get('redirect_uri')!);
      back.searchParams.set('code', code);
      back.searchParams.set('state', u.searchParams.get('state')!);
      setTimeout(() => void fetch(back).catch(() => undefined), 10);
    };

  function google(tokenStatus = 200, tokenBody: unknown = { access_token: 'g-access', expires_in: 3600 }) {
    return makeFetch((url) => {
      if (url === 'https://oauth2.googleapis.com/token') return jsonResponse(tokenStatus, tokenBody);
      if (url === 'https://www.googleapis.com/oauth2/v3/userinfo') return jsonResponse(200, { sub: 'g-sub', email: 'a@example.com' });
      if (url.endsWith('/auth/session')) {
        return jsonResponse(200, { session_token: makeJwt(futureExp()), refresh_token: 'r-1', user: { id: 'u_1', email: 'a@example.com' } });
      }
      return jsonResponse(200, { plan: 'basic' });
    });
  }

  it('sends the client secret with the code and PKCE verifier, then signs in', async () => {
    const fetchImpl = google();
    const status = await signIn({ homeDir, fetchImpl, gatewayUrl: 'https://gw.test', googleClientSecret: 'test-secret', openUrl: browser() });
    expect(status.signedIn).toBe(true);
    const token = fetchImpl.calls.find((c) => c.url === 'https://oauth2.googleapis.com/token')!;
    const form = new URLSearchParams(String(token.body));
    expect(form.get('client_secret')).toBe('test-secret');
    expect(form.get('code')).toBe('auth-code-1');
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(form.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(fs.existsSync(sessionFilePath(homeDir))).toBe(true);
  });

  it('without a client secret it says so and never opens the browser', async () => {
    let opened = false;
    const status = await signIn({
      homeDir,
      fetchImpl: google(),
      googleClientSecret: '',
      openUrl: async () => {
        opened = true;
      },
    });
    expect(status).toEqual({ signedIn: false, error: SIGN_IN_UNAVAILABLE });
    expect(opened).toBe(false);
  });

  it("shows Google's reason when the token exchange is refused", async () => {
    const status = await signIn({
      homeDir,
      fetchImpl: google(400, { error: 'invalid_request', error_description: 'client_secret is missing.' }),
      googleClientSecret: 'test-secret',
      openUrl: browser(),
    });
    expect(status.signedIn).toBe(false);
    expect(status.error).toBe(
      'Sign-in failed: Google token exchange request failed (HTTP 400, invalid_request: client_secret is missing.)',
    );
  });
});

describe('googleClientSecret', () => {
  it('reads SUNDAY_GOOGLE_CLIENT_SECRET, trimmed; blank or unset is none (no secret is built in under tests)', () => {
    expect(googleClientSecret({ SUNDAY_GOOGLE_CLIENT_SECRET: '  s3cret  ' })).toBe('s3cret');
    expect(googleClientSecret({ SUNDAY_GOOGLE_CLIENT_SECRET: '   ' })).toBeUndefined();
    expect(googleClientSecret({})).toBeUndefined();
  });
});

// -- gatewayCall -----------------------------------------------------------------

describe('gatewayCall', () => {
  const gatewayUrl = 'https://gw.test';

  it('POSTs JSON with the Bearer header and returns the body', async () => {
    saveStoredSession(storedSession(), homeDir);
    let headers: Record<string, string> = {};
    const fetchImpl: HttpFetch & { calls: RecordedCall[] } = makeFetch(() => jsonResponse(200, { joined: true, name: 'Vivek' }));
    const wrapped: HttpFetch = async (url, init) => {
      headers = init.headers;
      return fetchImpl(url, init);
    };
    const r = await gatewayCall('POST', '/leagues/join', { name: 'Vivek' }, { homeDir, gatewayUrl, fetchImpl: wrapped });
    expect(r).toEqual({ ok: true, body: { joined: true, name: 'Vivek' } });
    expect(fetchImpl.calls).toEqual([{ url: 'https://gw.test/leagues/join', method: 'POST', body: { name: 'Vivek' } }]);
    expect(headers.Authorization).toMatch(/^Bearer .+\..+\..+$/);
    expect(headers['Content-Type']).toBe('application/json');
  });

  it('GETs without a body', async () => {
    saveStoredSession(storedSession(), homeDir);
    const fetchImpl = makeFetch(() => jsonResponse(200, { joined: false }));
    const r = await gatewayCall('GET', '/leagues/me', undefined, { homeDir, gatewayUrl, fetchImpl });
    expect(r).toEqual({ ok: true, body: { joined: false } });
    expect(fetchImpl.calls).toEqual([{ url: 'https://gw.test/leagues/me', method: 'GET', body: undefined }]);
  });

  it('makes no request when signed out', async () => {
    const fetchImpl = makeFetch(() => jsonResponse(200, {}));
    const r = await gatewayCall('GET', '/leagues/me', undefined, { homeDir, gatewayUrl, fetchImpl });
    expect(r).toEqual({ ok: false, error: 'not signed in', signedOut: true });
    expect(fetchImpl.calls).toHaveLength(0);
  });

  it('refuses a route that is not a plain path, without a request', async () => {
    saveStoredSession(storedSession(), homeDir);
    const fetchImpl = makeFetch(() => jsonResponse(200, {}));
    for (const route of ['/leagues/../admin', 'https://evil.test/x', '/leagues/me?x=1', 'leagues/me', '/Leagues/me']) {
      const r = await gatewayCall('GET', route, undefined, { homeDir, gatewayUrl, fetchImpl });
      expect(r).toEqual({ ok: false, error: 'bad route', signedOut: false });
    }
    expect(fetchImpl.calls).toHaveLength(0);
  });

  it('a 401 deletes the local session', async () => {
    saveStoredSession(storedSession(), homeDir);
    const fetchImpl = makeFetch(() => jsonResponse(401, { error: { message: 'no', code: 'unauthorized' } }));
    const r = await gatewayCall('GET', '/leagues/me', undefined, { homeDir, gatewayUrl, fetchImpl });
    expect(r).toEqual({ ok: false, error: 'session expired', signedOut: true });
    expect(fs.existsSync(sessionFilePath(homeDir))).toBe(false);
  });

  it("passes the gateway's error message and code through, and keeps the session", async () => {
    saveStoredSession(storedSession(), homeDir);
    const fetchImpl = makeFetch(() => jsonResponse(404, { error: { message: 'no squad with that code', code: 'squad_not_found' } }));
    const r = await gatewayCall('POST', '/squads/join', { code: 'ZZZZ' }, { homeDir, gatewayUrl, fetchImpl });
    expect(r).toEqual({ ok: false, error: 'no squad with that code', signedOut: false, code: 'squad_not_found' });
    expect(fs.existsSync(sessionFilePath(homeDir))).toBe(true);
    // A non-JSON error body still gives a plain message.
    const bare: HttpFetch = async () => ({ ok: false, status: 502, json: async () => { throw new Error('not json'); } });
    const r2 = await gatewayCall('GET', '/leagues/me', undefined, { homeDir, gatewayUrl, fetchImpl: bare });
    expect(r2).toEqual({ ok: false, error: 'request failed (HTTP 502)', signedOut: false });
  });

  it('reports a network failure without throwing', async () => {
    saveStoredSession(storedSession(), homeDir);
    const r = await gatewayCall('GET', '/leagues/me', undefined, { homeDir, gatewayUrl, fetchImpl: failingFetch });
    expect(r).toEqual({ ok: false, error: 'could not reach Sunday (network error)', signedOut: false });
  });
});
