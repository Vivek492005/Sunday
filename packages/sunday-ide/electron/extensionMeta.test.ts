import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_ICON_BYTES, imageDataUrl, isOpenVsxIconUrl, localIconPath, openVsxSearchUrl, parseOpenVsxSearch, sniffImageType, createIconFetcher, type IconLoad } from './extensionMeta.js';

// The shape Open VSX returns (fields checked against open-vsx.org/api/-/search on 2026-12-25).
const hit = {
  namespace: 'esbenp',
  name: 'prettier-vscode',
  displayName: 'Prettier - Code formatter',
  description: 'Code formatter using prettier',
  version: '12.4.0',
  verified: true,
  downloadCount: 10236998,
  averageRating: 4.352941176470588,
  reviewCount: 17,
  deprecated: false,
  files: {
    download: 'https://open-vsx.org/api/esbenp/prettier-vscode/12.4.0/file/esbenp.prettier-vscode-12.4.0.vsix',
    icon: 'https://open-vsx.org/api/esbenp/prettier-vscode/12.4.0/file/icon.png',
  },
};

describe('parseOpenVsxSearch', () => {
  it('reads the icon from files.icon, with publisher, downloads and rating', () => {
    const [e] = parseOpenVsxSearch({ extensions: [hit] });
    expect(e).toMatchObject({
      id: 'esbenp.prettier-vscode',
      displayName: 'Prettier - Code formatter',
      iconUrl: 'https://open-vsx.org/api/esbenp/prettier-vscode/12.4.0/file/icon.png',
      verified: true,
      downloadCount: 10236998,
      averageRating: 4.352941176470588,
      reviewCount: 17,
      deprecated: false,
    });
  });

  it('leaves out what is missing or wrong, and never keeps an icon from another host', () => {
    const [e] = parseOpenVsxSearch({
      extensions: [{ namespace: 'a', name: 'b', downloadCount: -3, averageRating: 'x', files: { icon: 'https://evil.example/icon.png' } }],
    });
    expect(e).toMatchObject({ id: 'a.b', displayName: 'b', version: 'latest', iconUrl: null, verified: false, downloadCount: null, averageRating: null });
    expect(parseOpenVsxSearch({ extensions: [{ name: 'no-namespace' }] })).toEqual([]);
    expect(parseOpenVsxSearch(null)).toEqual([]);
  });
});

describe('openVsxSearchUrl', () => {
  it('searches for a query, or lists the most downloaded when there is none', () => {
    expect(openVsxSearchUrl('prettier')).toBe('https://open-vsx.org/api/-/search?size=24&includeAllVersions=false&query=prettier');
    expect(openVsxSearchUrl('  ')).toBe('https://open-vsx.org/api/-/search?size=24&includeAllVersions=false&sortBy=downloadCount&sortOrder=desc');
    expect(openVsxSearchUrl('a&b')).toContain('query=a%26b');
  });
});

describe('isOpenVsxIconUrl', () => {
  it('accepts only https icons under open-vsx.org/api/', () => {
    expect(isOpenVsxIconUrl(hit.files.icon)).toBe(true);
    expect(isOpenVsxIconUrl('http://open-vsx.org/api/x/icon.png')).toBe(false);
    expect(isOpenVsxIconUrl('https://open-vsx.org.evil.example/api/x.png')).toBe(false);
    expect(isOpenVsxIconUrl('https://user:pw@open-vsx.org/api/x.png')).toBe(false);
    expect(isOpenVsxIconUrl('https://open-vsx.org/other/x.png')).toBe(false);
    expect(isOpenVsxIconUrl(42)).toBe(false);
  });
});

