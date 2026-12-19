import { describe, expect, it } from 'vitest';
import { clampSize, dragSize, readSize } from './layoutSizes';

describe('layout sizes', () => {
  it('keeps a size between its limits', () => {
    expect(clampSize(50, 170, 900)).toBe(170);
    expect(clampSize(1200, 170, 900)).toBe(900);
    expect(clampSize(300.4, 170, 900)).toBe(300);
    // A window smaller than the minimum still gets the minimum.
    expect(clampSize(400, 170, 120)).toBe(170);
  });

  it('reads a saved size, else the default', () => {
    const store = (v: string | null) => ({ getItem: () => v });
    expect(readSize(store('350'), 'k', 284, 170)).toBe(350);
    expect(readSize(store(null), 'k', 284, 170)).toBe(284);
    expect(readSize(store('abc'), 'k', 284, 170)).toBe(284);
    expect(readSize(store('20'), 'k', 284, 170)).toBe(284);
    expect(readSize(undefined, 'k', 284, 170)).toBe(284);
  });

  it('grows the sidebar to the right and the panel upward', () => {
    expect(dragSize(284, 300, 380, 'forward')).toBe(364);
    expect(dragSize(280, 600, 520, 'backward')).toBe(360);
  });
});
