import { describe, expect, it } from 'vitest';
import { layoutGraph, laneColor, LANE_COLORS, messageBody } from './gitGraphLayout';

const c = (sha: string, ...parents: string[]) => ({ sha, parents });

describe('Git Graph lanes', () => {
  it('a straight history stays in one lane', () => {
    const rows = layoutGraph([c('c', 'b'), c('b', 'a'), c('a')]);
    expect(rows.map((r) => r.col)).toEqual([0, 0, 0]);
    expect(rows[0]).toEqual({ col: 0, through: [], into: [], out: [0], width: 1 });
    expect(rows[1]).toEqual({ col: 0, through: [], into: [0], out: [0], width: 1 });
    expect(rows[2]).toEqual({ col: 0, through: [], into: [0], out: [], width: 1 });
  });

  it('a merge opens a lane for its second parent, and the branches join again at their fork', () => {
    // m merges f (feature) into t (main); both come from a.
    const rows = layoutGraph([c('m', 't', 'f'), c('t', 'a'), c('f', 'a'), c('a')]);
    expect(rows[0]).toMatchObject({ col: 0, out: [0, 1], width: 2 });
    expect(rows[1]).toMatchObject({ col: 0, through: [1], into: [0], out: [0] });
    // f is in lane 1; its parent a is already awaited by lane 0, so f's line joins lane 0.
    expect(rows[2]).toMatchObject({ col: 1, through: [0], into: [1], out: [0] });
    expect(rows[3]).toMatchObject({ col: 0, through: [], into: [0], out: [] });
  });

  it('two branch tips with the same parent: both lines end at it', () => {
    const rows = layoutGraph([c('x', 'a'), c('y', 'a'), c('a')]);
    expect(rows[0].col).toBe(0);
    expect(rows[1]).toMatchObject({ col: 1, out: [0] });
    expect(rows[2]).toMatchObject({ col: 0, into: [0] });
  });

  it('a lane freed by a finished branch is used again, and unused lanes on the right are dropped', () => {
    // Two separate histories (an orphan branch): the second starts in the free lane 0.
    const rows = layoutGraph([c('b', 'a'), c('a'), c('z', 'y'), c('y')]);
    expect(rows.map((r) => r.col)).toEqual([0, 0, 0, 0]);
    expect(rows.every((r) => r.width === 1)).toBe(true);
  });

  it('a parent never listed (the page ends) keeps its lane open to the bottom', () => {
    const rows = layoutGraph([c('m', 't', 'f'), c('t', 'old')]);
    expect(rows[1]).toMatchObject({ col: 0, through: [1], out: [0] });
  });

  it('lane colours repeat in order', () => {
    expect(laneColor(0)).toBe(LANE_COLORS[0]);
    expect(laneColor(LANE_COLORS.length + 2)).toBe(LANE_COLORS[2]);
  });
});

describe('messageBody', () => {
  it('drops the subject line the row already shows', () => {
    expect(messageBody('Edit the timeline file')).toBe('');
    expect(messageBody('Fix the cart\n\nThe total ignored discounts.\nSee #12.\n')).toBe('The total ignored discounts.\nSee #12.');
    expect(messageBody('Subject\nbody right after')).toBe('body right after');
    expect(messageBody('Subject\n\n  \n')).toBe('');
  });
});
