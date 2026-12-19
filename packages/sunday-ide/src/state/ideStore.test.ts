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

  it('the same file spelled differently reuses its tab (Windows paths)', () => {
    const a = ideReducer(initialIdeState, { type: 'OPEN_FILE', path: 'E:\\ws\\f3-new.txt' });
    const b = ideReducer(a, { type: 'OPEN_FILE', path: 'e:/ws/f3-new.txt' });
    expect(b.openFiles.map((f) => f.path)).toEqual(['E:\\ws\\f3-new.txt']);
    expect(b.activePath).toBe('E:\\ws\\f3-new.txt');
    const active = ideReducer(b, { type: 'SET_ACTIVE', path: 'E:\\ws/f3-new.txt' });
    expect(active.activePath).toBe('E:\\ws\\f3-new.txt');
    const closed = ideReducer(b, { type: 'CLOSE_FILE', path: 'e:\\WS\\f3-new.txt' });
    expect(closed.openFiles).toHaveLength(0);
    expect(closed.activePath).toBeNull();
  });

  it('POSIX paths stay case-sensitive', () => {
    const a = ideReducer(initialIdeState, { type: 'OPEN_FILE', path: '/p/A.ts' });
    const b = ideReducer(a, { type: 'OPEN_FILE', path: '/p/a.ts' });
    expect(b.openFiles).toHaveLength(2);
  });

  it('background on an already-open tab changes nothing', () => {
    const two = ideReducer(withA, { type: 'OPEN_FILE', path: '/p/b.ts' });
    const s = ideReducer(two, { type: 'OPEN_FILE', path: '/p/a.ts', background: true });
    expect(s.activePath).toBe('/p/b.ts');
    expect(s.openFiles).toHaveLength(2);
  });
});
