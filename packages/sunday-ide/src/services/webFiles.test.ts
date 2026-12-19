import { describe, expect, it } from 'vitest';
import { isInsideDir, needsDevServer, provisionalProject } from './webFiles';

describe('needsDevServer', () => {
  it('pages and component files, not plain scripts or styles', () => {
    for (const f of ['index.html', 'a.HTM', 'App.tsx', 'Button.jsx', 'W.vue', 'T.svelte', 'p.astro']) expect(needsDevServer(f)).toBe(true);
    for (const f of ['main.ts', 'server.js', 'styles.scss', 'README.md']) expect(needsDevServer(f)).toBe(false);
  });
});

describe('isInsideDir', () => {
  it('is true for files under the folder, with either slash and any case on Windows', () => {
    expect(isInsideDir('C:\\work\\web\\src\\App.tsx', 'C:/Work/web')).toBe(true);
    expect(isInsideDir('/home/a/web/index.html', '/home/a/web/')).toBe(true);
  });
  it('is false for the folder itself, a sibling with the same prefix, or an empty folder', () => {
    expect(isInsideDir('/home/a/web', '/home/a/web')).toBe(false);
    expect(isInsideDir('/home/a/website/index.html', '/home/a/web')).toBe(false);
    expect(isInsideDir('/x/index.html', '')).toBe(false);
  });
  it('is case-sensitive on POSIX paths', () => {
    expect(isInsideDir('/home/a/Web/index.html', '/home/a/web')).toBe(false);
  });
});

describe('provisionalProject', () => {
  const last = { dir: '/p/web', command: 'npm run dev' };
  it('keeps the last project for a page inside its folder', () => {
    expect(provisionalProject(last, '/p/web/index.html')).toBe(last);
    expect(provisionalProject(last, '/p/web/src/App.tsx')).toBe(last);
  });
  it('drops it for a page elsewhere, a file with no page, or no last project', () => {
    expect(provisionalProject(last, '/p/other/index.html')).toBeNull();
    expect(provisionalProject(last, '/p/web/src/util.ts')).toBeNull();
    expect(provisionalProject(null, '/p/web/index.html')).toBeNull();
  });
});
