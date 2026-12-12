/**
 * Live model catalog (OpenRouter).
 *
 * Why live: OpenRouter's free tier rotates — models are added and retired
 * weekly — so a hardcoded list goes stale within days (the list shipped on
 * 2026-11-25 had lost four models by 2026-12-12). The public
 * `GET /api/v1/models` endpoint needs no API key and reports, per model:
 * context length, price, supported parameters (tool calling) and published
 * benchmark indices. We fetch it, cache it on disk, and fall back to the
 * cache (then to nothing) when offline.
 *
 * Benchmarks: we surface Artificial Analysis indices exactly as OpenRouter
 * publishes them — never invented, and `undefined` when absent.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { ModelEntry } from './types.js';

export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';

export interface CatalogModel {
  /** Bare OpenRouter id, e.g. "nvidia/nemotron-3-ultra-550b-a55b:free". */
  id: string;
  name: string;
  contextWindow: number;
  /** USD per million tokens. */
  promptPricePerM: number;
  completionPricePerM: number;
  /** Both prices are exactly zero. */
  free: boolean;
  supportsTools: boolean;
  /** Artificial Analysis indices as published by OpenRouter (0-100). */
  benchmarks: { intelligenceIndex?: number; codingIndex?: number; agenticIndex?: number };
}

export interface CatalogSnapshot {
  fetchedAt: number;
  models: CatalogModel[];
}

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? n : undefined;
};

/**
 * Parse the /api/v1/models payload. Defensive: unknown or malformed entries
 * are skipped, never thrown on. Keeps only models that output text, are not
 * past their expiration date, and are not `~` aliases (duplicates of a
 * concrete id) or `:batch` (non-interactive) variants.
 */
export function parseOpenRouterCatalog(payload: unknown, now = Date.now()): CatalogModel[] {
  const data = (payload as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  const out: CatalogModel[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue;
    const m = raw as Record<string, unknown>;
    const id = typeof m.id === 'string' ? m.id : '';
    // `~` ids are aliases of concrete models; `:batch` variants are the
    // asynchronous batch API and cannot serve an interactive agent.
    if (!id || id.startsWith('~') || id.endsWith(':batch')) continue;
    const ctx = num(m.context_length);
    if (!ctx || ctx <= 0) continue;
    const outputs = (m.architecture as { output_modalities?: unknown } | undefined)?.output_modalities;
    if (Array.isArray(outputs) && !outputs.includes('text')) continue;
    const expires = typeof m.expiration_date === 'string' ? Date.parse(m.expiration_date) : NaN;
    if (Number.isFinite(expires) && expires < now) continue;
    const pricing = (m.pricing ?? {}) as Record<string, unknown>;
    const prompt = num(pricing.prompt);
    const completion = num(pricing.completion);
    if (prompt === undefined || completion === undefined || prompt < 0 || completion < 0) continue;
    const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
    const aa = ((m.benchmarks as Record<string, unknown> | undefined)?.artificial_analysis ?? {}) as Record<
      string,
      unknown
    >;
    out.push({
      id,
      name: typeof m.name === 'string' && m.name ? m.name : id,
      contextWindow: Math.floor(ctx),
      promptPricePerM: prompt * 1e6,
      completionPricePerM: completion * 1e6,
      free: prompt === 0 && completion === 0,
      supportsTools: params.includes('tools'),
      benchmarks: {
        intelligenceIndex: num(aa.intelligence_index),
        codingIndex: num(aa.coding_index),
        agenticIndex: num(aa.agentic_index),
      },
    });
  }
  return out;
}

/** Where the catalog snapshot is persisted between runs. */
export interface CatalogCache {
  read(): Promise<CatalogSnapshot | undefined>;
  write(snapshot: CatalogSnapshot): Promise<void>;
}

/** JSON file cache. Read/write failures degrade to "no cache". */
export function fileCatalogCache(file: string): CatalogCache {
  return {
    async read() {
      try {
        const v = JSON.parse(await readFile(file, 'utf8')) as CatalogSnapshot;
        return typeof v?.fetchedAt === 'number' && Array.isArray(v.models) ? v : undefined;
      } catch {
        return undefined;
      }
    },
    async write(snapshot) {
      try {
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, JSON.stringify(snapshot), 'utf8');
      } catch {
        /* cache is best-effort */
      }
    },
  };
}

export type CatalogSource = 'live' | 'cache' | 'stale-cache' | 'none';

export interface OpenRouterCatalogOptions {
  fetchImpl?: typeof fetch;
  cache?: CatalogCache;
  /** Re-fetch when the cache is older than this. Default 6 h. */
  ttlMs?: number;
  /** Network budget for one fetch. Default 4 s — must never stall the IDE. */
  timeoutMs?: number;
  now?: () => number;
  url?: string;
}

export class OpenRouterCatalog {
  private memo: { snapshot: CatalogSnapshot; source: CatalogSource } | undefined;
  private inflight: Promise<{ models: CatalogModel[]; source: CatalogSource }> | undefined;

  constructor(private readonly opts: OpenRouterCatalogOptions = {}) {}

