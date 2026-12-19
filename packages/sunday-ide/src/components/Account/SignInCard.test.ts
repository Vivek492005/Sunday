import { describe, expect, it } from 'vitest';
import { needsSignIn } from './SignInCard';

describe('needsSignIn', () => {
  it('shows only when the agent cannot answer yet', () => {
    expect(needsSignIn(null)).toBe(false);
    expect(needsSignIn({ signedIn: false, ownKey: false, signInAvailable: true })).toBe(true);
    expect(needsSignIn({ signedIn: true, ownKey: false, signInAvailable: true })).toBe(false);
    expect(needsSignIn({ signedIn: false, ownKey: true, signInAvailable: false })).toBe(false);
  });
});
