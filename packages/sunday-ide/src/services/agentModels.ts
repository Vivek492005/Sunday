/**
 * The cloud models Sunday's agent, Sunday Chat and Mission Control offer:
 * one list for the pickers (labels, groups) and for the main process (which
 * turns a picker id into the gateway model ref the daemon is sent).
 *
 * - Sunday's own service (signed in, no key of your own) serves free models
 *   only, with tool calling, under the account's daily limit. With your own
 *   OpenRouter key the same free models go straight to OpenRouter on it.
 * - Your own OpenRouter key adds paid models, billed by OpenRouter to you.
 * - Your own Google AI Studio key adds Google's Gemini models, read live from
 *   Google, under your Google project's limits and billing.
 *
 * Free models come and go on OpenRouter; these were free with tool support
 * on https://openrouter.ai/api/v1/models on 2027-01-01, as were the paid
 * models and prices below. When one stops being offered, the agent says so
 * (agentErrors.ts) and "Recommended model" keeps working.
 */

/** Where a model is served from, which decides what the user needs. */
export type AgentModelSource = 'sunday' | 'openrouter-key' | 'gemini-key';

export interface AgentModel {
  /** Stable picker id (saved in settings and missions). */
  id: string;
  /** What the picker shows. */
  label: string;
  source: AgentModelSource;
  /** OpenRouter model id; absent for "Recommended model" (the daemon picks) and Gemini models. */
  openrouterId?: string;
  /** USD per million tokens, input / output (paid OpenRouter models). */
  price?: { in: number; out: number };
}

export const AGENT_MODEL_LIST: readonly AgentModel[] = [
  // Not "Auto": the mode picker already has an Auto mode, and this is a model.
  { id: 'auto', label: 'Recommended model', source: 'sunday' },
  { id: 'glm-5.3-free', label: 'GLM 5.3 (free)', source: 'sunday', openrouterId: 'z-ai/glm-5.3:free' },
  {
    id: 'nemotron-3-ultra-free',
    label: 'Nemotron 3 Ultra (free)',
    source: 'sunday',
    openrouterId: 'nvidia/nemotron-3-ultra-550b-a55b:free',
  },
  {
    id: 'nemotron-3.5-super-vl-free',
    label: 'Nemotron 3.5 Super VL (free)',
    source: 'sunday',
    openrouterId: 'nvidia/nemotron-3.5-super-vl:free',
  },
  {
    id: 'nemotron-3.5-lightning-free',
    label: 'Nemotron 3.5 Lightning (free)',
    source: 'sunday',
    openrouterId: 'nvidia/nemotron-3.5-lightning:free',
  },
  {
    id: 'nemotron-3-nano-omni-free',
    label: 'Nemotron 3 Nano Omni (free)',
    source: 'sunday',
    openrouterId: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
  },
  { id: 'gemma-4-31b-free', label: 'Gemma 4 31B (free)', source: 'sunday', openrouterId: 'google/gemma-4-31b-it:free' },
];

const paid = (openrouterId: string, name: string, input: number, output: number): AgentModel => ({
  id: `openrouter:${openrouterId}`,
  label: name,
  source: 'openrouter-key',
  openrouterId,
  price: { in: input, out: output },
});

/** Paid models with tool support, on your own OpenRouter key (prices checked 2027-01-01). */
export const PAID_OPENROUTER_MODELS: readonly AgentModel[] = [
  paid('anthropic/claude-sonnet-5.6', 'Claude Sonnet 5.6', 2, 10),
  paid('anthropic/claude-opus-5.6', 'Claude Opus 5.6', 4, 20),
  paid('anthropic/claude-haiku-5.5', 'Claude Haiku 5.5', 0.1, 0.5),
  paid('openai/gpt-6.2-sol', 'GPT-6.2 Sol', 2, 10),
  paid('openai/gpt-6-luna', 'GPT-6 Luna', 0.1, 0.5),
  paid('google/gemini-4-neon', 'Gemini 4 Neon', 3, 15),
  paid('google/gemini-4-hydrogen', 'Gemini 4 Hydrogen', 1.5, 7.5),
  paid('google/gemini-helium', 'Gemini Helium', 1.5, 7.5),
  paid('deepseek/deepseek-v4.1-flash-1214', 'DeepSeek V4.1 Flash', 0.15, 0.6),
  paid('x-ai/grok-4.7', 'Grok 4.7', 2, 6),
  paid('mistralai/mistral-5-flash', 'Mistral 5 Flash', 0.084, 0.24),
  paid('moonshotai/kimi-k3.1-pro', 'Kimi K3.1 Pro', 0.3, 8),
  paid('z-ai/glm-5.4', 'GLM 5.4', 1.4, 4.4),
  paid('qwen/qwen3.8-max-prime', 'Qwen 3.8 Max Prime', 4, 12),
  paid('nvidia/nemotron-3.5-super-vl', 'Nemotron 3.5 Super VL', 0.15, 0.47),
  paid('nvidia/nemotron-3.5-lightning', 'Nemotron 3.5 Lightning', 0.05, 0.16),
  paid('nvidia/nemotron-3-ultra-550b-a55b', 'Nemotron 3 Ultra', 0.3, 1.2),
  paid('nvidia/nemotron-3-super-120b-a12b', 'Nemotron 3 Super', 0.075, 0.4),
];

