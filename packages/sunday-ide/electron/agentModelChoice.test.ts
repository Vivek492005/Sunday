import { describe, expect, it } from 'vitest';
import { chooseAgentModel, cloudModelIds, daemonModelFor, modelKeysFromEnv } from './agentModelChoice.js';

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

describe('daemonModelFor', () => {
  const noKey = { openrouter: false };
  it('turns a picker id into its gateway ref', () => {
    expect(daemonModelFor('glm-5.3-free', noKey)).toBe('sunday:openrouter:z-ai/glm-5.3:free');
    expect(daemonModelFor('glm-5.3-free', { openrouter: true })).toBe('openrouter:z-ai/glm-5.3:free');
  });

  it('keeps a local model as it is', () => {
    expect(daemonModelFor('ollama:qwen2.5-coder:7b', noKey)).toBe('ollama:qwen2.5-coder:7b');
  });

  it('lets the daemon pick for Recommended, old ids and nothing', () => {
    // Ids saved by older versions (non-free models Sunday's service refuses) fall back to Recommended.
    for (const m of ['auto', 'llama-3.3-70b', 'qwen-2.5-coder-32b', '', undefined]) expect(daemonModelFor(m, noKey)).toBe('auto');
  });
});

describe('modelKeysFromEnv', () => {
  it('sees an OpenRouter key only when it is non-blank', () => {
    expect(modelKeysFromEnv({ OPENROUTER_API_KEY: 'x' })).toEqual({ openrouter: true, gemini: false });
    expect(modelKeysFromEnv({ OPENROUTER_API_KEY: '  ', GEMINI_API_KEY: 'g' })).toEqual({ openrouter: false, gemini: true });
    expect(modelKeysFromEnv({})).toEqual({ openrouter: false, gemini: false });
  });
});

describe('cloudModelIds', () => {
  it('offers paid models only with an OpenRouter key, and a Gemini model only with a Gemini key', () => {
    const none = cloudModelIds({ openrouter: false, gemini: false }, 'gemini:gemini-4-neon');
    expect(none).toContain('glm-5.3-free');
    expect(none).not.toContain('openrouter:anthropic/claude-sonnet-5.6');
    expect(none).not.toContain('gemini:gemini-4-neon');
    expect(cloudModelIds({ openrouter: true })).toContain('openrouter:anthropic/claude-sonnet-5.6');
    expect(cloudModelIds({ openrouter: false, gemini: true }, 'gemini:gemini-4-neon')).toContain('gemini:gemini-4-neon');
    // Not a Gemini model id: never let through.
    expect(cloudModelIds({ openrouter: false, gemini: true }, 'gemini:../etc')).not.toContain('gemini:../etc');
  });

  it('a paid pick goes to the daemon as is, and to Recommended without its key', () => {
    expect(daemonModelFor('openrouter:anthropic/claude-sonnet-5.6', { openrouter: true })).toBe('openrouter:anthropic/claude-sonnet-5.6');
    expect(daemonModelFor('openrouter:anthropic/claude-sonnet-5.6', { openrouter: false })).toBe('auto');
    expect(daemonModelFor('gemini:gemini-4-neon', { openrouter: false, gemini: true })).toBe('gemini:gemini-4-neon');
    expect(daemonModelFor('gemini:gemini-4-neon', { openrouter: false, gemini: false })).toBe('auto');
  });
});
