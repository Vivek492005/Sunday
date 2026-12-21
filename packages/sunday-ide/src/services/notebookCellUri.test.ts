import { describe, expect, it } from 'vitest';
import { CELL_SCHEME, cellUriPath, notebookOfCell, ruffNameForCell } from './notebookCellUri';

describe('notebook cell URIs', () => {
  it('keeps the whole notebook path in one segment: spaces, drive letters, slashes and #', () => {
    for (const nb of ['C:\\Users\\me\\My Work\\analysis.ipynb', '/home/me/a b/#1.ipynb']) {
      const path = cellUriPath(nb, 'ab12cd34', 3);
      expect(path.split('/')).toHaveLength(3);
      expect(path.endsWith('/ab12cd34-3')).toBe(true);
      expect(notebookOfCell({ scheme: CELL_SCHEME, path })).toBe(nb);
    }
  });

  it('is null for files and other models', () => {
    expect(notebookOfCell({ scheme: 'file', path: '/tmp/x.py' })).toBeNull();
    expect(notebookOfCell({ scheme: CELL_SCHEME, path: '/' })).toBeNull();
    expect(notebookOfCell({ scheme: CELL_SCHEME, path: '/%E0%A4%A/x' })).toBeNull();
  });

  it('names a cell to Ruff as a .py file next to the notebook', () => {
    expect(ruffNameForCell('C:\\w\\Analysis.IPYNB')).toBe('C:\\w\\Analysis.py');
  });
});
