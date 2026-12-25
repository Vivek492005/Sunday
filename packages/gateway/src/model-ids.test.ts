import { afterEach, describe, expect, it } from 'vitest';
import { OpenRouterProvider, SundayHostedProvider } from './providers.js';
import { ProviderRegistry } from './registry.js';
import { Router } from './router.js';

/**
 * Model ids reach the upstream API unchanged. OpenRouter's free models end
 * in ':free', and the hosted ref nests the OpenRouter id ('openrouter:x:free'),
 * so only the provider's own prefix may be removed.
 */
const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

async function sentModel(provider: OpenRouterProvider | SundayHostedProvider, model: string): Promise<string> {
  const realFetch = globalThis.fetch;
  let sent = '';
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    sent = (JSON.parse(String(init?.body)) as { model: string }).model;
    const sse = 'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
    return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  try {
    const stream = provider.chat({ model, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] });
    for await (const chunk of stream) void chunk;
  } finally {
    globalThis.fetch = realFetch;
  }
  return sent;
}

describe('model ids sent upstream', () => {
  it('keeps the ":free" part of an OpenRouter model id', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-test';
    const p = new OpenRouterProvider(null);
    expect(await sentModel(p, 'z-ai/glm-5.3:free')).toBe('z-ai/glm-5.3:free');
    expect(await sentModel(p, 'openrouter:z-ai/glm-5.3:free')).toBe('z-ai/glm-5.3:free');
    expect(await sentModel(p, 'openrouter/free')).toBe('openrouter/free');
  });

  it('sends Sunday\'s hosted service the full OpenRouter ref it understands', async () => {
    process.env.SUNDAY_API_TOKEN = 'sunday-test-token';
    process.env.SUNDAY_API_URL = 'http://127.0.0.1:9';
    const p = new SundayHostedProvider();
    expect(await sentModel(p, 'openrouter:z-ai/glm-5.3:free')).toBe('openrouter:z-ai/glm-5.3:free');
    expect(await sentModel(p, 'sunday:openrouter/free')).toBe('openrouter/free');
  });

  it('routes a full "sunday:openrouter:x:free" ref to the hosted service intact', async () => {
    process.env.SUNDAY_API_TOKEN = 'sunday-test-token';
    process.env.SUNDAY_API_URL = 'http://127.0.0.1:9';
    const registry = new ProviderRegistry();
    const p = new SundayHostedProvider();
    registry.register(p);
    const realFetch = globalThis.fetch;
    let sent = '';
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent = (JSON.parse(String(init?.body)) as { model: string }).model;
      return new Response('data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as typeof fetch;
    try {
      const router = new Router(registry);
      const routed = await router.chat({ model: 'sunday:openrouter:z-ai/glm-5.3:free', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] });
      expect(routed.provider.id).toBe('sunday');
      for await (const chunk of routed.stream) void chunk;
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(sent).toBe('openrouter:z-ai/glm-5.3:free');
  });
});

describe('OpenRouter base URL', () => {
  it('defaults to openrouter.ai and follows OPENROUTER_BASE_URL', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-test';
    const realFetch = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    }) as typeof fetch;
    try {
      const p = new OpenRouterProvider(null);
      const run = async () => {
        for await (const chunk of p.chat({ model: 'openrouter/free', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) void chunk;
      };
      delete process.env.OPENROUTER_BASE_URL;
      await run();
      process.env.OPENROUTER_BASE_URL = 'http://127.0.0.1:4567/v1/';
      await run();
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(urls).toEqual(['https://openrouter.ai/api/v1/chat/completions', 'http://127.0.0.1:4567/v1/chat/completions']);
  });
});
