/**
 * A notebook cell's editor model lives at sunday-cell:/<notebook path>/<cell>,
 * so no language server takes it for a file on disk, while Python formatting
 * can still find the notebook's folder (for its Ruff settings).
 */
export const CELL_SCHEME = 'sunday-cell';

/** The path part of a cell's model URI. */
export function cellUriPath(notebookPath: string, cellId: string, generation: number): string {
  return `/${encodeURIComponent(notebookPath)}/${cellId}-${generation}`;
}

/** The notebook a cell model belongs to, from its URI's scheme and path; null for other models. */
export function notebookOfCell(uri: { scheme: string; path: string }): string | null {
  if (uri.scheme !== CELL_SCHEME) return null;
  const first = uri.path.split('/')[1];
  if (!first) return null;
  try {
    return decodeURIComponent(first);
  } catch {
    return null;
  }
}

/** The file name Ruff is told for a cell: the notebook's, as a .py file, so its folder's settings apply. */
export function ruffNameForCell(notebookPath: string): string {
  return notebookPath.replace(/\.ipynb$/i, '.py');
}
