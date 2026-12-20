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

describe('multi-root workspaces', () => {
  const open = ideReducer(initialIdeState, { type: 'SET_ROOT', folder: 'C:\\w\\app' });

  it('adds folders after the primary one, once each', () => {
    const a = ideReducer(open, { type: 'ADD_FOLDER', folder: 'C:\\w\\lib' });
    const b = ideReducer(a, { type: 'ADD_FOLDER', folder: 'c:/w/LIB' });
    expect(b.rootFolder).toBe('C:\\w\\app');
    expect(b.workspace.extraFolders).toEqual(['C:\\w\\lib']);
    expect(ideReducer(initialIdeState, { type: 'ADD_FOLDER', folder: '/x' }).rootFolder).toBe('/x');
  });

  it('removing the primary folder promotes the next one', () => {
    const two = ideReducer(ideReducer(open, { type: 'ADD_FOLDER', folder: 'C:\\w\\lib' }), { type: 'ADD_FOLDER', folder: 'C:\\w\\docs' });
    const r = ideReducer(two, { type: 'REMOVE_FOLDER', folder: 'C:\\w\\app' });
    expect([r.rootFolder, ...r.workspace.extraFolders]).toEqual(['C:\\w\\lib', 'C:\\w\\docs']);
    const r2 = ideReducer(r, { type: 'REMOVE_FOLDER', folder: 'c:/w/docs' });
    expect([r2.rootFolder, ...r2.workspace.extraFolders]).toEqual(['C:\\w\\lib']);
  });

  it('opening a workspace sets every folder; opening one folder ends the workspace', () => {
    const ws = ideReducer(open, { type: 'SET_WORKSPACE', file: 'C:\\w\\t.code-workspace', folders: ['C:\\w\\a', 'C:\\w\\b', 'c:/w/a'], names: { 'C:\\w\\b': 'B' } });
    expect(ws.rootFolder).toBe('C:\\w\\a');
    expect(ws.workspace).toEqual({ file: 'C:\\w\\t.code-workspace', extraFolders: ['C:\\w\\b'], names: { 'C:\\w\\b': 'B' } });
    const single = ideReducer(ws, { type: 'SET_ROOT', folder: 'C:\\other' });
    expect(single.workspace).toEqual({ file: null, extraFolders: [], names: {} });
  });
});
