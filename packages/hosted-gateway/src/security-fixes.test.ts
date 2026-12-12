import { describe, expect, it } from 'vitest';
import { allowedGoogleClientIds, SUNDAY_GOOGLE_CLIENT_ID, verifyGoogleToken } from './accounts.js';
import { verifyMicrosoftToken } from './admin-auth.js';
import { isModelAllowed } from './openai-api.js';

// Regression tests for the 2026-12 security audit fixes.

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function googleFetch(tokeninfo: Record<string, unknown>, userinfo: Record<string, unknown>): typeof fetch {
  return (async (url: string | URL) =>
    String(url).includes('tokeninfo') ? json(tokeninfo) : json(userinfo)) as typeof fetch;
}

describe('Google token audience (token substitution)', () => {
  const user = { sub: 'u1', email: 'a@example.com', email_verified: true, name: 'A', picture: '' };

  it('accepts a token issued to Sunday', async () => {
    const info = await verifyGoogleToken(
      't',
      googleFetch({ sub: 'u1', expires_in: '3600', aud: SUNDAY_GOOGLE_CLIENT_ID }, user),
    );
    expect(info?.sub).toBe('u1');
    expect(info?.emailVerified).toBe(true);
  });

  it('rejects a token issued to another website', async () => {
    const info = await verifyGoogleToken(
      't',
      googleFetch({ sub: 'u1', expires_in: '3600', aud: 'evil-site.apps.googleusercontent.com' }, user),
    );
    expect(info).toBeNull();
  });

  it('rejects a token with no audience', async () => {
    expect(await verifyGoogleToken('t', googleFetch({ sub: 'u1', expires_in: '3600' }, user))).toBeNull();
  });

  it('allows extra client ids for rotation', () => {
    expect(allowedGoogleClientIds({ SUNDAY_GOOGLE_CLIENT_IDS: 'a, b' })).toEqual([SUNDAY_GOOGLE_CLIENT_ID, 'a', 'b']);
  });
});

describe('Microsoft admin identity (nOAuth)', () => {
  const graph = (me: Record<string, unknown>) => (async () => json(me)) as unknown as typeof fetch;

  it('ignores the tenant-editable mail attribute', async () => {
    const info = await verifyMicrosoftToken(
      't',
      graph({ id: 'x', mail: 'admin@sunday.dev', userPrincipalName: 'attacker@evil.onmicrosoft.com' }),
    );
    expect(info?.email).toBe('attacker@evil.onmicrosoft.com');
  });

  it('refuses guest accounts', async () => {
    const info = await verifyMicrosoftToken(
      't',
      graph({ id: 'x', mail: 'admin@sunday.dev', userPrincipalName: 'admin_sunday.dev#EXT#@evil.onmicrosoft.com' }),
    );
    expect(info).toBeNull();
  });
});

describe('model allowlist fails closed on cost', () => {
  it('serves only free models when no allowlist is configured', () => {
    expect(isModelAllowed('openrouter:nvidia/nemotron-3-ultra-550b-a55b:free', [], false)).toBe(true);
    expect(isModelAllowed('openrouter/free', [], false)).toBe(true);
    expect(isModelAllowed('openrouter:openai/gpt-6.3-astra', [], false)).toBe(false);
    expect(isModelAllowed('anthropic/claude-x', [], false)).toBe(false);
  });

  it('honours an explicit allowlist and the opt-out', () => {
    expect(isModelAllowed('openrouter:x/paid', ['openrouter:x/paid'], false)).toBe(true);
    expect(isModelAllowed('openrouter:x/other:free', ['openrouter:x/paid'], false)).toBe(false);
    expect(isModelAllowed('openrouter:x/paid', [], true)).toBe(true);
  });
});
