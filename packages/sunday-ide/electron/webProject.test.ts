import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectWebProject, findWebProject, type WebProjectFs } from './webProject.js';

const pkg = (o: object) => JSON.stringify(o);

describe('detectWebProject', () => {
  it('a Vite app runs its dev script with npm by default', () => {
    const p = detectWebProject(pkg({ name: 'shop', scripts: { dev: 'vite' }, devDependencies: { vite: '^8' } }), '/w/shop', ['package.json', 'node_modules']);
    expect(p).toMatchObject({ name: 'shop', script: 'dev', runner: 'npm', command: 'npm run dev', needsInstall: false, tool: 'Vite', dir: '/w/shop' });
  });

  it('the lockfile picks the package manager', () => {
    const base = { scripts: { dev: 'next dev' }, dependencies: { next: '16' } };
    expect(detectWebProject(pkg(base), '/a', ['pnpm-lock.yaml', 'node_modules'])?.command).toBe('pnpm run dev');
    expect(detectWebProject(pkg(base), '/a', ['yarn.lock', 'node_modules'])?.command).toBe('yarn dev');
    expect(detectWebProject(pkg(base), '/a', ['bun.lock', 'node_modules'])?.command).toBe('bun run dev');
  });

  it('packages not installed yet: install first, with the same package manager', () => {
    const base = { scripts: { dev: 'vite' }, devDependencies: { vite: '8' } };
    expect(detectWebProject(pkg(base), '/a', [])).toMatchObject({ needsInstall: true, command: 'npm install && npm run dev' });
    expect(detectWebProject(pkg(base), '/a', ['pnpm-lock.yaml'])?.command).toBe('pnpm install && pnpm run dev');
    expect(detectWebProject(pkg(base), '/a', ['yarn.lock'])?.command).toBe('yarn install && yarn dev');
  });

  it('Create React App uses start; the framework is named before the bundler', () => {
    expect(detectWebProject(pkg({ scripts: { start: 'react-scripts start' }, dependencies: { 'react-scripts': '5' } }), '/a', [])).toMatchObject({ script: 'start', tool: 'Create React App' });
    expect(detectWebProject(pkg({ scripts: { dev: 'astro dev' }, dependencies: { astro: '5', vite: '8' } }), '/a', [])?.tool).toBe('Astro');
  });

  it('a dev script that calls a dev tool counts, even when the tool is not listed (hoisted in a monorepo)', () => {
    expect(detectWebProject(pkg({ scripts: { dev: 'vite --port 5199' } }), '/a', ['node_modules'])).toMatchObject({ tool: 'Vite', command: 'npm run dev' });
    expect(detectWebProject(pkg({ scripts: { dev: 'next dev -p 4000' } }), '/a', [])?.tool).toBe('Next.js');
    expect(detectWebProject(pkg({ scripts: { start: 'react-scripts start' } }), '/a', [])?.tool).toBe('Create React App');
    // A word that only contains a tool name is not that tool.
    expect(detectWebProject(pkg({ scripts: { dev: 'node invite-server.js' } }), '/a', [])).toBeNull();
    expect(detectWebProject(pkg({ scripts: { dev: 'nextgen-cli run' } }), '/a', [])).toBeNull();
  });

  it('no dev tool, no serve script, or broken JSON: no dev server', () => {
    expect(detectWebProject(pkg({ scripts: { dev: 'nodemon server.js' }, dependencies: { express: '5' } }), '/a', [])).toBeNull();
    expect(detectWebProject(pkg({ scripts: { build: 'vite build' }, devDependencies: { vite: '8' } }), '/a', [])).toBeNull();
    expect(detectWebProject(pkg({ scripts: { dev: '  ' }, devDependencies: { vite: '8' } }), '/a', [])).toBeNull();
    expect(detectWebProject('{ not json', '/a', [])).toBeNull();
    expect(detectWebProject('null', '/a', [])).toBeNull();
  });

  it('without a name, the folder name is used', () => {
    expect(detectWebProject(pkg({ scripts: { dev: 'vite' }, devDependencies: { vite: '8' } }), path.join('/w', 'my-app'), [])?.name).toBe('my-app');
  });
});

describe('findWebProject', () => {
  const files: Record<string, string> = {};
  const fakeFs: WebProjectFs = {
    readFile: (p: string) => files[path.resolve(p)] ?? null,
    list: () => [],
  };
  const put = (p: string, text: string) => (files[path.resolve(p)] = text);
  const vite = pkg({ name: 'web', scripts: { dev: 'vite' }, devDependencies: { vite: '8' } });

  it('finds the nearest package.json above the file', () => {
    put('/ws/web/package.json', vite);
    put('/ws/package.json', pkg({ name: 'root', scripts: { dev: 'next dev' }, dependencies: { next: '16' } }));
    expect(findWebProject('/ws/web/src/App.tsx', '/ws', fakeFs)?.name).toBe('web');
  });

  it('a nearer package.json without a dev tool hides the outer one', () => {
    put('/m/package.json', vite);
    put('/m/tools/package.json', pkg({ name: 'tools', scripts: { dev: 'node x' } }));
    expect(findWebProject('/m/tools/page.html', '/m', fakeFs)).toBeNull();
  });

  it('does not look above the open folder', () => {
    put('/outer/package.json', vite);
    expect(findWebProject('/outer/proj/index.html', '/outer/proj', fakeFs)).toBeNull();
  });

  it('a file outside the open folder still finds its own project', () => {
    put('/else/site/package.json', vite);
    expect(findWebProject('/else/site/index.html', '/ws', fakeFs)?.dir).toBe(path.resolve('/else/site'));
  });
});

