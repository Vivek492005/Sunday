/**
 * Extension listings as VS Code shows them: icon, publisher, verified mark,
 * downloads and rating. Pure helpers, unit tested; main.ts does the I/O.
 *
 * Open VSX gives the icon as files.icon (there is no iconUrl field, which is
 * why no icon ever showed before). The page's content policy allows only
 * 'self' and data: images, so icons reach the renderer as data: URLs, read by
 * the main process from open-vsx.org or from the installed extension.
 */
import path from 'node:path';

export interface OpenVsxExtension {
  id: string; // namespace.name
  namespace: string;
  name: string;
  displayName: string;
  description: string;
  version: string;
  downloadUrl: string;
  iconUrl: string | null;
  /** The publisher is verified on Open VSX. */
  verified?: boolean;
  downloadCount?: number | null;
  averageRating?: number | null;
  reviewCount?: number | null;
  deprecated?: boolean;
}

export interface InstalledExtension extends OpenVsxExtension {
  enabled: boolean;
  installedAt: string;
  /** Its icon as a data: URL, read from its own folder when listed (not saved). */
  iconData?: string | null;
}

interface RawOpenVsxHit {
  namespace?: unknown;
  name?: unknown;
  displayName?: unknown;
  description?: unknown;
  version?: unknown;
  files?: { download?: unknown; icon?: unknown };
  iconUrl?: unknown;
  verified?: unknown;
  downloadCount?: unknown;
  averageRating?: unknown;
  reviewCount?: unknown;
  deprecated?: unknown;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** Only icons served by Open VSX itself are fetched. */
export function isOpenVsxIconUrl(url: unknown): url is string {
  if (typeof url !== 'string' || url.length > 600) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'open-vsx.org' && u.pathname.startsWith('/api/') && !u.username && !u.password;
  } catch {
    return false;
  }
}

export function parseOpenVsxSearch(json: unknown): OpenVsxExtension[] {
  const root = (json ?? {}) as { extensions?: RawOpenVsxHit[] };
  const hits = Array.isArray(root.extensions) ? root.extensions : [];
  return hits
    .filter((h) => h && typeof h.namespace === 'string' && typeof h.name === 'string')
    .map((h) => {
      const namespace = h.namespace as string;
      const name = h.name as string;
      const version = str(h.version) ?? 'latest';
      const icon = str(h.files?.icon) ?? str(h.iconUrl);
      return {
        id: `${namespace}.${name}`,
        namespace,
        name,
        displayName: str(h.displayName) ?? name,
        description: typeof h.description === 'string' ? h.description : '',
        version,
        downloadUrl:
          str(h.files?.download) ?? `https://open-vsx.org/api/${namespace}/${name}/${version}/file/${namespace}.${name}-${version}.vsix`,
        iconUrl: isOpenVsxIconUrl(icon) ? icon : null,
        verified: h.verified === true,
        downloadCount: num(h.downloadCount),
        averageRating: num(h.averageRating),
        reviewCount: num(h.reviewCount),
        deprecated: h.deprecated === true,
      };
    });
}

/** The Open VSX search address: a query, or the most downloaded when there is none. */
export function openVsxSearchUrl(query: string, size = 24): string {
  const q = query.trim();
  const base = `https://open-vsx.org/api/-/search?size=${size}&includeAllVersions=false`;
  return q ? `${base}&query=${encodeURIComponent(q)}` : `${base}&sortBy=downloadCount&sortOrder=desc`;
}

export const MAX_ICON_BYTES = 512 * 1024;
const IMAGE_TYPES: Record<string, string> = {
  'image/png': 'image/png',
  'image/jpeg': 'image/jpeg',
  'image/jpg': 'image/jpeg',
  'image/gif': 'image/gif',
  'image/webp': 'image/webp',
  'image/svg+xml': 'image/svg+xml',
};
const EXT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

const startsWith = (bytes: Uint8Array, sig: number[], at = 0): boolean =>
  bytes.byteLength >= at + sig.length && sig.every((b, i) => bytes[at + i] === b);
const ascii = (text: string): number[] => [...text].map((c) => c.charCodeAt(0));

/**
 * The image type the bytes themselves show, or null. Open VSX serves icons
 * from its CDN as application/octet-stream, so the header alone cannot be
 * trusted to say what they are.
 */
