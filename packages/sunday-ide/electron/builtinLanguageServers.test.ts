import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  bashServerConfiguration,
  BUILTIN_SERVERS,
  builtinServerByKey,
  builtinServerForLanguage,
  findPackageDir,
  isInTailwindProject,
  isTailwindProject,
  projectCodeGate,
  resolveBuiltinLaunch,
  unpackedPath,
} from './builtinLanguageServers.js';

const root = path.join(path.sep === '\\' ? 'C:\\' : '/', 'app', 'node_modules');
const pkgs: Record<string, string> = {
  'typescript-language-server': path.join(root, 'typescript-language-server'),
  typescript: path.join(root, 'typescript'),
  pyright: path.join(root, 'pyright'),
};
const files = new Set([
  path.join(pkgs['typescript-language-server'], 'lib', 'cli.mjs'),
  path.join(pkgs.typescript, 'lib', 'tsserver.js'),
  path.join(pkgs.pyright, 'langserver.index.js'),
]);
const deps = (over: Partial<Parameters<typeof resolveBuiltinLaunch>[1]> = {}) => ({
  packageDir: (p: string) => {
    if (!pkgs[p]) throw new Error('not found');
    return pkgs[p];
  },
  execPath: '/electron',
  exists: (p: string) => files.has(p),
  ...over,
});

describe('built-in server table', () => {
  it('serves TS and JS from one tsserver, and Python from Pyright', () => {
    expect(builtinServerForLanguage('typescript')?.key).toBe('typescript');
    expect(builtinServerForLanguage('javascript')?.key).toBe('typescript');
    expect(builtinServerForLanguage('python')?.key).toBe('python');
    expect(builtinServerForLanguage('rust')).toBeUndefined();
    expect(builtinServerByKey('python')?.pkg).toBe('pyright');
    expect(builtinServerByKey('/bin/sh')).toBeUndefined();
    expect(new Set(BUILTIN_SERVERS.map((s) => s.key)).size).toBe(BUILTIN_SERVERS.length);
  });
});

describe('resolveBuiltinLaunch', () => {
  it('runs the TypeScript server on Electron’s Node with the bundled tsserver', () => {
    const res = resolveBuiltinLaunch(builtinServerByKey('typescript')!, deps());
    expect(res).toEqual({
      ok: true,
      launch: {
        command: '/electron',
        args: [path.join(pkgs['typescript-language-server'], 'lib', 'cli.mjs'), '--stdio'],
        env: { ELECTRON_RUN_AS_NODE: '1' },
        cleanEnv: true,
        initializationOptions: {
          tsserver: { path: path.join(pkgs.typescript, 'lib') },
          preferences: { providePrefixAndSuffixTextForRename: false },
        },
      },
    });
  });

  it('runs Pyright without extra options', () => {
    const res = resolveBuiltinLaunch(builtinServerByKey('python')!, deps());
    expect(res.ok && res.launch.args).toEqual([path.join(pkgs.pyright, 'langserver.index.js'), '--stdio']);
    expect(res.ok && res.launch.initializationOptions).toEqual({});
  });

  it('reports a missing package instead of throwing', () => {
    const res = resolveBuiltinLaunch(builtinServerByKey('python')!, deps({ packageDir: () => {
      throw new Error('nope');
    } }));
    expect(res).toEqual({ ok: false, error: 'built-in python server is not installed (pyright)' });
  });

  it('refuses to start the TypeScript server without tsserver', () => {
    const res = resolveBuiltinLaunch(
      builtinServerByKey('typescript')!,
      deps({ exists: (p) => files.has(p) && !p.endsWith('tsserver.js') }),
    );
    expect(res.ok).toBe(false);
    expect(!res.ok && res.error).toMatch(/tsserver missing/);
  });
});

