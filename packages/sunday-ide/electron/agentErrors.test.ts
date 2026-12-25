import { describe, expect, it } from 'vitest';
import { agentErrorView } from './agentErrors.js';

const installed = { packaged: true };

describe('agentErrorView', () => {
  it('turns the gateway sign-in error into a Sign in step, never an environment variable', () => {
    const v = agentErrorView(
      "Sunday sign-in required: run the 'Sunday: Sign In' command (or set SUNDAY_API_TOKEN) to use the free AI tier.",
      installed,
    );
    expect(v.kind).toBe('sign-in');
    expect(v.text).toContain('Sign in');
    expect(v.text).not.toMatch(/SUNDAY_|API_KEY|pnpm|env/i);
  });

  it('explains the daily quota without asking for a key', () => {
    const v = agentErrorView('Daily free AI quota exhausted (200/day). Try again tomorrow or set OPENROUTER_API_KEY for unlimited BYOK.', installed);
    expect(v.kind).toBe('quota');
    expect(v.text).not.toMatch(/OPENROUTER|API_KEY/);
  });

  it('separates no internet from a stopped agent service', () => {
    expect(agentErrorView('Sunday AI is unreachable. Check your internet connection, or set SUNDAY_API_URL to a self-hosted gateway.', installed).kind).toBe('offline');
    expect(agentErrorView('daemon exited (code 1)', installed).kind).toBe('daemon');
    expect(agentErrorView('connect ECONNREFUSED 127.0.0.1:7777', installed).kind).toBe('daemon');
  });

  it('says to start Ollama when a local-only chat cannot reach it, not to restart Sunday', () => {
    for (const raw of [
      "local-only request cannot be served: no ollama provider in the routing candidates for 'ollama:x'",
      'ollama: connect ECONNREFUSED 127.0.0.1:11434',
    ]) {
      const v = agentErrorView(raw, installed);
      expect(v.kind).toBe('local');
      expect(v.text).toContain('ollama serve');
    }
  });

  it('blames Ollama, not the internet, when a local model cannot be reached', () => {
    for (const raw of ['Sunday AI is unreachable. Check your internet connection.', 'connect ECONNREFUSED 127.0.0.1:11434', 'fetch failed']) {
      const v = agentErrorView(raw, { ...installed, local: true });
      expect(v.kind).toBe('local');
      expect(v.text).toContain('ollama serve');
      expect(v.text).not.toMatch(/internet/i);
    }
    // The same words for a cloud model still mean the network.
    expect(agentErrorView('Sunday AI is unreachable. Check your internet connection.', installed).kind).toBe('offline');
    // A stopped agent service is still that, even for a local model.
    expect(agentErrorView('daemon exited (code 1)', { ...installed, local: true }).kind).toBe('daemon');
  });

  it('gives build steps only in a source checkout', () => {
    expect(agentErrorView('daemon exited', installed).text).not.toContain('pnpm');
    expect(agentErrorView('daemon exited', { packaged: false }).text).toContain('pnpm --filter @sunday/sundayd build');
  });

  it('points to Recommended model when the chosen model is not served', () => {
    for (const raw of [
      "Sunday AI request failed (HTTP 403). model 'qwen-2.5-coder-32b' is not enabled on this gateway",
      'OpenRouter error 404: No endpoints found that support tool use',
      'model_not_allowed',
    ]) {
      const v = agentErrorView(raw, installed);
      expect(v.kind).toBe('model');
      expect(v.text).toContain('Recommended model');
    }
  });

  it('keeps budget, timeout and unknown errors readable', () => {
    expect(agentErrorView('budget paused at 50 requests', installed)).toEqual({ kind: 'budget', text: '⏸ budget paused at 50 requests' });
    expect(agentErrorView('turn timed out after 5 minutes', installed).kind).toBe('timeout');
    expect(agentErrorView('model said no', installed)).toEqual({ kind: 'other', text: 'The agent stopped: model said no' });
  });
});
