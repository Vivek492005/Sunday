import { describe, expect, it } from 'vitest';
import {
  bootstrapMeanCI,
  mcnemarExact,
  pairedComparison,
  seededRandom,
  taskBootstrapCI,
  wilson,
  type TaskOutcomes,
} from '../stats.js';

const outcomes = (rows: Record<string, boolean[]>): TaskOutcomes => new Map(Object.entries(rows));

describe('wilson', () => {
  it('matches published values', () => {
    // Closed-form Wilson values: 0/10 → [0, 0.2775], 5/10 → [0.2366, 0.7634].
    const a = wilson(0, 10);
    expect(a.low).toBe(0);
    expect(a.high).toBeCloseTo(0.2775, 4);
    const b = wilson(5, 10);
    expect(b.low).toBeCloseTo(0.2366, 4);
    expect(b.high).toBeCloseTo(0.7634, 4);
    expect(wilson(10, 10).high).toBeCloseTo(1, 12);
  });
  it('rejects impossible counts and handles n = 0', () => {
    expect(() => wilson(11, 10)).toThrow();
    expect(wilson(0, 0)).toEqual({ low: 0, high: 1 });
  });
});

describe('mcnemarExact', () => {
  it('is the two-sided exact sign test on discordant pairs', () => {
    expect(mcnemarExact(0, 6)).toBeCloseTo(2 / 64, 10);
    expect(mcnemarExact(1, 9)).toBeCloseTo((2 * 11) / 1024, 10);
    expect(mcnemarExact(5, 5)).toBe(1);
    expect(mcnemarExact(0, 0)).toBe(1);
  });
  it('stays finite for large counts', () => {
    const p = mcnemarExact(400, 600);
    expect(p).toBeGreaterThan(0);
    expect(p).toBeLessThan(1e-9);
  });
});

describe('bootstrap', () => {
  it('is reproducible for a given seed', () => {
    const v = [0, 1, 1, 0, 1, 1, 1, 0];
    expect(bootstrapMeanCI(v, { seed: 7 })).toEqual(bootstrapMeanCI(v, { seed: 7 }));
    expect(seededRandom(3)()).toBe(seededRandom(3)());
  });
  it('contains the sample mean', () => {
    const v = [0, 1, 1, 0, 1, 1, 1, 0, 1, 1];
    const ci = bootstrapMeanCI(v, { seed: 1 });
    expect(ci.low).toBeLessThan(0.7);
    expect(ci.high).toBeGreaterThan(0.7);
  });
  it('does not treat repeats as independent tasks', () => {
    // 10 tasks × 5 identical repeats: really 10 data points, not 50.
    const rows: Record<string, boolean[]> = {};
    for (let i = 0; i < 10; i++) rows[`t${i}`] = Array(5).fill(i < 6);
    const clustered = taskBootstrapCI(outcomes(rows));
    const pooled = wilson(30, 50);
    expect(clustered.high - clustered.low).toBeGreaterThan(pooled.high - pooled.low);
  });
});

describe('pairedComparison', () => {
  it('finds a real difference and reports it as significant', () => {
    const a: Record<string, boolean[]> = {};
    const b: Record<string, boolean[]> = {};
    for (let i = 0; i < 20; i++) {
      a[`t${i}`] = [true, true, true];
      b[`t${i}`] = [i < 6, i < 6, i < 6];
    }
    const c = pairedComparison(outcomes(a), outcomes(b));
    expect(c.tasks).toBe(20);
    expect(c.diff).toBeCloseTo(0.7, 10);
    expect(c.ci.low).toBeGreaterThan(0);
    expect(c.significant).toBe(true);
    expect(c.onlyA).toBe(14);
    expect(c.onlyB).toBe(0);
    expect(c.mcnemarP).toBeLessThan(0.001);
  });
  it('does not call a tie significant', () => {
    const rows: Record<string, boolean[]> = {};
    for (let i = 0; i < 20; i++) rows[`t${i}`] = [i % 2 === 0];
    const c = pairedComparison(outcomes(rows), outcomes(rows));
    expect(c.diff).toBe(0);
    expect(c.significant).toBe(false);
  });
  it('compares only tasks both profiles ran', () => {
    const c = pairedComparison(outcomes({ x: [true], y: [true] }), outcomes({ x: [false] }));
    expect(c.tasks).toBe(1);
    expect(c.diff).toBe(1);
  });
});
