import { z } from 'zod';

/** Model catalogue surface (§10). Adapters register here; the router picks. */

export const modelInfoSchema = z.object({
  id: z.string().min(1), // e.g. "openrouter:meta-llama/llama-3.3-70b-instruct"
  provider: z.string().min(1), // "openrouter" | "groq"
  label: z.string().min(1),
  contextWindow: z.number().int().positive(),
  supportsTools: z.boolean(),
  // Live-catalog extras (additive, optional — older clients ignore them).
  free: z.boolean().optional(),
  pricePerM: z.number().nonnegative().optional(), // blended USD / 1M tokens
  intelligenceIndex: z.number().optional(), // Artificial Analysis, via OpenRouter
});
export type ModelInfo = z.infer<typeof modelInfoSchema>;

export const MODELS_METHODS = {
  'models/list': {
    params: z.object({}),
    result: z.object({ models: z.array(modelInfoSchema) }),
  },
} as const;
