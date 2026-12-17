import { describe, expect, it } from 'vitest';
import { createHostedTokenSync } from './hostedToken.js';

function harness(initial?: { token: string; provider: string }) {
  let current = initial;
  const sent: Array<string | null> = [];
  const logs: string[] = [];
  let failNext = false;
  const sync = createHostedTokenSync({
    getToken: async () => current,
    configure: async (token) => {
      if (failNext) {
        failNext = false;
        throw new Error('daemon not ready');
      }
      sent.push(token);
    },
    log: (m) => logs.push(m),
  });
  return {
    sync,
    sent,
    logs,
    signIn: (token: string) => (current = { token, provider: 'github' }),
    signOut: () => (current = undefined),
    failNextConfigure: () => (failNext = true),
  };
}

describe('hosted token sync', () => {
  it('sends the token on sign-in and removes it from the daemon on sign-out', async () => {
    const h = harness();
    await h.sync.sync();
    expect(h.sent).toEqual([]); // never signed in: the daemon is not touched
    h.signIn('tok-1');
    await h.sync.sync();
    h.signOut();
    await h.sync.sync();
    expect(h.sent).toEqual(['tok-1', null]);
  });

  it('does not resend an unchanged token, but sends a new one', async () => {
    const h = harness({ token: 'tok-1', provider: 'github' });
    await h.sync.sync();
    await h.sync.sync();
    h.signIn('tok-2');
    await h.sync.sync();
    expect(h.sent).toEqual(['tok-1', 'tok-2']);
  });

  it('resends after the daemon restarts', async () => {
    const h = harness({ token: 'tok-1', provider: 'github' });
    await h.sync.sync();
    h.sync.daemonRestarted();
    await h.sync.sync();
    expect(h.sent).toEqual(['tok-1', 'tok-1']);
  });

  it('a failed configure is retried by the next sync and never throws', async () => {
    const h = harness({ token: 'tok-1', provider: 'github' });
    await h.sync.sync();
    h.signOut();
    h.failNextConfigure();
    await expect(h.sync.sync()).resolves.toBeUndefined();
    expect(h.logs.at(-1)).toMatch(/not configured: daemon not ready/);
    await h.sync.sync();
    expect(h.sent).toEqual(['tok-1', null]);
  });

  it('queued syncs finish in order', async () => {
    const h = harness();
    h.signIn('tok-1');
    const a = h.sync.sync();
    h.signOut();
    const b = h.sync.sync();
    await Promise.all([a, b]);
    // The first run already sees the signed-out state, so nothing is left behind.
    expect(h.sent.at(-1) ?? null).toBeNull();
  });
});