export function sniffImageType(bytes: Uint8Array): string | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))) return 'image/gif';
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return 'image/webp';
  const head = Buffer.from(bytes.subarray(0, 512)).toString('latin1').replace(/^\uFEFF|^\xEF\xBB\xBF/, '').trimStart().toLowerCase();
  if (head.startsWith('<svg') && /^<svg[\s>]/.test(head)) return 'image/svg+xml';
  if (/^(<\?xml|<!--|<!doctype svg)/.test(head) && /<svg[\s>]/.test(head)) return 'image/svg+xml';
  return null;
}

/**
 * An image as a data: URL, or null when it is not an image Sunday shows or is
 * too big. The bytes decide the type when they are recognisable; otherwise the
 * declared type must be an image type.
 */
export function imageDataUrl(bytes: Uint8Array, type: string | null | undefined): string | null {
  const t = sniffImageType(bytes) ?? IMAGE_TYPES[(type ?? '').split(';')[0].trim().toLowerCase()];
  if (!t || bytes.byteLength === 0 || bytes.byteLength > MAX_ICON_BYTES) return null;
  return `data:${t};base64,${Buffer.from(bytes).toString('base64')}`;
}

/** The image type for an icon file name, or null. */
export function imageTypeForFile(file: string): string | null {
  return EXT_TYPES[path.extname(file).toLowerCase()] ?? null;
}

/**
 * The icon file an installed extension names in its package.json, inside
 * its own folder, or null. A path that leaves the folder is refused.
 */
export function localIconPath(extensionDir: string, pkg: unknown): string | null {
  const icon = (pkg as { icon?: unknown } | null)?.icon;
  if (typeof icon !== 'string' || !icon || icon.length > 260) return null;
  const root = path.resolve(extensionDir);
  const file = path.resolve(root, icon);
  if (!file.startsWith(root + path.sep)) return null;
  return imageTypeForFile(file) ? file : null;
}

/** One icon download: the data: URL, or null with whether trying again later may help. */
export interface IconLoad {
  data: string | null;
  /** True for a network error, a timeout or a server error; false when it is simply not an image. */
  retry: boolean;
}

export interface IconFetcherOptions {
  load: (url: string) => Promise<IconLoad>;
  /** Downloads at a time: the popular list asks for 24 icons at once. */
  maxConcurrent?: number;
  /** Tries per request when the error may pass. */
  attempts?: number;
  retryDelayMs?: number;
  /** How long a failed icon is not asked for again; a real answer is kept. */
  retryAfterMs?: number;
  maxEntries?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Fetches extension icons a few at a time, shares a download between callers
 * asking for the same icon, keeps what it got, and does not keep a failure
 * that may pass for long, so one slow moment does not hide icons until restart.
 */
export function createIconFetcher(opts: IconFetcherOptions): (url: string) => Promise<string | null> {
  const max = Math.max(1, opts.maxConcurrent ?? 6);
  const attempts = Math.max(1, opts.attempts ?? 2);
  const retryDelayMs = opts.retryDelayMs ?? 1_000;
  const retryAfterMs = opts.retryAfterMs ?? 15_000;
  const maxEntries = opts.maxEntries ?? 300;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const done = new Map<string, { data: string | null; until: number }>();
  const inflight = new Map<string, Promise<string | null>>();
  let active = 0;
  const waiting: Array<() => void> = [];
  // A finished download hands its slot straight to the next one waiting.
  const take = async (): Promise<void> => {
    if (active < max) {
      active++;
      return;
    }
    await new Promise<void>((r) => waiting.push(r));
  };
  const release = (): void => {
    const next = waiting.shift();
    if (next) next();
    else active--;
  };
  const loadOnce = (url: string): Promise<IconLoad> => opts.load(url).catch(() => ({ data: null, retry: true }));

  return (url: string): Promise<string | null> => {
    const known = done.get(url);
    if (known && known.until > now()) return Promise.resolve(known.data);
    const running = inflight.get(url);
    if (running) return running;
    const p = (async () => {
      await take();
      try {
        let r = await loadOnce(url);
        for (let i = 1; i < attempts && r.data === null && r.retry; i++) {
          await sleep(retryDelayMs);
          r = await loadOnce(url);
        }
        if (done.size >= maxEntries) done.clear();
        done.set(url, { data: r.data, until: r.data === null && r.retry ? now() + retryAfterMs : Number.POSITIVE_INFINITY });
        return r.data;
      } finally {
        release();
        inflight.delete(url);
      }
    })();
    inflight.set(url, p);
    return p;
  };
}
