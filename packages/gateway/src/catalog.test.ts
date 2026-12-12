import { describe, expect, it } from 'vitest';
import { AUTO_MODEL_REF, parseModelStrategy, planAutoRoute } from './auto-route.js';
import {
  bestValuePaidModel,
  catalogLabel,
  OpenRouterCatalog,
  parseOpenRouterCatalog,
  rankFreeModels,
  type CatalogSnapshot,
} from './catalog.js';
import { ProviderHttpError } from './openai-compatible.js';
import { OpenRouterProvider } from './providers.js';
import { ProviderRegistry } from './registry.js';
import { Router } from './router.js';
import type { ChatChunk, ChatProvider, ChatRequest, ModelEntry } from './types.js';

// Shaped like https://openrouter.ai/api/v1/models (trimmed). Prices are USD
// per token as strings, exactly as the API returns them.
const entry = (
  id: string,
  ctx: number,
  prompt: string,
  completion: string,
  extra: Record<string, unknown> = {},
) => ({
  id,
  name: id,
  context_length: ctx,
  pricing: { prompt, completion },
  architecture: { output_modalities: ['text'] },
  supported_parameters: ['tools', 'temperature'],
  ...extra,
});
const aa = (i: number) => ({ benchmarks: { artificial_analysis: { intelligence_index: i, coding_index: null } } });

const PAYLOAD = {
  data: [
    entry('nvidia/ultra:free', 1_000_000, '0', '0', aa(12)),
    entry('nvidia/super:free', 1_000_000, '0', '0', aa(14)),
    entry('google/gemma:free', 262_144, '0', '0', aa(4)),
    entry('tiny/small-ctx:free', 32_000, '0', '0', aa(30)), // context too small for auto
    entry('notools/x:free', 500_000, '0', '0', { ...aa(40), supported_parameters: ['temperature'] }),
    entry('openrouter/free', 200_000, '0', '0'),
    entry('deepseek/flash', 1_048_576, '0.00000015', '0.0000006', aa(32)),
    entry('frontier/big', 1_050_000, '0.000008', '0.00004', aa(64)), // too expensive
    entry('music/lyria:free', 1_048_576, '0', '0', { architecture: { output_modalities: ['audio'] } }),
    entry('~alias/latest:free', 262_144, '0', '0'),
    entry('deepseek/flash:batch', 1_048_576, '0.00000001', '0.00000002', aa(32)),
    entry('old/retired:free', 128_000, '0', '0', { expiration_date: '2020-01-01' }),
    { id: 'broken' },
  ],
};

describe('parseOpenRouterCatalog', () => {
  const models = parseOpenRouterCatalog(PAYLOAD);
  it('keeps text models, drops aliases, expired, non-text and malformed entries', () => {
    const ids = models.map((m) => m.id);
    expect(ids).toContain('nvidia/ultra:free');
    expect(ids).not.toContain('music/lyria:free');
    expect(ids).not.toContain('~alias/latest:free');
    expect(ids).not.toContain('deepseek/flash:batch');
    expect(ids).not.toContain('old/retired:free');
    expect(ids).not.toContain('broken');
  });
  it('reads price, tool support and published benchmarks', () => {
    const ds = models.find((m) => m.id === 'deepseek/flash')!;
    expect(ds.free).toBe(false);
    expect(ds.promptPricePerM).toBeCloseTo(0.15);
    expect(ds.benchmarks.intelligenceIndex).toBe(32);
    expect(ds.benchmarks.codingIndex).toBeUndefined(); // null in payload → absent, never invented
    expect(models.find((m) => m.id === 'notools/x:free')!.supportsTools).toBe(false);
  });
  it('returns [] for garbage', () => {
    expect(parseOpenRouterCatalog(null)).toEqual([]);
    expect(parseOpenRouterCatalog({ data: 'x' })).toEqual([]);
  });
});

describe('ranking', () => {
  const models = parseOpenRouterCatalog(PAYLOAD);
  it('ranks free tool-capable long-context models by benchmark', () => {
    expect(rankFreeModels(models).map((m) => m.id)).toEqual([
      'nvidia/super:free',
      'nvidia/ultra:free',
      'google/gemma:free',
    ]);
  });
  it('picks the best value paid model under the price cap', () => {
    expect(bestValuePaidModel(models)?.id).toBe('deepseek/flash');
    expect(bestValuePaidModel(models, { maxPricePerM: 0.1 })).toBeUndefined();
  });
  it('labels show price, context and benchmark', () => {
    const label = catalogLabel(models.find((m) => m.id === 'nvidia/ultra:free')!);
    expect(label).toContain('free');
    expect(label).toContain('1M ctx');
    expect(label).toContain('AA 12');
  });
});

describe('planAutoRoute', () => {
  const models = parseOpenRouterCatalog(PAYLOAD);
  const chain = (p: ReturnType<typeof planAutoRoute>) => [p!.policy.primary, ...p!.policy.fallbacks];

  it('free-first never includes a paid model without consent', () => {
    const p = planAutoRoute(models, { strategy: 'free-first' });
    expect(chain(p)).toEqual([
      'openrouter:nvidia/super:free',
      'openrouter:nvidia/ultra:free',
      'openrouter:google/gemma:free',
      'openrouter:openrouter/free',
    ]);
    expect(p!.chain.every((m) => m.free)).toBe(true);
  });
  it('free-first appends the cheap paid model last when allowed', () => {
    const c = chain(planAutoRoute(models, { strategy: 'free-first', allowPaidFallback: true }));
    expect(c.at(-1)).toBe('openrouter:deepseek/flash');
    expect(c.at(-2)).toBe('openrouter:openrouter/free');
  });
  it('free-only ignores allowPaidFallback', () => {
    const p = planAutoRoute(models, { strategy: 'free-only', allowPaidFallback: true });
    expect(p!.chain.every((m) => m.free)).toBe(true);
  });
  it('best-value puts the paid model first', () => {
    expect(chain(planAutoRoute(models, { strategy: 'best-value' }))[0]).toBe('openrouter:deepseek/flash');
  });
  it('returns undefined for an empty catalog; strategy parsing defaults to free-first', () => {
    expect(planAutoRoute([], { strategy: 'free-first' })).toBeUndefined();
    expect(parseModelStrategy('nonsense')).toBe('free-first');
  });
});