describe('Vue and Svelte servers (vendor/lang-servers)', () => {
  const vendorDir = path.join(path.sep === '\\' ? 'C:\\' : '/', 'res', 'lang-servers');
  const vueEntry = path.join(vendorDir, 'node_modules', '@vue', 'language-server', 'bin', 'vue-language-server.js');
  const svelteEntry = path.join(vendorDir, 'node_modules', 'svelte-language-server', 'bin', 'server.js');
  const withVendor = (extra: string[] = [vueEntry, svelteEntry]) =>
    deps({ langServersDir: vendorDir, exists: (p) => files.has(p) || extra.includes(p) });

  it('answers for .vue and .svelte files', () => {
    expect(builtinServerForLanguage('vue')?.key).toBe('vue');
    expect(builtinServerForLanguage('svelte')?.key).toBe('svelte');
  });

  it('runs Vue with hybrid mode off, on the TypeScript Sunday ships', () => {
    const res = resolveBuiltinLaunch(builtinServerByKey('vue')!, withVendor());
    expect(res).toEqual({
      ok: true,
      launch: {
        command: '/electron',
        args: [vueEntry, '--stdio'],
        env: { ELECTRON_RUN_AS_NODE: '1' },
        cleanEnv: true,
        initializationOptions: { typescript: { tsdk: path.join(pkgs.typescript, 'lib') }, vue: { hybridMode: false } },
      },
    });
  });

  it('runs Svelte with NODE_PATH at the folder that holds Sunday\'s TypeScript', () => {
    const res = resolveBuiltinLaunch(builtinServerByKey('svelte')!, withVendor());
    expect(res.ok && res.launch.args).toEqual([svelteEntry, '--stdio']);
    expect(res.ok && res.launch.env).toEqual({ ELECTRON_RUN_AS_NODE: '1', NODE_PATH: root });
  });

  it('says how to install them when the vendor folder is missing', () => {
    const res = resolveBuiltinLaunch(builtinServerByKey('vue')!, withVendor([]));
    expect(res).toEqual({ ok: false, error: 'built-in vue server is not installed (@vue/language-server; scripts/fetch-lang-servers.mjs)' });
    const noDir = resolveBuiltinLaunch(builtinServerByKey('svelte')!, deps());
    expect(noDir.ok).toBe(false);
  });
});

describe('YAML and Dockerfile servers (vendor/lang-servers)', () => {
  const vendorDir = path.join(path.sep === '\\' ? 'C:\\' : '/', 'res', 'lang-servers');
  const yamlEntry = path.join(vendorDir, 'node_modules', 'yaml-language-server', 'bin', 'yaml-language-server');
  const dockerEntry = path.join(vendorDir, 'node_modules', 'dockerfile-language-server-nodejs', 'bin', 'docker-langserver');
  const withVendor = (extra: string[] = [yamlEntry, dockerEntry]) =>
    deps({ langServersDir: vendorDir, exists: (p) => files.has(p) || extra.includes(p) });

  it('answers for YAML files and Dockerfiles', () => {
    expect(builtinServerForLanguage('yaml')?.key).toBe('yaml');
    expect(builtinServerForLanguage('dockerfile')?.key).toBe('dockerfile');
  });

  it('runs both from the vendor folder on Electron\'s Node, with no TypeScript and no options', () => {
    for (const [key, entry] of [['yaml', yamlEntry], ['dockerfile', dockerEntry]] as const) {
      expect(resolveBuiltinLaunch(builtinServerByKey(key)!, withVendor())).toEqual({
        ok: true,
        launch: { command: '/electron', args: [entry, '--stdio'], env: { ELECTRON_RUN_AS_NODE: '1' }, cleanEnv: true, initializationOptions: {} },
      });
    }
  });

  it('says how to install them when the vendor folder is missing', () => {
    expect(resolveBuiltinLaunch(builtinServerByKey('yaml')!, withVendor([]))).toEqual({
      ok: false,
      error: 'built-in yaml server is not installed (yaml-language-server; scripts/fetch-lang-servers.mjs)',
    });
  });
});

