/**
 * Go Live and Sunday Preview, renderer side: which files are web pages, the
 * event the status bar listens to, and the last dev-server address a
 * terminal printed (Terminal.tsx sends DEV_SERVER_EVENT).
 */
/** Fired with { id, url } when a shell prints a local server address, and url null when it exits. */
export const DEV_SERVER_EVENT = 'sunday:dev-server';

/** Fired with { running, url?, root? } when Go Live starts or stops. */
export const LIVE_CHANGED_EVENT = 'sunday:live-changed';

/** HTML pages open in Sunday Preview instead of running in a terminal. */
export function isWebPage(language: string | undefined, path: string): boolean {
  return language === 'html' || /\.html?$/i.test(path);
}

/** Dev servers by terminal id, newest last. */
const servers = new Map<string, string>();

export function noteDevServer(id: string, url: string | null): void {
  servers.delete(id);
  if (url) servers.set(id, url);
}

/**
 * The server at `url` stopped (Ctrl+C leaves the shell open, so its terminal
 * never says so): every terminal that printed it forgets it, and prints it
 * again if the server comes back.
 */
export function forgetDevServerUrl(url: string): void {
  for (const [id, u] of [...servers]) {
    if (u !== url) continue;
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(DEV_SERVER_EVENT, { detail: { id, url: null } }));
    else servers.delete(id);
  }
}

export function lastDevServerUrl(): string | null {
  const all = [...servers.values()];
  return all.length ? all[all.length - 1] : null;
}

if (typeof window !== 'undefined') {
  window.addEventListener(DEV_SERVER_EVENT, (e) => {
    const d = (e as CustomEvent<{ id: string; url: string | null }>).detail;
    if (d?.id) noteDevServer(d.id, d.url);
  });
}
