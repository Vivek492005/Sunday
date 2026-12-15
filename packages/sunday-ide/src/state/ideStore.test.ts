import { describe, expect, it } from 'vitest';
import { ideReducer, initialIdeState } from './ideStore';

describe('OPEN_FILE', () => {
  const withA = ideReducer(initialIdeState, { type: 'OPEN_FILE', path: '/p/a.ts' });

  it('opens and activates a tab by default', () => {
    expect(withA.activePath).toBe('/p/a.ts');
    expect(withA.openFiles.map((f) => f.path)).toEqual(['/p/a.ts']);
  });

  it('background adds the tab but keeps the current one active', () => {
    const s = ideReducer(withA, { type: 'OPEN_FILE', path: '/p/b.ts', background: true });
    expect(s.openFiles.map((f) => f.path)).toEqual(['/p/a.ts', '/p/b.ts']);
    expect(s.activePath).toBe('/p/a.ts');
  });

  it('background with no active tab activates the new one', () => {
    const s = ideReducer(initialIdeState, { type: 'OPEN_FILE', path: '/p/b.ts', background: true });
    expect(s.activePath).toBe('/p/b.ts');
  });

  it('background on an already-open tab changes nothing', () => {
    const two = ideReducer(withA, { type: 'OPEN_FILE', path: '/p/b.ts' });
    const s = ideReducer(two, { type: 'OPEN_FILE', path: '/p/a.ts', background: true });
    expect(s.activePath).toBe('/p/b.ts');
    expect(s.openFiles).toHaveLength(2);
  });
});
