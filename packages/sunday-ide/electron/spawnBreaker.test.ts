import { describe, expect, it } from 'vitest';
import { SpawnBreaker } from './spawnBreaker.js';

describe('SpawnBreaker', () => {
  it('refuses a fourth start within a minute', () => {
    const b = new SpawnBreaker();
    for (let i = 0; i < 3; i++) {
      expect(b.allow('ts', 1000 + i)).toBe(true);
      b.record('ts', 1000 + i);
    }
    expect(b.allow('ts', 2000)).toBe(false);
    // Other servers are counted on their own.
    expect(b.allow('css', 2000)).toBe(true);
  });

  it('allows starts again once the old ones are a minute old', () => {
    const b = new SpawnBreaker();
    for (let i = 0; i < 3; i++) b.record('ts', 1000 + i);
    expect(b.allow('ts', 1000 + 60_000 + 5)).toBe(true);
  });

  it('does not count starts that Sunday stopped on purpose', () => {
    const b = new SpawnBreaker();
    for (let i = 0; i < 5; i++) {
      expect(b.allow('ts', 1000 + i)).toBe(true);
      const t = b.record('ts', 1000 + i);
      b.forgive('ts', t);
    }
    expect(b.allow('ts', 1010)).toBe(true);
  });

  it('still counts crashes between deliberate restarts', () => {
    const b = new SpawnBreaker();
    b.forgive('ts', b.record('ts', 1));
    b.record('ts', 2); // crashed
    b.record('ts', 3); // crashed
    b.record('ts', 4); // crashed
    expect(b.allow('ts', 5)).toBe(false);
  });
});
