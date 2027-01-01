import { describe, expect, it } from 'vitest';
import {
  AGENT_MODEL_LIST,
  PAID_OPENROUTER_MODELS,
  agentModelRef,
  availableAgentModels,
  formatPrice,
  pickerGroups,
  type PickerOption,
} from './agentModels';

describe('agent model list', () => {
  it('offers only free models on Sunday\'s service, with unique ids', () => {
    const ids = AGENT_MODEL_LIST.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toBe('auto');
    for (const m of AGENT_MODEL_LIST) {
      if (m.source !== 'sunday' || !m.openrouterId) continue;
      // The hosted gateway serves free models only (isModelAllowed).
      expect(m.openrouterId.endsWith(':free')).toBe(true);
      expect(m.label).toMatch(/\(free\)$/);
    }
  });

  it('labels are distinct, so no two picker rows read the same', () => {
    const labels = AGENT_MODEL_LIST.map((m) => m.label);
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe('agentModelRef', () => {
  it('sends a free model through Sunday\'s service when the user has no key', () => {
    expect(agentModelRef('glm-5.3-free', { openrouter: false })).toBe('sunday:openrouter:z-ai/glm-5.3:free');
  });

  it('sends it straight to OpenRouter on the user\'s own key', () => {
    expect(agentModelRef('glm-5.3-free', { openrouter: true })).toBe('openrouter:z-ai/glm-5.3:free');
  });

  it('leaves Recommended and unknown ids to the daemon', () => {
    expect(agentModelRef('auto', { openrouter: false })).toBeUndefined();
    expect(agentModelRef('llama-3.3-70b', { openrouter: false })).toBeUndefined();
    expect(agentModelRef('', { openrouter: true })).toBeUndefined();
  });

  it('names the provider explicitly, so the id\'s own ":free" is not read as a provider', () => {
    for (const m of AGENT_MODEL_LIST) {
      const ref = agentModelRef(m.id, { openrouter: false });
      if (!ref) continue;
      const [provider, rest] = [ref.slice(0, ref.indexOf(':')), ref.slice(ref.indexOf(':') + 1)];
      expect(provider).toBe('sunday');
      // What Sunday's service is sent: "openrouter:<id>", which it routes to OpenRouter.
      expect(rest).toBe(`openrouter:${m.openrouterId}`);
    }
  });
});

describe('paid models on the user\'s own keys', () => {
  it('lists 18 paid OpenRouter models with tool support, each with a price, unique ids and names', () => {
    expect(PAID_OPENROUTER_MODELS).toHaveLength(18);
    const ids = PAID_OPENROUTER_MODELS.map((m) => m.id);
    expect(new Set(ids).size).toBe(18);
    expect(new Set(PAID_OPENROUTER_MODELS.map((m) => m.label)).size).toBe(18);
    for (const m of PAID_OPENROUTER_MODELS) {
      expect(m.id).toBe(`openrouter:${m.openrouterId}`);
      expect(m.openrouterId).not.toMatch(/:free$/);
      expect(m.price!.in).toBeGreaterThan(0);
      expect(m.price!.out).toBeGreaterThanOrEqual(m.price!.in);
    }
  });

  it('formats prices in dollars per million tokens', () => {
    expect(formatPrice({ in: 2, out: 10 })).toBe('$2 / $10');
    expect(formatPrice({ in: 0.01, out: 0.21 })).toBe('$0.01 / $0.21');
    expect(formatPrice({ in: 1.5, out: 7.5 })).toBe('$1.5 / $7.5');
    // Under $1, three decimals: OpenRouter's $0.084 is not shown as $0.08.
    expect(formatPrice({ in: 0.084, out: 0.075 })).toBe('$0.084 / $0.075');
    expect(formatPrice({ in: 1.234, out: 12.5 })).toBe('$1.23 / $12.5');
  });

  it('offers paid models only with an OpenRouter key, and Gemini models only with a Gemini key', () => {
    const free = availableAgentModels({ openrouter: false });
    expect(free.map((m) => m.group)).toEqual(AGENT_MODEL_LIST.map(() => 'sunday'));
    const withOr = availableAgentModels({ openrouter: true });
    expect(withOr.filter((m) => m.group === 'openrouter-key')).toHaveLength(18);
    expect(withOr.find((m) => m.id === 'openrouter:anthropic/claude-sonnet-5.6')!.label).toBe('Claude Sonnet 5.6 · $2 / $10');
    const gemini = [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon' }, { id: 'bad id!', label: 'x' }];
    expect(availableAgentModels({ openrouter: false, gemini: false }, gemini).some((m) => m.group === 'gemini-key')).toBe(false);
    const withGm = availableAgentModels({ openrouter: false, gemini: true }, gemini);
    expect(withGm.filter((m) => m.group === 'gemini-key').map((m) => m.id)).toEqual(['gemini:gemini-4-neon']);
  });

  it('sends paid and Gemini picks as is only while their key is set', () => {
    expect(agentModelRef('openrouter:anthropic/claude-sonnet-5.6', { openrouter: true })).toBe('openrouter:anthropic/claude-sonnet-5.6');
    expect(agentModelRef('openrouter:anthropic/claude-sonnet-5.6', { openrouter: false })).toBeUndefined();
    expect(agentModelRef('openrouter:some/unlisted-model', { openrouter: true })).toBeUndefined();
    expect(agentModelRef('gemini:gemini-4-neon', { openrouter: false, gemini: true })).toBe('gemini:gemini-4-neon');
    expect(agentModelRef('gemini:gemini-4-neon', { openrouter: true, gemini: false })).toBeUndefined();
    expect(agentModelRef('gemini:../../etc', { openrouter: false, gemini: true })).toBeUndefined();
  });
});

describe('NVIDIA models and current prices (OpenRouter, 2027-01-01)', () => {
  const free = (id: string) => AGENT_MODEL_LIST.find((m) => m.openrouterId === id);
  const paidOf = (id: string) => PAID_OPENROUTER_MODELS.find((m) => m.openrouterId === id);

  it('offers four free Nemotron models through Sunday\'s service', () => {
    for (const id of [
      'nvidia/nemotron-3-ultra-550b-a55b:free',
      'nvidia/nemotron-3.5-super-vl:free',
      'nvidia/nemotron-3.5-lightning:free',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
    ]) {
      expect(free(id)?.source, id).toBe('sunday');
      expect(agentModelRef(free(id)!.id, { openrouter: false })).toBe(`sunday:openrouter:${id}`);
    }
  });

  it('offers four paid Nemotron models on the user\'s key, at OpenRouter\'s prices', () => {
    expect(paidOf('nvidia/nemotron-3.5-super-vl')?.price).toEqual({ in: 0.15, out: 0.47 });
    expect(paidOf('nvidia/nemotron-3.5-lightning')?.price).toEqual({ in: 0.05, out: 0.16 });
    expect(paidOf('nvidia/nemotron-3-ultra-550b-a55b')?.price).toEqual({ in: 0.3, out: 1.2 });
    expect(paidOf('nvidia/nemotron-3-super-120b-a12b')?.price).toEqual({ in: 0.075, out: 0.4 });
  });

  it('shows DeepSeek V4.1 Flash at its current price', () => {
    const withOr = availableAgentModels({ openrouter: true });
    expect(withOr.find((m) => m.id === 'openrouter:deepseek/deepseek-v4.1-flash-1214')!.label).toBe('DeepSeek V4.1 Flash · $0.15 / $0.6');
  });
});

describe('pickerGroups', () => {
  const row = (id: string, group: PickerOption['group']): PickerOption => ({ id, label: id, group });

  it('one group is a plain list, with no heading', () => {
    expect(pickerGroups([row('auto', 'sunday'), row('glm', 'sunday')])).toEqual([
      { group: 'sunday', label: null, options: [row('auto', 'sunday'), row('glm', 'sunday')] },
    ]);
  });

  it('several groups get headings, in a fixed order, and empty groups are left out', () => {
    const g = pickerGroups([row('q', 'local'), row('c', 'openrouter-key'), row('auto', 'sunday')]);
    expect(g.map((x) => [x.group, x.label])).toEqual([
      ['sunday', 'Free (Sunday account)'],
      ['openrouter-key', 'Your OpenRouter key · $ per 1M tokens in / out'],
      ['local', 'Local (Ollama)'],
    ]);
  });
});
