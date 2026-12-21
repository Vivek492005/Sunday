import { describe, expect, it } from 'vitest';
import { displayPath, folderLabel, mergeLists, mergeReplaceResults, outermostFolders, rootOf, workspaceFilePicks, workspaceFolders } from './workspaceRoots';

describe('workspace folders', () => {
  it('lists the primary folder first, nothing without one', () => {
    expect(workspaceFolders('C:\\w\\app', ['C:\\w\\lib'])).toEqual(['C:\\w\\app', 'C:\\w\\lib']);
    expect(workspaceFolders(null, ['C:\\w\\lib'])).toEqual([]);
  });

  it('finds the folder of a path: the longest that holds it, not a name prefix', () => {
    const roots = ['C:\\w\\app', 'C:\\w\\app\\packages\\ui', 'C:\\w\\lib'];
    expect(rootOf(roots, 'c:/w/app/src/a.ts')).toBe('C:\\w\\app');
    expect(rootOf(roots, 'C:\\w\\app\\packages\\ui\\b.ts')).toBe('C:\\w\\app\\packages\\ui');
    expect(rootOf(roots, 'C:\\w\\library\\c.ts')).toBeNull();
    expect(rootOf(roots, 'C:\\w\\lib')).toBe('C:\\w\\lib');
  });

  it('names a folder from the workspace file, else from its path', () => {
    expect(folderLabel('/w/lib', { '/w/lib': 'Library' })).toBe('Library');
    expect(folderLabel('C:\\w\\app\\')).toBe('app');
  });

  it('shows paths relative to their folder, with the folder first when there are several', () => {
    expect(displayPath(['C:\\w\\app'], {}, 'C:\\w\\app\\src\\a.ts')).toBe('src/a.ts');
    const two = ['C:\\w\\app', '/w/lib'];
    expect(displayPath(two, { '/w/lib': 'Library' }, '/w/lib/x/y.ts')).toBe('Library/x/y.ts');
    expect(displayPath(two, {}, 'C:\\w\\app\\README.md')).toBe('app/README.md');
    expect(displayPath(two, {}, 'D:\\elsewhere\\z.ts')).toBe('D:/elsewhere/z.ts');
  });

  it('searches a folder inside another one only once, through the outer one', () => {
    expect(outermostFolders(['C:\\w\\app\\packages\\ui', 'c:/w/app', '/w/lib', '/w/library'])).toEqual(['c:/w/app', '/w/lib', '/w/library']);
  });

  it('adds up the Replace reports of several folders', () => {
    const a = { files: [{ path: '/a/x', count: 2 }], total: 2, failed: [], open: ['/a/y'] };
    const b = { files: [{ path: '/b/z', count: 1 }], total: 1, failed: [{ path: '/b/w', error: 'EPERM' }], open: [] };
    expect(mergeReplaceResults([a, b])).toEqual({
      files: [{ path: '/a/x', count: 2 }, { path: '/b/z', count: 1 }],
      total: 3,
      failed: [{ path: '/b/w', error: 'EPERM' }],
      open: ['/a/y'],
    });
  });

  it('merges per-folder results in folder order, capped', () => {
    expect(mergeLists([[1, 2], [3, 4, 5]], 4)).toEqual([1, 2, 3, 4]);
    expect(mergeLists([[], [1]], 10)).toEqual([1]);
  });

  it('labels Ctrl+P items by folder only when there are several', () => {
    expect(workspaceFilePicks([{ root: '/w/app', files: ['/w/app/src/a.ts'] }])).toEqual([{ id: '/w/app/src/a.ts', label: 'a.ts', detail: 'src' }]);
    expect(
      workspaceFilePicks(
        [
          { root: '/w/app', files: ['/w/app/a.ts'] },
          { root: '/w/lib', files: ['/w/lib/src/b.ts'] },
        ],
        { '/w/lib': 'Library' },
      ),
    ).toEqual([
      { id: '/w/app/a.ts', label: 'a.ts', detail: 'app' },
      { id: '/w/lib/src/b.ts', label: 'b.ts', detail: 'Library/src' },
    ]);
  });
});
