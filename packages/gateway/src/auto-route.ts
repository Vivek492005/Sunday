/**
 * "Sunday Auto" — one virtual model that routes across the live catalog.
 *
 * Strategies:
 * - free-first (default): best free model by published benchmark, then the
 *   next free models; a cheap paid model is appended ONLY when the user
 *   enabled paid fallback (the setting is the consent — no silent spend).
 * - free-only: free models only, never paid.
 * - best-value: best benchmark-per-dollar paid model first, free models as
 *   fallbacks.
 *
 * The router walks the chain on rate limits (429), server errors and
 * retired/unavailable models (404/402), and reports every switch visibly.
 */
import {
  bestValuePaidModel,
  OPENROUTER_FREE_ROUTER,
  rankFreeModels,
  type CatalogModel,
} from './catalog.js';
import type { RoutePolicy } from './policies.js';

/** The model ref the IDE selects for automatic routing. */
export const AUTO_MODEL_REF = 'auto:sunday';

export type ModelStrategy = 'free-first' | 'free-only' | 'best-value';

export function parseModelStrategy(v: string | undefined): ModelStrategy {
  return v === 'free-only' || v === 'best-value' ? v : 'free-first';
}

export interface AutoRouteOptions {
  strategy: ModelStrategy;
  /** User opted in to paid fallback (free-first) — the consent for spend. */
  allowPaidFallback?: boolean;
  /** Max blended USD/M tokens for a paid pick. Default 1.0. */
  maxPaidPricePerM?: number;
  /** Minimum context window. Default 128k. */
  minContext?: number;
  /** Free fallbacks after the primary. Default 3. */
  maxFreeFallbacks?: number;
}

export interface AutoRoutePlan {
  policy: RoutePolicy;
  /** The models in order, for display ("Sunday Auto → Nemotron Ultra, …"). */
  chain: CatalogModel[];
}

const ref = (m: CatalogModel | string) => `openrouter:${typeof m === 'string' ? m : m.id}`;

/** Build the routing chain, or undefined when the catalog has nothing usable. */
export function planAutoRoute(models: readonly CatalogModel[], opts: AutoRouteOptions): AutoRoutePlan | undefined {
  const free = rankFreeModels(models, opts.minContext).slice(0, 1 + (opts.maxFreeFallbacks ?? 3));
  const paid =
    opts.strategy === 'free-only'
      ? undefined
      : bestValuePaidModel(models, { maxPricePerM: opts.maxPaidPricePerM, minContext: opts.minContext });
  const freeRouter = models.find((m) => m.id === OPENROUTER_FREE_ROUTER);

  let chain: CatalogModel[];
  if (opts.strategy === 'best-value' && paid) chain = [paid, ...free];
  else chain = [...free, ...(opts.strategy === 'free-first' && opts.allowPaidFallback && paid ? [paid] : [])];
  // Last free resort: OpenRouter's own free router picks whatever is up.
  // Inserted right after the last free model, so it never jumps ahead of
  // a best-value primary nor behind an opted-in paid fallback.
  if (freeRouter && !chain.some((m) => m.id === freeRouter.id)) {
    let lastFree = -1;
    chain.forEach((m, i) => {
      if (m.free) lastFree = i;
    });
    chain.splice(lastFree === -1 ? chain.length : lastFree + 1, 0, freeRouter);
  }
  if (chain.length === 0) return undefined;
  return {
    chain,
    policy: {
      taskClass: 'default',
      primary: ref(chain[0]),
      fallbacks: chain.slice(1).map(ref),
      // Switching between chain members is pre-approved: every member is
      // free unless the user opted into paid fallback.
      downgrade: 'auto',
    },
  };
}
