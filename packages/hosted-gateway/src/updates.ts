/**
 * @sunday/hosted-gateway — update check service.
 *
 * Serves `GET /updates/check?platform=win32|darwin|linux&current=1.0.0` so
 * installed Sunday IDE copies can discover new releases without manual
 * re-downloads. The endpoint is public (no auth — update checks must work
 * for signed-out users) but per-IP rate-limited by the server.
 *
 * Design notes:
 * - GitHub API responses are cached for 10 minutes; the public releases
 *   endpoint needs no auth.
 * - Without a token the API allows 60 requests an hour per IP, and Render's
 *   egress IPs are shared, so the API can refuse every call. The stable
 *   channel then falls back to github.com itself: /releases/latest redirects
 *   to the newest release's tag, and a HEAD on each desktop installer's
 *   download link says whether the file exists. That path has no release
 *   notes; the IDE reads checksums from GitHub itself either way.
 * - GitHub API failures never leak verbatim — callers get a generic
 *   `updateAvailable: false` with an `error` hint, never upstream text.
 * - `fetchImpl` is injectable so tests never hit the network.
 */

export type UpdatePlatform = 'win32' | 'darwin' | 'linux';

export interface UpdateCheckResult {
  updateAvailable: boolean;
  current: string;
  latest: string | null;
  downloadUrl: string | null;
  releaseNotes: string | null;
  publishedAt: string | null;
  /** Present only when the check itself failed (never upstream error text). */
  error?: string;
  /** Where the release was read: GitHub's API, or github.com's redirects when the API refused. */
  source?: 'github-api' | 'github-web';
}

interface GitHubAsset {
  name: string;
  browser_download_url: string;
}

interface GitHubRelease {
  tag_name: string;
  body: string | null;
  published_at: string | null;
  prerelease: boolean;
  draft?: boolean;
  assets: GitHubAsset[];
}

const GITHUB_LATEST_URL = 'https://api.github.com/repos/Vivek492005/Sunday/releases/latest';
const GITHUB_RELEASES_URL = 'https://api.github.com/repos/Vivek492005/Sunday/releases?per_page=10';
/** The repository's release pages on github.com (not the API). */
export const GITHUB_RELEASES_WEB = 'https://github.com/Vivek492005/Sunday/releases';
/** The desktop installers every release carries, one per platform. */
export const DESKTOP_ASSET_NAMES = ['Sunday-Setup.exe', 'Sunday-mac.dmg', 'Sunday-linux.tar.gz'] as const;
/** A release tag the web fallback accepts: a version, nothing that can move a URL path. */
const SAFE_TAG = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;
const CACHE_TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;

type FetchImpl = typeof fetch;

/**
 * Compare two semver-ish version strings.
 * Returns -1 when a < b, 0 when equal, 1 when a > b.
 * Handles leading `v`, missing segments (1.0 == 1.0.0), and prereleases
 * (1.0.0-beta < 1.0.0). Non-numeric segments compare as 0.
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): { nums: number[]; pre: string } => {
    const clean = v.trim().replace(/^v/i, '');
    const dashIdx = clean.indexOf('-');
    const core = dashIdx === -1 ? clean : clean.slice(0, dashIdx);
    const pre = dashIdx === -1 ? '' : clean.slice(dashIdx + 1);
    const nums = core.split('.').map((n) => {
      const parsed = parseInt(n, 10);
      return Number.isNaN(parsed) ? 0 : parsed;
    });
    return { nums, pre };
  };
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.nums.length, pb.nums.length);
  for (let i = 0; i < len; i++) {
    const na = pa.nums[i] ?? 0;
    const nb = pb.nums[i] ?? 0;
    if (na !== nb) return na < nb ? -1 : 1;
  }
  // A version without a prerelease tag outranks the same version with one.
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre < pb.pre ? -1 : 1;
}

/** Pick the release asset matching the caller's platform, or null. */
export function findPlatformAsset(
  assets: GitHubAsset[],
  platform: UpdatePlatform,
): GitHubAsset | null {
  const name = (a: GitHubAsset): string => a.name.toLowerCase();
  const match = (a: GitHubAsset): boolean => {
    const n = name(a);
    switch (platform) {
      case 'win32':
        // The desktop installer is Sunday-Setup.exe (no "win" in it). The
        // agent's installer, Sunday-Agent-Setup*.exe, is another product.
        return n.endsWith('.exe') && (n.includes('setup') || n.includes('win')) && !n.includes('agent');
      case 'darwin':
        return n.includes('mac') && n.endsWith('.dmg');
      case 'linux':
        return n.includes('linux') && n.endsWith('.tar.gz');
    }
  };
  if (platform === 'win32') {
    const exact = assets.find((a) => name(a) === 'sunday-setup.exe');
    if (exact) return exact;
  }
  return assets.find(match) ?? null;
}

/**
 * Normalize a GitHub release tag to a comparable version string.
 * Handles: `v1.0.0`, `ide-v1.0.0-beta.1`, `1.0.0-beta.2`.
 * Strips any `ide-` prefix and leading `v`.
 */
export function normalizeTag(tag: string): string {
  return tag.trim().replace(/^ide-/i, '').replace(/^v/i, '');
}

/** True when a version string looks like a beta/prerelease. */
export function isBetaVersion(version: string): boolean {
  return /beta|alpha|rc/i.test(normalizeTag(version));
}

export class UpdateChecker {
  private cached: {
    at: number;
    channel: string;
    release: GitHubRelease;
    source: 'github-api' | 'github-web';
  } | null = null;
  private readonly fetchImpl: FetchImpl;
  private readonly now: () => number;

