import { describe, expect, it } from 'vitest';
import { hostOf, portOf } from './LiveStatus';

describe('LiveStatus labels', () => {
  it('shows the port Go Live listens on', () => {
    expect(portOf('http://127.0.0.1:5500/')).toBe('5500');
    expect(portOf(undefined)).toBe('');
    expect(portOf('not a url')).toBe('');
  });

  it('shows a dev server as host:port', () => {
    expect(hostOf('http://localhost:5173/')).toBe('localhost:5173');
    expect(hostOf('nonsense')).toBe('nonsense');
  });
});

describe('dropping a dev server that stopped', () => {
  it('one failed check is not enough; a success starts over', async () => {
    const { nextMisses, DEV_SERVER_MISSES } = await import('./LiveStatus');
    let m = nextMisses(0, false);
    expect(m).toBeLessThan(DEV_SERVER_MISSES);
    m = nextMisses(m, true);
    expect(m).toBe(0);
    m = nextMisses(nextMisses(m, false), false);
    expect(m).toBeGreaterThanOrEqual(DEV_SERVER_MISSES);
  });

  it('forgetting an address removes it from every terminal that printed it, and only it', async () => {
    const live = await import('../services/liveService');
    live.noteDevServer('t1', 'http://localhost:5173/');
    live.noteDevServer('t2', 'http://localhost:3000/');
    live.noteDevServer('t3', 'http://localhost:5173/');
    live.forgetDevServerUrl('http://localhost:5173/');
    expect(live.lastDevServerUrl()).toBe('http://localhost:3000/');
    live.forgetDevServerUrl('http://localhost:3000/');
    expect(live.lastDevServerUrl()).toBeNull();
  });
});
