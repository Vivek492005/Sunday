/**
 * URL rules for Sunday Preview (electron/previewWindow.ts) and the status
 * bar's dev-server link. Pure, so the renderer and the main process share it.
 */

/** http(s) only: the preview never opens files, data: or javascript: URLs. */
export function isPreviewableUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** localhost, 127.x.x.x and [::1]: where a page under development lives. */
export function isLocalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return h === 'localhost' || h.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(h) || h === '[::1]' || h === '::1';
  } catch {
    return false;
  }
}

/**
 * Where a navigation inside the preview may go: anywhere local, or the same
 * origin as the page it started from. Everything else opens outside.
 */
export function previewMayNavigate(from: string, to: string): boolean {
  if (!isPreviewableUrl(to)) return false;
  if (isLocalUrl(to)) return true;
  try {
    return new URL(from).origin === new URL(to).origin;
  } catch {
    return false;
  }
}

/** The first local web address printed in some terminal output, if any. */
export function findLocalServerUrl(text: string): string | null {
  // Strip colour codes first: dev servers print the URL in colour.
  const plain = text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
  const m = plain.match(/https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?::\d{2,5})?(?:\/[^\s'"<>)\]]*)?/i);
  if (!m) return null;
  // 0.0.0.0 means "every address"; the page itself is at localhost.
  return m[0].replace(/\/\/0\.0\.0\.0/i, '//localhost').replace(/[.,;:]+$/, '');
}