  constructor(opts: { fetchImpl?: FetchImpl; now?: () => number } = {}) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  /** HEAD a github.com URL without following redirects; null on any failure. */
  private async head(url: string): Promise<{ status: number; location: string | null } | null> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(url, {
        method: 'HEAD',
        redirect: 'manual',
        headers: { 'User-Agent': 'sunday-hosted-gateway' },
        signal: controller.signal,
      });
      const location = typeof res.headers?.get === 'function' ? res.headers.get('location') : null;
      return { status: res.status, location };
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * The newest stable release, read from github.com instead of the API:
   * /releases/latest redirects to /releases/tag/<tag> (GitHub skips drafts
   * and prereleases there), and each desktop installer's download link
   * answers with a redirect when the file exists.
   */
  private async fetchLatestFromWeb(): Promise<GitHubRelease> {
    const latest = await this.head(`${GITHUB_RELEASES_WEB}/latest`);
    if (!latest || latest.status < 300 || latest.status > 399 || !latest.location) {
      throw new Error(`github web latest status ${latest?.status ?? 'failed'}`);
    }
    const prefix = `${GITHUB_RELEASES_WEB}/tag/`;
    const tag = latest.location.startsWith(prefix) ? latest.location.slice(prefix.length) : '';
    if (!SAFE_TAG.test(tag)) throw new Error('github web latest: unexpected redirect');
    const assets: GitHubAsset[] = [];
    for (const name of DESKTOP_ASSET_NAMES) {
      const url = `${GITHUB_RELEASES_WEB}/download/${tag}/${name}`;
      const res = await this.head(url);
      if (res && res.status >= 200 && res.status <= 399) assets.push({ name, browser_download_url: url });
    }
    return { tag_name: tag, body: null, published_at: null, prerelease: false, assets };
  }

  private async fetchLatestRelease(
    includePrerelease: boolean,
  ): Promise<{ release: GitHubRelease; source: 'github-api' | 'github-web' }> {
    const now = this.now();
    // Cache is per-channel: beta and stable have separate entries.
    const cacheKey = includePrerelease ? 'beta' : 'stable';
    if (this.cached && this.cached.channel === cacheKey && now - this.cached.at < CACHE_TTL_MS) {
      return { release: this.cached.release, source: this.cached.source };
    }
    // Retry once: Render's shared egress IPs can hit GitHub rate limits transiently.
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        const url = includePrerelease ? GITHUB_RELEASES_URL : GITHUB_LATEST_URL;
        const res = await this.fetchImpl(url, {
          headers: {
            Accept: 'application/vnd.github+json',
            // GitHub API requires a User-Agent.
            'User-Agent': 'sunday-hosted-gateway',
            // Optional: authenticated requests get 5,000/hr vs 60/hr for shared IPs.
            ...(process.env.GITHUB_TOKEN
              ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
              : {}),
          },
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`github api status ${res.status}`);
        let release: GitHubRelease;
        if (includePrerelease) {
          // /releases returns newest-first; pick the first non-draft with assets.
          const releases = (await res.json()) as GitHubRelease[];
          if (!Array.isArray(releases)) throw new Error('unexpected github api shape');
          const found = releases.find(
            (r) => r && typeof r.tag_name === 'string' && !r.draft && Array.isArray(r.assets),
          );
          if (!found) throw new Error('no releases found');
          release = found;
        } else {
          release = (await res.json()) as GitHubRelease;
          if (typeof release.tag_name !== 'string' || !Array.isArray(release.assets)) {
            throw new Error('unexpected github api shape');
          }
        }
        this.cached = { at: now, channel: cacheKey, release, source: 'github-api' };
        return { release, source: 'github-api' };
      } catch (err) {
        lastErr = err;
        // Log server-side only — never expose upstream details to clients.
        console.error(`[updates] GitHub fetch attempt ${attempt + 1} failed:`, err instanceof Error ? err.message : err);
      } finally {
        clearTimeout(timeout);
      }
    }
    // The prerelease list exists only in the API; the stable channel can
    // still be read from github.com.
    if (!includePrerelease) {
      try {
        const release = await this.fetchLatestFromWeb();
        this.cached = { at: now, channel: cacheKey, release, source: 'github-web' };
        return { release, source: 'github-web' };
      } catch (err) {
        console.error('[updates] github.com fallback failed:', err instanceof Error ? err.message : err);
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('github fetch failed');
  }

  async check(
    platform: UpdatePlatform,
    current: string,
    channel: 'stable' | 'beta' = 'stable',
  ): Promise<UpdateCheckResult> {
    const base: UpdateCheckResult = {
      updateAvailable: false,
      current,
      latest: null,
      downloadUrl: null,
      releaseNotes: null,
      publishedAt: null,
    };
    // Beta users get prereleases; stable users never do.
    // Auto-detect: if the client is already on a beta, use the beta channel.
    const useBeta = channel === 'beta' || isBetaVersion(current);
    let release: GitHubRelease;
    try {
      const found = await this.fetchLatestRelease(useBeta);
      release = found.release;
      base.source = found.source;
    } catch {
      // Never expose upstream error text to callers.
      return { ...base, error: 'update_check_failed' };
    }
    const latest = normalizeTag(release.tag_name);
    base.latest = latest;
    base.releaseNotes = release.body ?? null;
    base.publishedAt = release.published_at ?? null;
    // Prereleases never trigger an update on the stable channel.
    if (release.prerelease && !useBeta) return base;
    if (compareVersions(normalizeTag(current), latest) >= 0) return base;
    const asset = findPlatformAsset(release.assets, platform);
    if (!asset) return base;
    return { ...base, updateAvailable: true, downloadUrl: asset.browser_download_url };
  }
}
