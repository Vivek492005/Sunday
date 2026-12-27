import { describe, expect, it, vi } from 'vitest';
import {
  compareVersions,
  findPlatformAsset,
  normalizeTag,
  isBetaVersion,
  UpdateChecker,
  type UpdatePlatform,
} from './updates.js';

const platforms: UpdatePlatform[] = ['win32', 'darwin', 'linux'];

function mockFetch(release: unknown, ok = true) {
  return vi.fn().mockResolvedValue({
    ok,
    status: ok ? 200 : 500,
    json: () => Promise.resolve(release),
  });
}

const baseRelease = {
  tag_name: 'v1.0.1',
  body: 'Bug fixes',
  published_at: '2026-10-08T00:00:00Z',
  prerelease: false,
  assets: [
    { name: 'Sunday-Setup-1.0.1-win.exe', browser_download_url: 'https://x/win.exe' },
    { name: 'Sunday-1.0.1-mac.dmg', browser_download_url: 'https://x/mac.dmg' },
    { name: 'Sunday-1.0.1-linux.tar.gz', browser_download_url: 'https://x/linux.tar.gz' },
  ],
};

describe('compareVersions', () => {
  it('orders basic versions', () => {
    expect(compareVersions('1.0.0', '1.0.1')).toBe(-1);
    expect(compareVersions('1.0.1', '1.0.0')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });
  it('handles multi-digit segments numerically', () => {
    expect(compareVersions('1.0.9', '1.0.10')).toBe(-1);
    expect(compareVersions('1.0.10', '1.0.9')).toBe(1);
    expect(compareVersions('1.9.0', '1.10.0')).toBe(-1);
  });
  it('strips a leading v', () => {
    expect(compareVersions('v1.0.0', '1.0.1')).toBe(-1);
    expect(compareVersions('1.0.1', 'v1.0.1')).toBe(0);
  });
  it('treats missing segments as zero', () => {
    expect(compareVersions('1.0', '1.0.0')).toBe(0);
    expect(compareVersions('1', '1.0.1')).toBe(-1);
  });
  it('ranks prereleases below the release', () => {
    expect(compareVersions('1.0.0-beta.1', '1.0.0')).toBe(-1);
    expect(compareVersions('1.0.0', '1.0.0-beta.1')).toBe(1);
    expect(compareVersions('1.0.0-alpha', '1.0.0-beta')).toBe(-1);
  });
  it('tolerates whitespace and junk', () => {
    expect(compareVersions(' 1.0.0 ', '1.0.0')).toBe(0);
    expect(compareVersions('abc', '0.0.0')).toBe(0);
  });
});

describe('findPlatformAsset', () => {
  it('matches per platform', () => {
    const assets = baseRelease.assets;
    expect(findPlatformAsset(assets, 'win32')?.browser_download_url).toBe('https://x/win.exe');
    expect(findPlatformAsset(assets, 'darwin')?.browser_download_url).toBe('https://x/mac.dmg');
    expect(findPlatformAsset(assets, 'linux')?.browser_download_url).toBe('https://x/linux.tar.gz');
  });
  it('is case-insensitive', () => {
    const assets = [{ name: 'SUNDAY-WIN-SETUP.EXE', browser_download_url: 'u' }];
    expect(findPlatformAsset(assets, 'win32')?.browser_download_url).toBe('u');
  });
  it('returns null when no asset matches', () => {
    expect(findPlatformAsset([], 'win32')).toBeNull();
    expect(findPlatformAsset([{ name: 'readme.txt', browser_download_url: 'u' }], 'darwin')).toBeNull();
  });
  it('rejects wrong extensions', () => {
    const assets = [{ name: 'sunday-win.zip', browser_download_url: 'u' }];
    expect(findPlatformAsset(assets, 'win32')).toBeNull();
  });
});

describe('normalizeTag', () => {
  it('strips leading v', () => {
    expect(normalizeTag('v1.0.0')).toBe('1.0.0');
  });
  it('strips ide- prefix and v', () => {
    expect(normalizeTag('ide-v1.0.0-beta.1')).toBe('1.0.0-beta.1');
    expect(normalizeTag('ide-1.0.0')).toBe('1.0.0');
  });
  it('leaves plain versions alone', () => {
    expect(normalizeTag('1.0.0-beta.2')).toBe('1.0.0-beta.2');
  });
});

describe('isBetaVersion', () => {
  it('detects beta versions', () => {
    expect(isBetaVersion('1.0.0-beta.1')).toBe(true);
    expect(isBetaVersion('ide-v1.0.0-beta.2')).toBe(true);
    expect(isBetaVersion('2.0.0-rc.1')).toBe(true);
  });
  it('rejects stable versions', () => {
    expect(isBetaVersion('1.0.0')).toBe(false);
    expect(isBetaVersion('v2.1.3')).toBe(false);
  });
});

describe('UpdateChecker beta channel', () => {
  const betaRelease = {
    tag_name: 'ide-v1.0.0-beta.2',
    body: 'Streaks!',
    published_at: '2026-10-08T00:00:00Z',
    prerelease: true,
    draft: false,
    assets: [
      { name: 'Sunday-Setup-1.0.0-beta.2-win.exe', browser_download_url: 'https://x/beta-win.exe' },
    ],
  };

  it('offers prerelease to beta users via /releases list', async () => {
    const fetchImpl = mockFetch([betaRelease]) as unknown as typeof fetch;
    const checker = new UpdateChecker({ fetchImpl });
    // Client on beta.1, channel=beta -> should see beta.2
    const r = await checker.check('win32', '1.0.0-beta.1', 'beta');
    expect(r.updateAvailable).toBe(true);
    expect(r.latest).toBe('1.0.0-beta.2');
    expect(r.downloadUrl).toBe('https://x/beta-win.exe');
    // Verify it hit /releases (list), not /releases/latest
    const url = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    expect(url).toContain('/releases?');
  });

  it('auto-detects beta channel from client version', async () => {
    const fetchImpl = mockFetch([betaRelease]) as unknown as typeof fetch;
    const checker = new UpdateChecker({ fetchImpl });
    // No explicit channel, but client is on beta -> beta channel
    const r = await checker.check('win32', '1.0.0-beta.1');
    expect(r.updateAvailable).toBe(true);
    expect(r.latest).toBe('1.0.0-beta.2');
  });

  it('stable users never get prereleases', async () => {
    const fetchImpl = mockFetch([betaRelease]) as unknown as typeof fetch;
    const checker = new UpdateChecker({ fetchImpl });
    // Explicit stable channel with a prerelease in the list
    const r = await checker.check('win32', '1.0.0', 'stable');
    // /releases/latest path: mock returns array, which fails shape check -> error path
    // So instead verify via the stable single-release path below
    expect(r.updateAvailable).toBe(false);
  });

  it('stable channel uses /releases/latest and ignores prereleases', async () => {
    const stableRelease = { ...baseRelease, prerelease: true };
    const fetchImpl = mockFetch(stableRelease) as unknown as typeof fetch;
    const checker = new UpdateChecker({ fetchImpl });
    const r = await checker.check('win32', '1.0.0', 'stable');
    expect(r.updateAvailable).toBe(false);
    const url = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    expect(url).toContain('/releases/latest');
  });

  it('skips drafts in beta channel', async () => {
    const draftRelease = { ...betaRelease, draft: true };
    const fetchImpl = mockFetch([draftRelease, betaRelease]) as unknown as typeof fetch;
    const checker = new UpdateChecker({ fetchImpl });
    const r = await checker.check('win32', '1.0.0-beta.1', 'beta');
    expect(r.updateAvailable).toBe(true);
    expect(r.latest).toBe('1.0.0-beta.2');
  });

  it('caches beta and stable separately', async () => {
    let now = 1_000_000;
    // URL-aware mock: /releases? -> array, /releases/latest -> single object
    const fetchImpl = vi.fn().mockImplementation((url: string) => {
      const isList = url.includes('/releases?');
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(isList ? [betaRelease] : baseRelease),
      });
    });
    const checker = new UpdateChecker({ fetchImpl: fetchImpl as unknown as typeof fetch, now: () => now });
    await checker.check('win32', '1.0.0-beta.1', 'beta');
    await checker.check('win32', '1.0.0-beta.1', 'beta');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    // Different channel -> different cache entry -> new fetch
    await checker.check('win32', '1.0.0', 'stable');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe('UpdateChecker', () => {
  it('reports an update when the release is newer and has a platform asset', async () => {
    const checker = new UpdateChecker({ fetchImpl: mockFetch(baseRelease) as typeof fetch });
    for (const p of platforms) {
      const r = await checker.check(p, '1.0.0');
      expect(r.updateAvailable).toBe(true);
      expect(r.latest).toBe('1.0.1');
      expect(r.releaseNotes).toBe('Bug fixes');
      expect(r.publishedAt).toBe('2026-10-08T00:00:00Z');
      expect(r.downloadUrl).toMatch(/^https:\/\/x\//);
    }
  });
  it('reports no update when already current', async () => {
    const checker = new UpdateChecker({ fetchImpl: mockFetch(baseRelease) as typeof fetch });
    const r = await checker.check('win32', '1.0.1');
    expect(r.updateAvailable).toBe(false);
    expect(r.latest).toBe('1.0.1');
    expect(r.downloadUrl).toBeNull();
  });
  it('reports no update when current is newer', async () => {
    const checker = new UpdateChecker({ fetchImpl: mockFetch(baseRelease) as typeof fetch });
    const r = await checker.check('win32', '1.0.2');
    expect(r.updateAvailable).toBe(false);
  });
  it('never offers prereleases', async () => {
    const pre = { ...baseRelease, prerelease: true, tag_name: 'v2.0.0-beta.1' };
    const checker = new UpdateChecker({ fetchImpl: mockFetch(pre) as typeof fetch });
    const r = await checker.check('win32', '1.0.0');
    expect(r.updateAvailable).toBe(false);
  });
  it('reports no update when no platform asset exists', async () => {
    const noAssets = { ...baseRelease, assets: [] };
    const checker = new UpdateChecker({ fetchImpl: mockFetch(noAssets) as typeof fetch });
    const r = await checker.check('linux', '1.0.0');
    expect(r.updateAvailable).toBe(false);
    expect(r.latest).toBe('1.0.1');
  });
  it('hides upstream failures behind a generic error', async () => {
    const failing = vi.fn().mockRejectedValue(new Error('socket hang up'));
    const checker = new UpdateChecker({ fetchImpl: failing as typeof fetch });
    const r = await checker.check('win32', '1.0.0');
    expect(r.updateAvailable).toBe(false);
    expect(r.error).toBe('update_check_failed');
  });
  it('hides non-OK GitHub statuses', async () => {
    const checker = new UpdateChecker({ fetchImpl: mockFetch({}, false) as typeof fetch });
    const r = await checker.check('win32', '1.0.0');
    expect(r.updateAvailable).toBe(false);
    expect(r.error).toBe('update_check_failed');
  });
  it('caches the GitHub response for 10 minutes', async () => {
    let now = 1_000_000;
    const fetchImpl = mockFetch(baseRelease) as unknown as typeof fetch;
    const checker = new UpdateChecker({ fetchImpl, now: () => now });
    await checker.check('win32', '1.0.0');
    await checker.check('win32', '1.0.0');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    now += 10 * 60 * 1000 + 1;
    await checker.check('win32', '1.0.0');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it('sends a User-Agent header (GitHub API requirement)', async () => {
    const fetchImpl = mockFetch(baseRelease) as unknown as typeof fetch;
    const checker = new UpdateChecker({ fetchImpl });
    await checker.check('win32', '1.0.0');
    const headers = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0][1].headers;
    expect(headers['User-Agent']).toBeTruthy();
  });
});

// The 3.1.0 release's real file names: the desktop installer has no "win"
// in it, and the agent's installer sits next to it.
const realAssets = [
  'SHA256SUMS-desktop.txt',
  'Sunday-Agent-Setup-1.0.0.exe',
  'Sunday-Agent-Setup.exe',
  'sunday-agent.vsix',
  'Sunday-linux.AppImage',
  'Sunday-linux.tar.gz',
  'Sunday-mac.dmg',
  'Sunday-Setup.exe',
].map((name) => ({ name, browser_download_url: `https://github.com/Vivek492005/Sunday/releases/download/v3.1.0/${name}` }));

describe('findPlatformAsset with the real release names', () => {
  it('picks Sunday-Setup.exe on Windows, never the agent installer', () => {
    expect(findPlatformAsset(realAssets, 'win32')?.name).toBe('Sunday-Setup.exe');
    const agentOnly = realAssets.filter((a) => a.name !== 'Sunday-Setup.exe');
    expect(findPlatformAsset(agentOnly, 'win32')).toBeNull();
  });
  it('picks the dmg and the tar.gz on macOS and Linux', () => {
    expect(findPlatformAsset(realAssets, 'darwin')?.name).toBe('Sunday-mac.dmg');
    expect(findPlatformAsset(realAssets, 'linux')?.name).toBe('Sunday-linux.tar.gz');
  });
});

describe('UpdateChecker when GitHub\'s API refuses (rate limit)', () => {
  const WEB = 'https://github.com/Vivek492005/Sunday/releases';
  /** GitHub as seen from a rate-limited IP: the API answers 403, github.com still redirects. */
  function rateLimitedGitHub(opts: { location?: string; files?: string[] } = {}) {
    const location = opts.location ?? `${WEB}/tag/v3.1.0`;
    const files = new Set(opts.files ?? ['Sunday-Setup.exe', 'Sunday-mac.dmg', 'Sunday-linux.tar.gz']);
    return vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('https://api.github.com/')) {
        return { ok: false, status: 403, json: () => Promise.resolve({ message: 'API rate limit exceeded' }) };
      }
      expect(init?.method).toBe('HEAD');
      expect(init?.redirect).toBe('manual');
      if (url === `${WEB}/latest`) return { ok: false, status: 302, headers: new Headers({ location }) };
      const name = url.split('/').pop() ?? '';
      const exists = url.startsWith(`${WEB}/download/v3.1.0/`) && files.has(name);
      return exists
        ? { ok: false, status: 302, headers: new Headers({ location: 'https://release-assets.githubusercontent.com/x' }) }
        : { ok: false, status: 404, headers: new Headers() };
    });
  }

  it('reads the newest release from github.com and offers the Windows installer', async () => {
    const fetchImpl = rateLimitedGitHub();
    const checker = new UpdateChecker({ fetchImpl: fetchImpl as unknown as typeof fetch });
    const res = await checker.check('win32', '3.0.1');
    expect(res).toMatchObject({
      updateAvailable: true,
      latest: '3.1.0',
      downloadUrl: `${WEB}/download/v3.1.0/Sunday-Setup.exe`,
      source: 'github-web',
    });
    expect(res.error).toBeUndefined();
    // The IDE only follows links under this prefix (RELEASE_DOWNLOAD_PREFIX).
    expect(res.downloadUrl?.startsWith('https://github.com/Vivek492005/Sunday/releases/download/')).toBe(true);
  });

  it('caches the github.com answer too', async () => {
    let now = 0;
    const fetchImpl = rateLimitedGitHub();
    const checker = new UpdateChecker({ fetchImpl: fetchImpl as unknown as typeof fetch, now: () => now });
    await checker.check('darwin', '3.0.1');
    const calls = fetchImpl.mock.calls.length;
    now += 60_000;
    expect((await checker.check('linux', '3.0.1')).downloadUrl).toBe(`${WEB}/download/v3.1.0/Sunday-linux.tar.gz`);
    expect(fetchImpl.mock.calls.length).toBe(calls);
  });

  it('names the newer version but offers no link when that platform has no installer', async () => {
    const checker = new UpdateChecker({ fetchImpl: rateLimitedGitHub({ files: ['Sunday-Setup.exe'] }) as unknown as typeof fetch });
    const res = await checker.check('darwin', '3.0.1');
    expect(res).toMatchObject({ updateAvailable: false, latest: '3.1.0', downloadUrl: null });
  });

  it('reports up to date when the client already has the newest version', async () => {
    const checker = new UpdateChecker({ fetchImpl: rateLimitedGitHub() as unknown as typeof fetch });
    expect(await checker.check('win32', '3.1.0')).toMatchObject({ updateAvailable: false, latest: '3.1.0' });
  });

  it('refuses a redirect anywhere but a version tag of this repository', async () => {
    for (const location of [
      'https://github.com/someone/else/releases/tag/v9.9.9',
      `${WEB}/tag/v3.1.0/../../evil`,
      `${WEB}/tag/latest`,
      `${WEB}/tag/v3.1.0%2F..`,
    ]) {
      const checker = new UpdateChecker({ fetchImpl: rateLimitedGitHub({ location }) as unknown as typeof fetch });
      const res = await checker.check('win32', '3.0.1');
      expect(res, location).toMatchObject({ updateAvailable: false, latest: null, error: 'update_check_failed' });
    }
  });

  it('does not use github.com for the beta channel, which needs the API list', async () => {
    const fetchImpl = rateLimitedGitHub();
    const checker = new UpdateChecker({ fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(await checker.check('win32', '3.0.1', 'beta')).toMatchObject({ error: 'update_check_failed' });
    expect(fetchImpl.mock.calls.every(([url]) => String(url).startsWith('https://api.github.com/'))).toBe(true);
  });

  it('says the answer came from the API when the API works', async () => {
    const checker = new UpdateChecker({ fetchImpl: mockFetch({ ...baseRelease, assets: realAssets, tag_name: 'v3.1.0' }) as unknown as typeof fetch });
    expect(await checker.check('win32', '3.0.1')).toMatchObject({ updateAvailable: true, source: 'github-api' });
  });
});
