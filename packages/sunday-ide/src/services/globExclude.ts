/**
 * files.exclude: globs (comma or newline separated) matched against paths
 * relative to the open folder, with "/" separators. Supports *, **, ? and
 * {a,b}, like VS Code. Case is ignored (Windows and macOS file systems).
 */
const esc = (s: string): string => s.replace(/[.+^$()|[\]\\]/g, '\\$&');

export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = glob.indexOf('}', i);
      if (end > i) {
        re += `(?:${glob.slice(i + 1, end).split(',').map((p) => esc(p.trim())).join('|')})`;
        i = end;
      } else re += '\\{';
    } else re += esc(c);
  }
  return new RegExp(`^${re}$`, 'i');
}

export function parseExcludes(text: string | undefined): RegExp[] {
  if (!text) return [];
  return text
    .split(/[,\n]/)
    .map((g) => g.trim().replace(/\\/g, '/').replace(/\/+$/, ''))
    .filter((g) => g.length > 0)
    .map(globToRegExp);
}

/** True when a path inside the folder matches one of the globs. */
export function isExcluded(root: string, fullPath: string, globs: RegExp[]): boolean {
  if (globs.length === 0) return false;
  const r = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const p = fullPath.replace(/\\/g, '/');
  const rel = p.toLowerCase().startsWith(`${r.toLowerCase()}/`) ? p.slice(r.length + 1) : p;
  return globs.some((g) => g.test(rel));
}
