import { describe, expect, it } from 'vitest';
import { KEY_ROWS, accountLine, connectedLine, keyRowMode, keyRowModeFor } from './modelKeysView';
import { PAID_OPENROUTER_MODELS } from '../../services/agentModels';

describe('keyRowModeFor', () => {
  const status = { openrouter: { set: true, source: 'saved' as const }, gemini: { set: false, source: null }, secureStorage: true };
  it('says Checking until the status has loaded, never an empty key box', () => {
    expect(keyRowModeFor(null, 'openrouter')).toBe('checking');
    expect(keyRowModeFor('error', 'gemini')).toBe('unreadable');
    expect(keyRowModeFor(status, 'openrouter')).toBe('saved');
    expect(keyRowModeFor(status, 'gemini')).toBe('enter');
    expect(keyRowModeFor({ ...status, secureStorage: false }, 'gemini')).toBe('unavailable');
  });
});

describe('keyRowMode', () => {
  it('a key from the environment wins and cannot be edited here', () => {
    expect(keyRowMode({ set: true, source: 'environment' }, true)).toBe('environment');
    expect(keyRowMode({ set: true, source: 'environment' }, false)).toBe('environment');
  });

  it('a saved key can be removed; no key can be entered when the store works', () => {
    expect(keyRowMode({ set: true, source: 'saved' }, true)).toBe('saved');
    expect(keyRowMode({ set: false, source: null }, true)).toBe('enter');
    expect(keyRowMode(undefined, true)).toBe('enter');
  });

  it('without a secure store a key cannot be saved', () => {
    expect(keyRowMode({ set: false, source: null }, false)).toBe('unavailable');
  });
});

describe('KEY_ROWS', () => {
  it('one row per provider, with its environment variable and an https link to get a key', () => {
    expect(KEY_ROWS.map((r) => [r.provider, r.env])).toEqual([
      ['openrouter', 'OPENROUTER_API_KEY'],
      ['gemini', 'GEMINI_API_KEY'],
    ]);
    expect(KEY_ROWS.every((r) => r.getKeyUrl.startsWith('https://'))).toBe(true);
  });

  it('Gemini gets the guided Connect step, opening Google AI Studio\'s key page; OpenRouter keeps the plain box', () => {
    const gemini = KEY_ROWS.find((r) => r.provider === 'gemini');
    expect(gemini?.guided).toBe(true);
    expect(gemini?.getKeyUrl).toBe('https://aistudio.google.com/apikey');
    expect(KEY_ROWS.find((r) => r.provider === 'openrouter')?.guided).toBeFalsy();
  });

  it('the OpenRouter hint counts the paid models the pickers really add', () => {
    const hint = KEY_ROWS.find((r) => r.provider === 'openrouter')!.hint;
    expect(hint).toContain(`Adds ${PAID_OPENROUTER_MODELS.length} paid models`);
    expect(hint).toContain('NVIDIA');
  });
});

describe('connectedLine', () => {
  it('says how many Gemini models the key brought, in the right number', () => {
    expect(connectedLine(2)).toBe('Connected. 2 Gemini models are now in the model pickers.');
    expect(connectedLine(1)).toBe('Connected. 1 Gemini model is now in the model pickers.');
  });
});

describe('accountLine', () => {
  it('says what the Sunday account gives', () => {
    expect(accountLine(null)).toMatch(/Checking/);
    expect(accountLine({ signedIn: true, signInAvailable: true })).toMatch(/free models/);
    expect(accountLine({ signedIn: false, signInAvailable: true })).toMatch(/Sign in with Google/);
    expect(accountLine({ signedIn: false, signInAvailable: false })).toMatch(/no Sunday sign-in/);
  });
});