describe('companion servers (Tailwind CSS, Docker Compose)', () => {
  const vendorDir = path.join(path.sep === '\\' ? 'C:\\' : '/', 'res', 'lang-servers');
  const twEntry = path.join(vendorDir, 'node_modules', '@tailwindcss', 'language-server', 'bin', 'tailwindcss-language-server');
  const coEntry = path.join(vendorDir, 'node_modules', '@microsoft', 'compose-language-service', 'bin', 'docker-compose-langserver');
  const withVendor = () => deps({ langServersDir: vendorDir, exists: (p) => files.has(p) || p === twEntry || p === coEntry });

  it("are never a language's own server", () => {
    expect(BUILTIN_SERVERS.filter((s) => s.companion).map((s) => s.key)).toEqual(['tailwind', 'compose']);
    expect(builtinServerForLanguage('html')?.key).toBe('html');
    expect(builtinServerForLanguage('css')?.key).toBe('css');
    expect(builtinServerForLanguage('yaml')?.key).toBe('yaml');
    // Markdown has no server of its own: Tailwind runs next to nothing, it never becomes one.
    expect(builtinServerForLanguage('markdown')).toBeUndefined();
  });

  it('Tailwind runs project code only in an allowed folder; no server gets credentials', () => {
    const tw = resolveBuiltinLaunch(builtinServerByKey('tailwind')!, withVendor());
    expect(tw).toMatchObject({ ok: true, launch: { args: [twEntry, '--stdio'], cleanEnv: true } });
    const co = resolveBuiltinLaunch(builtinServerByKey('compose')!, withVendor());
    expect(co).toMatchObject({ ok: true, launch: { args: [coEntry, '--stdio'] } });
    expect(co.ok && co.launch.cleanEnv).toBe(true);

    const folder = path.resolve(path.sep === '\\' ? 'C:\\proj' : '/proj');
    const spec = builtinServerByKey('tailwind');
    expect(projectCodeGate(spec, folder, () => false)).toBe(folder);
    expect(projectCodeGate(spec, folder, () => true)).toBeNull();
    expect(projectCodeGate(spec, '', () => true)).toBe('');
    expect(projectCodeGate(spec, 'proj', () => true)).toBe('proj');
    expect(projectCodeGate(builtinServerByKey('compose'), folder, () => false)).toBeNull();
    expect(projectCodeGate(builtinServerByKey('html'), folder, () => false)).toBeNull();
  });

  it('knows a Tailwind project by its package.json or its config file, reading only', () => {
    const folder = path.resolve(path.sep === '\\' ? 'C:\\site' : '/site');
    const texts = new Map<string, string>();
    const d = { exists: (f: string) => texts.has(f), readText: (f: string) => texts.get(f) ?? null };
    const pkg = path.join(folder, 'package.json');
    expect(isTailwindProject(folder, d)).toBe(false);
    texts.set(pkg, '{ "dependencies": { "react": "19.0.0" } }');
    expect(isTailwindProject(folder, d)).toBe(false);
    texts.set(pkg, '{ "devDependencies": { "tailwindcss": "^4.1.0" } }');
    expect(isTailwindProject(folder, d)).toBe(true);
    texts.set(pkg, '{ "devDependencies": { "@tailwindcss/vite": "^4.1.0" } }');
    expect(isTailwindProject(folder, d)).toBe(true);
    texts.set(pkg, 'not json');
    expect(isTailwindProject(folder, d)).toBe(false);
    texts.set(path.join(folder, 'tailwind.config.ts'), 'export default {}');
    expect(isTailwindProject(folder, d)).toBe(true);
    expect(isTailwindProject('', d)).toBe(false);
  });

  it('finds the Tailwind project a file is in, up to the workspace folder (a package in a monorepo)', () => {
    const ws = path.resolve(path.sep === '\\' ? 'C:\\repo' : '/repo');
    const web = path.join(ws, 'packages', 'web');
    const texts = new Map<string, string>([[path.join(web, 'package.json'), '{ "devDependencies": { "tailwindcss": "^4" } }']]);
    const d = { exists: (f: string) => texts.has(f), readText: (f: string) => texts.get(f) ?? null };
    expect(isInTailwindProject(path.join(web, 'src', 'components'), ws, d)).toBe(true);
    expect(isInTailwindProject(web, ws, d)).toBe(true);
    expect(isInTailwindProject(path.join(ws, 'packages', 'api'), ws, d)).toBe(false);
    expect(isInTailwindProject(ws, ws, d)).toBe(false);
    // Never above or outside the workspace folder.
    expect(isInTailwindProject(path.join(web, 'src'), path.join(web, 'src'), d)).toBe(false);
    expect(isInTailwindProject(web, path.join(ws, 'other'), d)).toBe(false);
    expect(isInTailwindProject('', ws, d)).toBe(false);
  });
});

describe('packaged paths', () => {
  it('points into app.asar.unpacked', () => {
    expect(unpackedPath('C:\\Sunday\\resources\\app.asar\\node_modules\\pyright')).toBe(
      'C:\\Sunday\\resources\\app.asar.unpacked\\node_modules\\pyright',
    );
    expect(unpackedPath('/opt/Sunday/resources/app.asar/node_modules/pyright')).toBe(
      '/opt/Sunday/resources/app.asar.unpacked/node_modules/pyright',
    );
    // Dev checkouts are left alone.
    expect(unpackedPath('/home/me/sunday/node_modules/pyright')).toBe('/home/me/sunday/node_modules/pyright');
  });

  it('finds a package along the search paths', () => {
    const found = findPackageDir('pyright', () => ['/a/node_modules', root], (p) =>
      p === path.join(pkgs.pyright, 'package.json'),
    );
    expect(found).toBe(pkgs.pyright);
    expect(() => findPackageDir('missing', () => [root], () => false)).toThrow('package not found: missing');
  });
});