describe('OpenRouterCatalog loading', () => {
  const okFetch = (async () => new Response(JSON.stringify(PAYLOAD))) as unknown as typeof fetch;
  const failFetch = (async () => {
    throw new Error('offline');
  }) as unknown as typeof fetch;
  const memCache = (initial?: CatalogSnapshot) => {
    let v = initial;
    return { read: async () => v, write: async (s: CatalogSnapshot) => void (v = s), get: () => v };
  };

  it('fetches live and writes the cache', async () => {
    const cache = memCache();
    const r = await new OpenRouterCatalog({ fetchImpl: okFetch, cache, now: () => 1000 }).load();
    expect(r.source).toBe('live');
    expect(cache.get()?.models.length).toBe(r.models.length);
  });
  it('uses a fresh cache without fetching', async () => {
    const cache = memCache({ fetchedAt: 1000, models: parseOpenRouterCatalog(PAYLOAD) });
    const r = await new OpenRouterCatalog({ fetchImpl: failFetch, cache, now: () => 2000 }).load();
    expect(r.source).toBe('cache');
  });
  it('falls back to a stale cache when offline, then to nothing', async () => {
    const stale = memCache({ fetchedAt: 0, models: parseOpenRouterCatalog(PAYLOAD) });
    const opts = { fetchImpl: failFetch, now: () => 10 * 24 * 3600_000 };
    expect((await new OpenRouterCatalog({ ...opts, cache: stale }).load()).source).toBe('stale-cache');
    expect((await new OpenRouterCatalog({ ...opts, cache: memCache() }).load()).source).toBe('none');
  });
  it('OpenRouterProvider lists live free models with tool support', async () => {
    const provider = new OpenRouterProvider(new OpenRouterCatalog({ fetchImpl: okFetch }));
    const list = await provider.listModels();
    const ultra = list.find((m) => m.id === 'nvidia/ultra:free')!;
    expect(ultra.supportsTools).toBe(true);
    expect(ultra.free).toBe(true);
    expect(ultra.intelligenceIndex).toBe(12);
    expect(list.some((m) => m.id === 'baidu/ernie-5.5-flash-preview:free')).toBe(false); // stale static entry gone
  });
});

/** Fake "openrouter" provider failing per model with a given HTTP status. */
class PerModelProvider implements ChatProvider {
  readonly id = 'openrouter';
  readonly label = 'fake';
  readonly calls: string[] = [];
  constructor(private readonly fail: Record<string, number>) {}
  async *chat(req: ChatRequest): AsyncIterable<ChatChunk> {
    this.calls.push(req.model);
    const status = this.fail[req.model];
    if (status) throw new ProviderHttpError(status, 'nope');
    yield { type: 'text-delta', delta: `hi from ${req.model}` };
    yield { type: 'done', finishReason: 'stop' };
  }
  async listModels(): Promise<ModelEntry[]> {
    return [];
  }
}

describe('Router auto route', () => {
  const models = parseOpenRouterCatalog(PAYLOAD);
  const plan = planAutoRoute(models, { strategy: 'free-first' })!;

  it('walks the free chain past rate limits and retired models, visibly', async () => {
    const p = new PerModelProvider({ 'nvidia/super:free': 429, 'nvidia/ultra:free': 404 });
    const reg = new ProviderRegistry();
    reg.register(p);
    const router = new Router(reg, 'openrouter:x');
    router.setAutoRoute(AUTO_MODEL_REF, plan.policy);
    const out = await router.chat({ model: AUTO_MODEL_REF, messages: [] });
    expect(out.model).toBe('google/gemma:free');
    expect(p.calls).toEqual(['nvidia/super:free', 'nvidia/ultra:free', 'google/gemma:free']);
    expect(out.relay).toEqual({ from: 'openrouter:nvidia/super:free', to: 'openrouter:google/gemma:free', reason: 'rate-limit' });
  });

  it('does not fail over on a non-retryable error (e.g. 400 bad request)', async () => {
    const p = new PerModelProvider({ 'nvidia/super:free': 400 });
    const reg = new ProviderRegistry();
    reg.register(p);
    const router = new Router(reg, 'openrouter:x');
    router.setAutoRoute(AUTO_MODEL_REF, plan.policy);
    await expect(router.chat({ model: AUTO_MODEL_REF, messages: [] })).rejects.toThrow(/400/);
    expect(p.calls).toEqual(['nvidia/super:free']);
  });

  it('degrades to the default model when no chain is installed (offline)', async () => {
    const p = new PerModelProvider({});
    const reg = new ProviderRegistry();
    reg.register(p);
    const out = await new Router(reg, 'openrouter:fallback/model').chat({ model: AUTO_MODEL_REF, messages: [] });
    expect(out.model).toBe('fallback/model');
  });
});
