/**
 * Is a dev server still up? The status bar offers "Preview localhost:5173"
 * once a terminal prints that address, and must drop the offer when the
 * server stops (Ctrl+C leaves the shell running, so the terminal itself never
 * says so). Only local addresses are tried, and only a TCP connect is made:
 * nothing is sent.
 */
import net from 'node:net';

/** host and port of a local http(s) address, or null for anything else. */
export function loopbackTarget(url: string): { host: string; port: number } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(host)) return null;
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  // 0.0.0.0 listens everywhere; connect to it on this machine.
  return { host: host === '0.0.0.0' ? '127.0.0.1' : host, port };
}

/** true when something accepts a connection there within `ms`. */
export function canConnect(host: string, port: number, ms = 800): Promise<boolean> {
  return new Promise((resolve) => {
    // "localhost" may be ::1 or 127.0.0.1 (Vite binds one of them): try both families.
    const sock = net.connect({ host, port, autoSelectFamily: true });
    const done = (ok: boolean) => {
      sock.removeAllListeners();
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(ms, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

/** Whether the dev server at `url` still answers; false for addresses that are not local. */
export async function devServerUp(url: string, ms = 800): Promise<boolean> {
  const t = loopbackTarget(url);
  return t ? canConnect(t.host, t.port, ms) : false;
}