  /** Models + where they came from. Never throws. */
  load(): Promise<{ models: CatalogModel[]; source: CatalogSource }> {
    this.inflight ??= this.doLoad().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  private async doLoad(): Promise<{ models: CatalogModel[]; source: CatalogSource }> {
    const now = this.opts.now ?? Date.now;
    const ttl = this.opts.ttlMs ?? 6 * 3600_000;
    if (this.memo && now() - this.memo.snapshot.fetchedAt < ttl) {
      return { models: this.memo.snapshot.models, source: this.memo.source };
    }
    const cached = await this.opts.cache?.read();
    if (cached && now() - cached.fetchedAt < ttl) {
      this.memo = { snapshot: cached, source: 'cache' };
      return { models: cached.models, source: 'cache' };
    }
    const live = await this.fetchLive();
    if (live && live.length > 0) {
      const snapshot = { fetchedAt: now(), models: live };
      this.memo = { snapshot, source: 'live' };
      await this.opts.cache?.write(snapshot);
      return { models: live, source: 'live' };
    }
    if (cached) {
      this.memo = { snapshot: cached, source: 'stale-cache' };
      return { models: cached.models, source: 'stale-cache' };
    }
    return { models: [], source: 'none' };
  }

  private async fetchLive(): Promise<CatalogModel[] | undefined> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? 4000);
    (timer as unknown as { unref?: () => void }).unref?.();
    try {
      const res = await (this.opts.fetchImpl ?? fetch)(this.opts.url ?? OPENROUTER_MODELS_URL, {
        signal: ctrl.signal,
        headers: { Accept: 'application/json', 'X-Title': 'Sunday' },
      });
      if (!res.ok) return undefined;
      return parseOpenRouterCatalog(await res.json(), (this.opts.now ?? Date.now)());
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }
}

// ---------------------------------------------------------------------------
// Ranking & presentation
// ---------------------------------------------------------------------------

/** Blended USD per million tokens (3:1 input:output, a typical coding mix). */
export function blendedPricePerM(m: CatalogModel): number {
  return (3 * m.promptPricePerM + m.completionPricePerM) / 4;
}

/** OpenRouter's meta-router that picks a free model itself — no benchmark. */
export const OPENROUTER_FREE_ROUTER = 'openrouter/free';

/** Free, tool-capable models with at least `minContext`, best first. */
export function rankFreeModels(models: readonly CatalogModel[], minContext = 128_000): CatalogModel[] {
  const score = (m: CatalogModel) => m.benchmarks.intelligenceIndex ?? -1;
  return models
    .filter((m) => m.free && m.supportsTools && m.contextWindow >= minContext && m.id !== OPENROUTER_FREE_ROUTER)
    .sort((a, b) => score(b) - score(a) || b.contextWindow - a.contextWindow || a.id.localeCompare(b.id));
}

/**
 * Best paid model you can afford: the highest published intelligence index
 * among tool-capable models with at least `minContext`, an index ≥
 * `minIndex`, and a blended price ≤ `maxPricePerM` (ties → cheaper).
 *
 * Not score-per-dollar: dividing by price lets near-zero prices win over
 * clearly stronger models (on 2026-12-12 data, a $0.02/M model with index 24
 * beat DeepSeek V4.1 Flash, index 32 at ~$0.26/M). The price cap is the
 * user's budget; within it, pick the strongest model.
 */
export function bestValuePaidModel(
  models: readonly CatalogModel[],
  opts: { maxPricePerM?: number; minIndex?: number; minContext?: number } = {},
): CatalogModel | undefined {
  const max = opts.maxPricePerM ?? 1;
  const minIndex = opts.minIndex ?? 20;
  const minContext = opts.minContext ?? 128_000;
  let best: { m: CatalogModel; idx: number; price: number } | undefined;
  for (const m of models) {
    const idx = m.benchmarks.intelligenceIndex;
    if (m.free || !m.supportsTools || m.contextWindow < minContext || idx === undefined || idx < minIndex) continue;
    const price = blendedPricePerM(m);
    if (price > max) continue;
    if (!best || idx > best.idx || (idx === best.idx && price < best.price)) best = { m, idx, price };
  }
  return best?.m;
}

const fmtContext = (n: number) => (n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : `${Math.round(n / 1000)}k`);

/** Picker label, e.g. "Nemotron 3 Ultra · free · 1M ctx · AA 12". */
export function catalogLabel(m: CatalogModel): string {
  const name = m.name.replace(/\s*\(free\)\s*$/i, '').replace(/^[^:]+:\s*/, '');
  const price = m.free ? 'free' : `$${blendedPricePerM(m).toFixed(2)}/M`;
  const aa = m.benchmarks.intelligenceIndex !== undefined ? ` · AA ${m.benchmarks.intelligenceIndex}` : '';
  return `${name} · ${price} · ${fmtContext(m.contextWindow)} ctx${aa}`;
}

export function catalogToModelEntry(m: CatalogModel): ModelEntry {
  return {
    id: m.id,
    label: catalogLabel(m),
    contextWindow: m.contextWindow,
    supportsTools: m.supportsTools,
    supportsFim: false,
    free: m.free,
    pricePerM: blendedPricePerM(m),
    ...(m.benchmarks.intelligenceIndex !== undefined ? { intelligenceIndex: m.benchmarks.intelligenceIndex } : {}),
  };
}

let sharedCatalog: OpenRouterCatalog | null | undefined;

/**
 * Process-wide catalog with a disk cache at ~/.sunday/cache. Returns null
 * when disabled with SUNDAY_MODEL_CATALOG=off (fully offline setups) or
 * under vitest.
 */
export function defaultOpenRouterCatalog(): OpenRouterCatalog | null {
  if (sharedCatalog !== undefined) return sharedCatalog;
  // Off under the test runner (VITEST) so suites stay hermetic — no
  // network, no writes to the real ~/.sunday — unless explicitly enabled.
  const off =
    process.env.SUNDAY_MODEL_CATALOG === 'off' ||
    (!!process.env.VITEST && process.env.SUNDAY_MODEL_CATALOG !== 'on');
  sharedCatalog =
    off
      ? null
      : new OpenRouterCatalog({
          cache: fileCatalogCache(path.join(homedir(), '.sunday', 'cache', 'openrouter-models.json')),
        });
  return sharedCatalog;
}
