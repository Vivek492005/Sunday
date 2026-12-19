import { describe, expect, it } from 'vitest';
import { revealActiveTab, revealScrollLeft } from './tabReveal';

const view = { left: 100, right: 500 };

describe('revealScrollLeft', () => {
  it('leaves a fully visible tab alone', () => {
    expect(revealScrollLeft(40, view, { left: 120, right: 300 })).toBeNull();
    expect(revealScrollLeft(40, view, { left: 100, right: 500 })).toBeNull();
  });

  it('scrolls right just enough for a tab cut off on the right', () => {
    // The tab ends 60px past the view: scroll 60px further.
    expect(revealScrollLeft(40, view, { left: 450, right: 560 })).toBe(100);
  });

  it('scrolls left just enough for a tab cut off on the left', () => {
    expect(revealScrollLeft(200, view, { left: 70, right: 180 })).toBe(170);
  });

  it('never scrolls before the start of the strip', () => {
    expect(revealScrollLeft(10, view, { left: 20, right: 90 })).toBe(0);
  });

  it('lines a tab wider than the view up with the left edge', () => {
    expect(revealScrollLeft(0, view, { left: 150, right: 700 })).toBe(50);
  });
});

describe('revealActiveTab', () => {
  function strip(scrollLeft: number, item: { left: number; right: number } | null) {
    return {
      scrollLeft,
      getBoundingClientRect: () => view,
      querySelector: (sel: string) => (sel === '.sunday-tab.active' && item ? { getBoundingClientRect: () => item } : null),
    } as unknown as HTMLElement;
  }

  it('scrolls the strip to the active tab', () => {
    const s = strip(0, { left: 480, right: 540 });
    revealActiveTab(s);
    expect(s.scrollLeft).toBe(40);
  });

  it('does nothing with no strip or no active tab', () => {
    expect(() => revealActiveTab(null)).not.toThrow();
    const s = strip(25, null);
    revealActiveTab(s);
    expect(s.scrollLeft).toBe(25);
  });
});
