/**
 * Files whose page needs a dev server to show: an HTML page or a component
 * (React, Vue, Svelte, Astro). Served as they are (Go Live), a project's
 * compiled pages show nothing, so the Run button offers its dev server.
 */
export function needsDevServer(filePath: string): boolean {
  return /\.(html?|jsx|tsx|vue|svelte|astro)$/i.test(filePath);
}

/** Is `file` inside folder `dir`? Windows-style paths: either slash, any case. */
export function isInsideDir(file: string, dir: string): boolean {
  const win = /^[a-zA-Z]:[\\/]/.test(file) || /^[a-zA-Z]:[\\/]/.test(dir);
  const norm = (p: string): string => {
    const s = p.replace(/[\\/]+/g, '/').replace(/\/$/, '');
    return win ? s.toLowerCase() : s;
  };
  const f = norm(file);
  const d = norm(dir);
  return d !== '' && f.startsWith(d + '/');
}

/**
 * The dev-server project to show for `filePath` while its own lookup is still
 * running: the last project found, when the file sits inside that project's
 * folder. Switching between a project's pages then keeps "Run Dev Server"
 * steady instead of flashing "Go Live" for a moment (which also shifted the
 * tab strip); the lookup corrects it when it answers.
 */
export function provisionalProject<T extends { dir: string }>(last: T | null, filePath: string): T | null {
  if (!last || !needsDevServer(filePath)) return null;
  return isInsideDir(filePath, last.dir) ? last : null;
}