const bytes = (...parts: Array<number[] | string>): Uint8Array =>
  new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)));
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe('sniffImageType', () => {
  it('knows PNG, JPEG, GIF, WebP and SVG from their bytes', () => {
    expect(sniffImageType(bytes(PNG, [0, 0, 0, 13]))).toBe('image/png');
    expect(sniffImageType(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImageType(bytes('GIF89a', [1, 0]))).toBe('image/gif');
    expect(sniffImageType(bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8 '))).toBe('image/webp');
    expect(sniffImageType(bytes('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('image/svg+xml');
    expect(sniffImageType(bytes('  <?xml version="1.0"?>\n<!-- logo -->\n<svg viewBox="0 0 1 1"></svg>'))).toBe('image/svg+xml');
  });

  it('does not take other content for an image', () => {
    expect(sniffImageType(bytes('<!doctype html><html><body>hi</body></html>'))).toBeNull();
    expect(sniffImageType(bytes('<?xml version="1.0"?><feed></feed>'))).toBeNull();
    expect(sniffImageType(bytes('<svgx>'))).toBeNull();
    expect(sniffImageType(bytes('RIFF', [0, 0, 0, 0], 'WAVE'))).toBeNull();
    expect(sniffImageType(bytes(PNG.slice(0, 4)))).toBeNull();
    expect(sniffImageType(new Uint8Array([]))).toBeNull();
  });
});

describe('imageDataUrl', () => {
  it('shows an icon served as application/octet-stream, as Open VSX\'s CDN does', () => {
    expect(imageDataUrl(bytes(PNG, [1]), 'application/octet-stream')).toMatch(/^data:image\/png;base64,/);
    expect(imageDataUrl(bytes('<svg viewBox="0 0 1 1"/>'), null)).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(imageDataUrl(bytes('<html>not an icon</html>'), 'application/octet-stream')).toBeNull();
  });

  it('turns an image into a data: URL, and refuses other types, empty files and big ones', () => {
    expect(imageDataUrl(new Uint8Array([1, 2, 3]), 'image/png; charset=binary')).toBe('data:image/png;base64,AQID');
    expect(imageDataUrl(new Uint8Array([1]), 'text/html')).toBeNull();
    expect(imageDataUrl(new Uint8Array([]), 'image/png')).toBeNull();
    expect(imageDataUrl(new Uint8Array(MAX_ICON_BYTES + 1), 'image/png')).toBeNull();
    expect(imageDataUrl(new Uint8Array([1]), null)).toBeNull();
  });
});

describe('localIconPath', () => {
  const dir = path.resolve('/exts/a.b/extension');
  it('finds the icon package.json names inside the extension folder', () => {
    expect(localIconPath(dir, { icon: 'images/icon.png' })).toBe(path.join(dir, 'images', 'icon.png'));
  });
  it('refuses a path outside the folder, a non-image and a missing icon', () => {
    expect(localIconPath(dir, { icon: '../../secret.png' })).toBeNull();
    expect(localIconPath(dir, { icon: path.resolve('/etc/icon.png') })).toBeNull();
    expect(localIconPath(dir, { icon: 'icon.exe' })).toBeNull();
    expect(localIconPath(dir, {})).toBeNull();
    expect(localIconPath(dir, null)).toBeNull();
  });
});

describe('createIconFetcher', () => {
  const icon = (url: string): IconLoad => ({ data: 'data:image/png;base64,' + url, retry: false });
  const noSleep = () => Promise.resolve();

  it('downloads an icon once and keeps it, sharing a download already running', async () => {
    let calls = 0;
    const get = createIconFetcher({ load: async (u) => (calls++, icon(u)), sleep: noSleep });
    const [a, b] = await Promise.all([get('x'), get('x')]);
    expect(a).toBe('data:image/png;base64,x');
    expect(b).toBe(a);
    expect(await get('x')).toBe(a);
    expect(calls).toBe(1);
  });

  it('runs only a few downloads at a time, and all of them finish', async () => {
    let active = 0;
    let most = 0;
    const get = createIconFetcher({
      maxConcurrent: 3,
      sleep: noSleep,
      load: async (u) => {
        active++;
        most = Math.max(most, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return icon(u);
      },
    });
    const all = await Promise.all(Array.from({ length: 10 }, (_, i) => get('i' + i)));
    expect(most).toBe(3);
    expect(all.filter(Boolean)).toHaveLength(10);
  });

  it('tries a network error again at once, and later again after a failure', async () => {
    let t = 0;
    const tries: string[] = [];
    let fail = 2;
    const get = createIconFetcher({
      now: () => t,
      retryAfterMs: 60_000,
      sleep: noSleep,
      load: async (u) => {
        tries.push(u);
        if (fail-- > 0) throw new Error('ECONNRESET');
        return icon(u);
      },
    });
    expect(await get('n')).toBeNull(); // two tries, both failed
    expect(tries).toHaveLength(2);
    t = 30_000;
    expect(await get('n')).toBeNull(); // not asked again yet
    expect(tries).toHaveLength(2);
    t = 61_000;
    expect(await get('n')).toBe('data:image/png;base64,n'); // asked again, and it works now
    expect(tries).toHaveLength(3);
  });

  it('keeps "not an image" for good, without asking again', async () => {
    let t = 0;
    let calls = 0;
    const get = createIconFetcher({ now: () => t, sleep: noSleep, load: async () => (calls++, { data: null, retry: false }) });
    expect(await get('html')).toBeNull();
    t = 10 * 60_000;
    expect(await get('html')).toBeNull();
    expect(calls).toBe(1);
  });
});
