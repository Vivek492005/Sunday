import { describe, expect, it } from 'vitest';
import { chooseAgentModel } from './agentModelChoice.js';

const cloudModels = ['auto', 'llama-3.3-70b', 'qwen-2.5-coder-32b'];

describe('chooseAgentModel', () => {
  it('keeps a local model and marks the turn local-only', () => {
    expect(chooseAgentModel('ollama:qwen2.5-coder:7b', { cloudModels, localOnly: false })).toEqual({
      ok: true,
      model: 'ollama:qwen2.5-coder:7b',
      privacy: 'local-only',
    });
    expect(chooseAgentModel('ollama:llama3.2', { cloudModels, localOnly: true })).toMatchObject({ ok: true, privacy: 'local-only' });
  });

  it('refuses a cloud model while Local-only is on, with a next step', () => {
    for (const m of ['auto', 'llama-3.3-70b', '', undefined]) {
      const c = chooseAgentModel(m, { cloudModels, localOnly: true });
      expect(c.ok).toBe(false);
      if (!c.ok) expect(c.message).toMatch(/ollama pull/);
    }
  });

  it('passes known cloud models through and maps anything else to auto', () => {
    expect(chooseAgentModel('llama-3.3-70b', { cloudModels, localOnly: false })).toEqual({ ok: true, model: 'llama-3.3-70b' });
    expect(chooseAgentModel('gpt-unknown', { cloudModels, localOnly: false })).toEqual({ ok: true, model: 'auto' });
    // Not a well-formed local ref: never treated as local.
    expect(chooseAgentModel('ollama:bad name', { cloudModels, localOnly: false })).toEqual({ ok: true, model: 'auto' });
  });
});