/** A Gemini picker id: "gemini:" and a model id as Google lists it. */
export const GEMINI_MODEL_ID_RE = /^gemini:gemini-[a-z0-9.-]+$/i;

/** Which of the user's own keys are set (never the keys themselves). */
export interface ModelKeys {
  openrouter: boolean;
  gemini?: boolean;
}

/**
 * "$0.15 / $0.6": dollars per million tokens, input / output. Prices under
 * $1 keep three decimals, so $0.084 is not shown as $0.08.
 */
export function formatPrice(p: { in: number; out: number }): string {
  const f = (n: number) => `$${Number(n.toFixed(n < 1 ? 3 : 2))}`;
  return `${f(p.in)} / ${f(p.out)}`;
}

/** A picker row: what to show, and the group it sits in. */
export interface AgentModelOption {
  id: string;
  label: string;
  group: AgentModelSource;
  /** Hover text: price and who bills it. */
  title?: string;
}

/** The group headings the pickers show. */
export const MODEL_GROUP_LABEL: Record<AgentModelSource, string> = {
  sunday: 'Free (Sunday account)',
  'openrouter-key': 'Your OpenRouter key · $ per 1M tokens in / out',
  'gemini-key': 'Your Google AI Studio key',
};

/**
 * Every model the user can pick right now: the free ones always, paid
 * OpenRouter models with an OpenRouter key, and the Gemini models Google
 * listed for their key.
 */
export function availableAgentModels(
  keys: ModelKeys,
  geminiModels: readonly { id: string; label: string }[] = [],
): AgentModelOption[] {
  const out: AgentModelOption[] = AGENT_MODEL_LIST.map((m) => ({ id: m.id, label: m.label, group: m.source }));
  if (keys.openrouter) {
    for (const m of PAID_OPENROUTER_MODELS) {
      const price = formatPrice(m.price!);
      out.push({ id: m.id, label: `${m.label} · ${price}`, group: m.source, title: `${price} per million tokens (input / output), billed by OpenRouter to your key` });
    }
  }
  if (keys.gemini) {
    for (const g of geminiModels) {
      const id = `gemini:${g.id}`;
      if (GEMINI_MODEL_ID_RE.test(id)) out.push({ id, label: g.label, group: 'gemini-key', title: 'On your Google AI Studio key, under its limits and billing' });
    }
  }
  return out;
}

/**
 * The gateway model ref for a picker id, or undefined for "let the daemon
 * pick" (Recommended model, an id that is not offered, or a model whose key
 * is missing).
 *
 * A free model id carries its own ":free" suffix, so the ref names the
 * provider explicitly: "sunday:openrouter:z-ai/glm-5.3:free" reaches Sunday's
 * service, which forwards "openrouter:z-ai/glm-5.3:free" to OpenRouter. A
 * bare id with a colon would be read as provider "z-ai/glm-5.3".
 */
export function agentModelRef(id: string, keys: ModelKeys): string | undefined {
  const free = AGENT_MODEL_LIST.find((x) => x.id === id);
  if (free) {
    if (!free.openrouterId) return undefined;
    return keys.openrouter ? `openrouter:${free.openrouterId}` : `sunday:openrouter:${free.openrouterId}`;
  }
  if (keys.openrouter && PAID_OPENROUTER_MODELS.some((m) => m.id === id)) return id;
  if (keys.gemini && GEMINI_MODEL_ID_RE.test(id)) return id;
  return undefined;
}

/** A row in any model picker: a cloud model, or a local one found on this computer. */
export type PickerGroup = AgentModelSource | 'local';
export interface PickerOption {
  id: string;
  label: string;
  group: PickerGroup;
  title?: string;
  disabled?: boolean;
}

const PICKER_GROUP_ORDER: readonly PickerGroup[] = ['sunday', 'openrouter-key', 'gemini-key', 'local'];

/** Group headings, local models included. */
export const PICKER_GROUP_LABEL: Record<PickerGroup, string> = { ...MODEL_GROUP_LABEL, local: 'Local (Ollama)' };

/**
 * Picker rows in their groups, in a fixed order. One group needs no heading,
 * so a user with no keys and no local models sees a plain list, as before.
 */
export function pickerGroups(options: readonly PickerOption[]): { group: PickerGroup; label: string | null; options: PickerOption[] }[] {
  const groups = PICKER_GROUP_ORDER.map((group) => ({ group, options: options.filter((o) => o.group === group) })).filter(
    (g) => g.options.length > 0,
  );
  return groups.map((g) => ({ ...g, label: groups.length > 1 ? PICKER_GROUP_LABEL[g.group] : null }));
}
