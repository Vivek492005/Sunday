import { describe, expect, it } from 'vitest';
import { GEMINI_UNREACHABLE, checkGeminiKey, geminiBaseUrl, geminiCheckError } from './geminiKeyCheck.js';

const KEY = 'gm-unit-test-key-0123456789abcdef';

/** A fetch stand-in that records what was asked and answers with a status and body. */
function fakeFetch(status: number, body: unknown, seen: Array<{ url: string; init?: RequestInit }> = []) {
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return impl;
}

const LIST = { object: 'list', data: [{ id: 'models/gemini-4-neon' }, { id: 'models/gemini-helium' }, { id: 'models/gemini-embedding-001' }] };

describe('Connect Gemini key check', () => {
  it('counts the chat models Google lists for the key, and sends the key only in the Authorization header', async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const r = await checkGeminiKey(`  ${KEY}  `, { baseUrl: 'http://127.0.0.1:9/gemini', fetchImpl: fakeFetch(200, LIST, seen) });
    expect(r).toEqual({ ok: true, models: 2 });
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe('http://127.0.0.1:9/gemini/models');
    expect(seen[0].url).not.toContain(KEY);
    expect((seen[0].init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
  });

  it('refuses a key Google rejects, with a plain reason and nothing from the reply', async () => {
    const reply = { error: { message: `API key not valid: ${KEY}`, status: 'INVALID_ARGUMENT' } };
    for (const status of [400, 401]) {
      const r = await checkGeminiKey(KEY, { baseUrl: 'http://x', fetchImpl: fakeFetch(status, reply) });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.error).toContain('not valid');
        expect(r.error).not.toContain(KEY);
      }
    }
  });

  it('names a turned-off API, a rate limit and a server problem differently', () => {
    expect(geminiCheckError(403)).toContain('Gemini API turned off');
    expect(geminiCheckError(429)).toContain('Try again in a minute');
    expect(geminiCheckError(503)).toBe('Google\u2019s service had a problem (HTTP 503). Try again in a minute.');
    expect(geminiCheckError(418)).toBe('Google did not accept the key (HTTP 418).');
  });

  it('says Google could not be reached when the request fails or times out', async () => {
    const failing = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    expect(await checkGeminiKey(KEY, { baseUrl: 'http://x', fetchImpl: failing })).toEqual({ ok: false, error: GEMINI_UNREACHABLE });
    const hanging = ((_u: unknown, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))))) as typeof fetch;
    expect(await checkGeminiKey(KEY, { baseUrl: 'http://x', fetchImpl: hanging, timeoutMs: 20 })).toEqual({ ok: false, error: GEMINI_UNREACHABLE });
  });

  it('does not accept a key whose list has no chat models, or a reply it cannot read', async () => {
    const onlyEmbeddings = await checkGeminiKey(KEY, { baseUrl: 'http://x', fetchImpl: fakeFetch(200, { data: [{ id: 'models/gemini-embedding-001' }] }) });
    expect(onlyEmbeddings.ok).toBe(false);
    if (!onlyEmbeddings.ok) expect(onlyEmbeddings.error).toContain('no Gemini chat models');
    const garbled = await checkGeminiKey(KEY, { baseUrl: 'http://x', fetchImpl: fakeFetch(200, '<html>') });
    expect(garbled.ok).toBe(false);
    if (!garbled.ok) expect(garbled.error).toContain('could not read');
  });

  it('uses the same address as the chat: GEMINI_BASE_URL when set, else Google', () => {
    expect(geminiBaseUrl({ GEMINI_BASE_URL: 'http://127.0.0.1:5/gemini/' })).toBe('http://127.0.0.1:5/gemini');
    expect(geminiBaseUrl({})).toBe('https://generativelanguage.googleapis.com/v1beta/openai');
  });
});
