import type { ModelInfo } from '@sunday/protocol';
import { GeminiProvider, GroqProvider, OllamaProvider, OpenRouterProvider, SundayHostedProvider } from './providers.js';
import type { ChatProvider } from './types.js';

/** Provider + model registry (§10.2). Model ids are namespaced "provider:id"
 *  so the router and UI can address any model unambiguously. */
export class ProviderRegistry {
  private providers = new Map<string, ChatProvider>();

  register(p: ChatProvider): void {
    if (this.providers.has(p.id)) throw new Error(`provider already registered: ${p.id}`);
    this.providers.set(p.id, p);
  }

  get(id: string): ChatProvider {
    const p = this.providers.get(id);
    if (!p) throw new Error(`unknown provider: ${id}`);
    return p;
  }

  ids(): string[] {
    return [...this.providers.keys()];
  }

  async listModels(): Promise<ModelInfo[]> {
    const out: ModelInfo[] = [];
    for (const p of this.providers.values()) {
      for (const m of await p.listModels()) {
        out.push({
          id: `${p.id}:${m.id}`,
          provider: p.id,
          label: m.label,
          contextWindow: m.contextWindow,
          supportsTools: m.supportsTools,
          ...(m.free !== undefined ? { free: m.free } : {}),
          ...(m.pricePerM !== undefined ? { pricePerM: m.pricePerM } : {}),
          ...(m.intelligenceIndex !== undefined ? { intelligenceIndex: m.intelligenceIndex } : {}),
        });
      }
    }
    return out;
  }
}

export type DefaultProviderId = 'sunday' | 'openrouter' | 'groq' | 'gemini' | 'ollama';

export function createDefaultRegistry(only?: DefaultProviderId[]): ProviderRegistry {
  const r = new ProviderRegistry();
  const want = (id: DefaultProviderId) => !only || only.includes(id);
  // Sunday hosted first: zero-config for signed-in users (GitHub OAuth).
  // BYOK providers (OpenRouter/Groq) remain for power users with keys.
  if (want('sunday')) r.register(new SundayHostedProvider());
  if (want('openrouter')) r.register(new OpenRouterProvider());
  if (want('groq')) r.register(new GroqProvider());
  // The user's own Google AI Studio key (GEMINI_API_KEY); unused without one.
  if (want('gemini')) r.register(new GeminiProvider());
  // Local Model slice: unconditional registration — *selection* is gated by
  // sunday.localModel.enabled, so a missing Ollama install changes nothing.
  if (want('ollama')) r.register(new OllamaProvider());
  return r;
}

/** Default model: Sunday hosted (zero-config). Sunday's service serves free
 *  models only, so the default is OpenRouter's free router, which picks a
 *  free model that supports the request's tools. */
export const DEFAULT_MODEL = 'sunday:openrouter/free';
