import { describe, it, expect } from 'vitest';
import { moveText, rowZone, squadFraction } from './leagueText';

describe('moveText', () => {
  it('names both zones, one zone, or why no one moves', () => {
    expect(moveText({ moveUp: 3, moveDown: 3 })).toBe('When the week ends, the top 3 move up and the bottom 3 move down.');
    expect(moveText({ moveUp: 3, moveDown: 0 })).toBe('When the week ends, the top 3 move up.');
    expect(moveText({ moveUp: 0, moveDown: 3 })).toBe('When the week ends, the bottom 3 move down.');
    expect(moveText({ moveUp: 0, moveDown: 0 })).toBe('Fewer than 6 people in this group, so no one moves this week.');
  });
});

describe('rowZone', () => {
  it('marks the top and bottom rows, never the same row twice', () => {
    const zones = Array.from({ length: 8 }, (_, i) => rowZone(i, 8, 3, 3));
    expect(zones).toEqual(['up', 'up', 'up', '', '', 'down', 'down', 'down']);
    // A group too small to move marks nothing.
    expect(Array.from({ length: 4 }, (_, i) => rowZone(i, 4, 0, 0))).toEqual(['', '', '', '']);
    // Bronze: nobody moves down.
    expect(rowZone(5, 6, 3, 0)).toBe('');
  });
});

describe('squadFraction', () => {
  it('is capped at 1 and safe for an empty goal', () => {
    expect(squadFraction({ weekXp: 150, goal: 600 })).toBe(0.25);
    expect(squadFraction({ weekXp: 900, goal: 600 })).toBe(1);
    expect(squadFraction({ weekXp: 5, goal: 0 })).toBe(0);
  });
});
