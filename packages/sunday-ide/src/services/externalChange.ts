/**
 * What to do with an open file that changed on disk (a git checkout, a
 * formatter, the agent): reload it when it has no unsaved edits, keep the
 * user's version when it does. Pure, for the editor and its tests.
 */
export type ExternalChangeAction = 'reload' | 'keep-unsaved' | 'none';

export function decideReload(current: string, saved: string, disk: string): ExternalChangeAction {
  if (current !== saved) return 'keep-unsaved';
  return disk === current ? 'none' : 'reload';
}

/**
 * Saving would overwrite a version another program wrote after the file was
 * opened or last saved (null disk: deleted or unreadable, nothing to lose).
 */
export function saveConflict(mine: string, saved: string, disk: string | null): boolean {
  return disk !== null && disk !== saved && disk !== mine;
}

/** Same file? Case-insensitive with either slash on Windows-style paths. */
export function samePath(a: string, b: string): boolean {
  const win = /^[a-zA-Z]:[\\/]/.test(a) || /^[a-zA-Z]:[\\/]/.test(b);
  const norm = (p: string): string => {
    const s = p.replace(/[\\/]+/g, '/').replace(/\/$/, '');
    return win ? s.toLowerCase() : s;
  };
  return norm(a) === norm(b);
}