describe('Bash, MDX, Astro and Prisma servers (vendor/lang-servers)', () => {
  const vendorDir = path.join(path.sep === '\\' ? 'C:\\' : '/', 'res', 'lang-servers');
  const entries = {
    bash: path.join(vendorDir, 'node_modules', 'bash-language-server', 'out', 'cli.js'),
    mdx: path.join(vendorDir, 'node_modules', '@mdx-js', 'language-server', 'lib', 'index.js'),
    astro: path.join(vendorDir, 'sunday', 'sunday-astro-server.cjs'),
    prisma: path.join(vendorDir, 'sunday', 'sunday-prisma-server.cjs'),
  };
  const withVendor = (extra: string[] = Object.values(entries)) => deps({ langServersDir: vendorDir, exists: (p) => files.has(p) || extra.includes(p) });

  it('answers for shell scripts, MDX, Astro and Prisma files', () => {
    expect(builtinServerForLanguage('shell')?.key).toBe('bash');
    expect(builtinServerForLanguage('mdx')?.key).toBe('mdx');
    expect(builtinServerForLanguage('astro')?.key).toBe('astro');
    expect(builtinServerForLanguage('prisma')?.key).toBe('prisma');
  });

  it("run from the vendor folder on Electron's Node, without credentials", () => {
    const bash = resolveBuiltinLaunch(builtinServerByKey('bash')!, withVendor());
    expect(bash).toEqual({
      ok: true,
      launch: { command: '/electron', args: [entries.bash, 'start'], env: { ELECTRON_RUN_AS_NODE: '1' }, cleanEnv: true, initializationOptions: {} },
    });
    const mdx = resolveBuiltinLaunch(builtinServerByKey('mdx')!, withVendor());
    expect(mdx).toMatchObject({ ok: true, launch: { args: [entries.mdx, '--stdio'], cleanEnv: true, initializationOptions: {} } });
  });

  it("Astro and Prisma start through Sunday's scripts; Astro on the TypeScript Sunday ships", () => {
    const astro = resolveBuiltinLaunch(builtinServerByKey('astro')!, withVendor());
    expect(astro).toMatchObject({
      ok: true,
      launch: { args: [entries.astro, '--stdio'], cleanEnv: true, initializationOptions: { typescript: { tsdk: path.join(pkgs.typescript, 'lib') } } },
    });
    const prisma = resolveBuiltinLaunch(builtinServerByKey('prisma')!, withVendor());
    expect(prisma).toMatchObject({ ok: true, launch: { args: [entries.prisma, '--stdio'], cleanEnv: true, initializationOptions: {} } });
  });

  it('ask before project code runs (optional): they start either way, and never block', () => {
    for (const key of ['astro', 'prisma']) {
      const spec = builtinServerByKey(key)!;
      expect(spec.optionalProjectCode).toBe(true);
      // The gate that blocks a start is for servers that must run project code (Tailwind).
      expect(projectCodeGate(spec, path.resolve('proj'), () => false)).toBeNull();
    }
    for (const key of ['bash', 'mdx']) expect(builtinServerByKey(key)!.optionalProjectCode).toBeFalsy();
  });

  it('says how to install them when the vendor folder is missing', () => {
    expect(resolveBuiltinLaunch(builtinServerByKey('prisma')!, withVendor([]))).toEqual({
      ok: false,
      error: 'built-in prisma server is not installed (@prisma/language-server; scripts/fetch-lang-servers.mjs)',
    });
  });
});

describe('bashServerConfiguration', () => {
  it('never uses explainshell, and gives shellcheck and shfmt by absolute path', () => {
    const found: Record<string, string> = { shellcheck: '/usr/bin/shellcheck', shfmt: '/usr/local/bin/shfmt' };
    expect(bashServerConfiguration((b) => found[b] ?? null, 'linux')).toEqual({
      bashIde: {
        explainshellEndpoint: '',
        shellcheckPath: '/usr/bin/shellcheck',
        shfmt: { path: '/usr/local/bin/shfmt' },
        backgroundAnalysisMaxFiles: 500,
        globPattern: '**/*@(.sh|.inc|.bash|.command)',
      },
    });
  });

  it('turns a tool off when it is missing, or is not an .exe on Windows', () => {
    const win = bashServerConfiguration((b) => (b === 'shellcheck' ? 'C:\\tools\\shellcheck.exe' : 'C:\\npm\\shfmt.cmd'), 'win32').bashIde;
    expect(win.shellcheckPath).toBe('C:\\tools\\shellcheck.exe');
    expect(win.shfmt).toEqual({ path: '' });
    const none = bashServerConfiguration(() => null, 'darwin').bashIde;
    expect([none.shellcheckPath, none.shfmt, none.explainshellEndpoint]).toEqual(['', { path: '' }, '']);
  });
});
