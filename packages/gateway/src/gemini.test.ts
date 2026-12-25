import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GeminiProvider, GEMINI_OPENAI_BASE_URL, geminiChatModels, geminiLabel } from './providers.js';
import { createDefaultRegistry } from './registry.js';

describe('geminiChatModels', () => {
  it('keeps Gemini chat models, bare ids, newest first, no duplicates', () => {
    const ids = [
      'models/gemini-3.8-flash',
      'gemini-4-neon',
      'models/gemini-4-neon',
      'models/gemini-embedding-001',
      'gemini-2.5-flash-image',
      'models/gemini-2.5-flash-preview-tts',
      'models/imagen-4.0-generate',
      'veo-3.1-generate-preview',
      'models/gemma-3-27b-it',
      'models/gemini-live-2.5-flash',
    ];
    expect(geminiChatModels(ids).map((m) => m.id)).toEqual(['gemini-4-neon', 'gemini-3.8-flash']);
    for (const m of geminiChatModels(ids)) expect(m).toMatchObject({ supportsTools: true, supportsFim: false });
  });

  it('labels ids readably', () => {
    expect(geminiLabel('gemini-4-neon')).toBe('Gemini 4 Neon');
    expect(geminiLabel('gemini-3.8-flash-preview')).toBe('Gemini 3.8 Flash Preview');
  });
});

describe('GeminiProvider', () => {
  let saved: string | undefined;
  let savedBase: string | undefined;
  beforeEach(() => {
    saved = process.env.GEMINI_API_KEY;
    savedBase = process.env.GEMINI_BASE_URL;
    delete process.env.GEMINI_BASE_URL;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = saved;
    if (savedBase === undefined) delete process.env.GEMINI_BASE_URL;
    else process.env.GEMINI_BASE_URL = savedBase;
  });

  it('lists nothing and asks nobody without a key', async () => {
    delete process.env.GEMINI_API_KEY;
    let calls = 0;
    const p = new GeminiProvider(async () => {
      calls++;
      return new Response('{}');
    });
    expect(await p.listModels()).toEqual([]);
    expect(calls).toBe(0);
  });

  it('reads the live list from Google with the user\'s key, and caches it', async () => {
    process.env.GEMINI_API_KEY = 'gm-test-key';
    const seen: Array<{ url: string; auth: string | null }> = [];
    const p = new GeminiProvider(async (input, init) => {
      seen.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') });
      return new Response(JSON.stringify({ data: [{ id: 'models/gemini-4-neon' }, { id: 'models/gemini-embedding-001' }] }));
    });
    expect((await p.listModels()).map((m) => m.id)).toEqual(['gemini-4-neon']);
    await p.listModels();
    expect(seen).toEqual([{ url: `${GEMINI_OPENAI_BASE_URL}/models`, auth: 'Bearer gm-test-key' }]);
  });

  it('reads the list again when the key changes', async () => {
    let calls = 0;
    const p = new GeminiProvider(async (_url, init) => {
      calls++;
      const auth = new Headers(init?.headers).get('authorization');
      const id = auth === 'Bearer gm-key-one' ? 'models/gemini-4-neon' : 'models/gemini-helium';
      return new Response(JSON.stringify({ data: [{ id }] }));
    });
    process.env.GEMINI_API_KEY = 'gm-key-one';
    expect((await p.listModels()).map((m) => m.id)).toEqual(['gemini-4-neon']);
    expect((await p.listModels()).map((m) => m.id)).toEqual(['gemini-4-neon']);
    process.env.GEMINI_API_KEY = 'gm-key-two';
    expect((await p.listModels()).map((m) => m.id)).toEqual(['gemini-helium']);
    expect(calls).toBe(2);
  });

  it('lists nothing when Google refuses the key or cannot be reached', async () => {
    process.env.GEMINI_API_KEY = 'gm-bad';
    expect(await new GeminiProvider(async () => new Response('{"error":{}}', { status: 401 })).listModels()).toEqual([]);
    expect(
      await new GeminiProvider(async () => {
        throw new Error('ENOTFOUND');
      }).listModels(),
    ).toEqual([]);
  });

  it('sends chat to Google\'s OpenAI-compatible endpoint with the bare model id', async () => {
    process.env.GEMINI_API_KEY = 'gm-chat';
    const realFetch = globalThis.fetch;
    const seen: Array<{ url: string; model: string; auth: string | null; tools: unknown }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { model: string; tools?: unknown };
      seen.push({ url: String(input), model: body.model, auth: new Headers(init?.headers).get('authorization'), tools: body.tools });
      const sse = 'data: {"choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
      return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
    }) as typeof fetch;
    try {
      const p = new GeminiProvider();
      const chunks = [];
      for await (const c of p.chat({
        model: 'gemini:gemini-4-neon',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
        tools: [{ name: 'read_file', description: 'Read', parameters: { type: 'object', properties: {} } }],
      })) chunks.push(c);
      expect(seen[0]!.url).toBe(`${GEMINI_OPENAI_BASE_URL}/chat/completions`);
      expect(seen[0]!.model).toBe('gemini-4-neon');
      expect(seen[0]!.auth).toBe('Bearer gm-chat');
      expect(Array.isArray(seen[0]!.tools)).toBe(true);
      expect(chunks.some((c) => c.type === 'text-delta')).toBe(true);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('is registered by default and can be left out', () => {
    expect(createDefaultRegistry().ids()).toContain('gemini');
    expect(createDefaultRegistry(['sunday', 'openrouter']).ids()).not.toContain('gemini');
  });
});
