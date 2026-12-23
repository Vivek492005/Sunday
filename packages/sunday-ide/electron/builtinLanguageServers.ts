/**
 * Built-in language servers — the same engines VS Code relies on, shipped
 * inside Sunday so code intelligence works with nothing to install:
 *
 * - TypeScript / JavaScript: `typescript-language-server` driving the
 *   bundled TypeScript `tsserver` (the program VS Code runs for TS/JS).
 *   Unlike Monaco's in-browser worker it reads the whole project:
 *   tsconfig.json, files that are not open, and types in node_modules.
 * - Python: Pyright, the open-source core of VS Code's Pylance.
 * - HTML, CSS/SCSS/Less and JSON: VS Code's own language servers, as packaged
 *   by the community `vscode-langservers-extracted` (MIT, code from VS Code).
 * - YAML: Red Hat's `yaml-language-server` (MIT), the server of VS Code's
 *   YAML extension: syntax errors, and schemas from SchemaStore.org (GitHub
 *   Actions, Docker Compose, Kubernetes...) for errors, hover and completion.
 * - Dockerfile: `dockerfile-language-server-nodejs` (MIT), the server of VS
 *   Code's Docker extension.
 * - Shell scripts: `bash-language-server` (MIT), the server of the Bash IDE
 *   extension. shellcheck and shfmt are used when installed (found on PATH);
 *   explainshell is never asked, so nothing is sent anywhere.
 * - MDX: `@mdx-js/language-server` (MIT), the server of the MDX extension.
 *   It runs no project code (built-in syntax extensions only).
 * - Astro: `@astrojs/language-server` (MIT), the server of Astro's own
 *   extension, on Sunday's TypeScript. Prisma: `@prisma/language-server`
 *   (Apache-2.0), the server of Prisma's extension. Both can load the
 *   project's code (Astro: Prettier and framework plugins; Prisma: its
 *   prisma.config.ts), so they start everywhere but load it only in a folder
 *   the user allowed (Sunday's start scripts in scripts/lang-servers/sunday).
 *
 * Companions run next to a language's own server, for some files only
 * (lspProtocol.ts says which): Tailwind CSS IntelliSense's server
 * (`@tailwindcss/language-server`, MIT) in a Tailwind project, and
 * Microsoft's Compose service (`@microsoft/compose-language-service`, MIT) in
 * Docker Compose files. Tailwind's loads the project's own tailwindcss and
 * config, so it starts only in a folder the user allowed, without credentials
 * in its environment.
 *
 * Servers run on Electron's own Node (ELECTRON_RUN_AS_NODE=1), so users need
 * no separate Node or Python tooling. The renderer only names a server key;
 * the command and script path are decided here, in the main process, so a
 * renderer can never make the IDE spawn an arbitrary program through this.
 */
import path from 'node:path';

export type BuiltinServerKey =
  | 'typescript'
  | 'python'
  | 'html'
  | 'css'
  | 'json'
  | 'vue'
  | 'svelte'
  | 'yaml'
  | 'dockerfile'
  | 'tailwind'
  | 'compose'
  | 'bash'
  | 'mdx'
  | 'astro'
  | 'prisma';

export interface BuiltinServerSpec {
  /** Stable key; also the LSP process key (prefixed with "builtin:"). */
  key: BuiltinServerKey;
  /** Monaco language ids this server answers for. */
  languages: string[];
  /** npm package that contains the server entry script. */
  pkg: string;
  /** Entry script, relative to the package folder. */
  entry: string;
  /**
   * A single-file build of the server, relative to dist-electron (made by
   * scripts/build-electron.mjs). Used when present: the packaged app cannot
   * resolve a server's own dependencies from outside app.asar.
   */
  bundle?: string;
  /**
   * Entry script inside vendor/lang-servers (scripts/fetch-lang-servers.mjs),
   * shipped outside app.asar so the server finds its own dependencies.
   */
  vendor?: string;
  args: string[];
  /** Runs next to a language's own server, never instead of it. */
  companion?: boolean;
  /** Loads the project's own code: started only in a folder the user allowed. */
  runsProjectCode?: boolean;
  /**
   * Can load the project's own code (plugins, a config script): starts in any
   * folder, and loads it only in one the user allowed (SUNDAY_PROJECT_CODE=1).
   */
  optionalProjectCode?: boolean;
}

export const BUILTIN_SERVERS: readonly BuiltinServerSpec[] = [
  {
    key: 'typescript',
    languages: ['typescript', 'javascript'],
    pkg: 'typescript-language-server',
    entry: 'lib/cli.mjs',
    args: ['--stdio'],
  },
  {
    key: 'python',
    languages: ['python'],
    pkg: 'pyright',
    entry: 'langserver.index.js',
    args: ['--stdio'],
  },
  {
    key: 'html',
    languages: ['html'],
    pkg: 'vscode-langservers-extracted',
    entry: 'bin/vscode-html-language-server',
    bundle: 'lsp/html-server.cjs',
    args: ['--stdio'],
  },
  {
    key: 'css',
    languages: ['css', 'scss', 'less'],
    pkg: 'vscode-langservers-extracted',
    entry: 'bin/vscode-css-language-server',
    bundle: 'lsp/css-server.cjs',
    args: ['--stdio'],
  },
  {
    key: 'json',
    languages: ['json'],
    pkg: 'vscode-langservers-extracted',
    entry: 'bin/vscode-json-language-server',
    bundle: 'lsp/json-server.cjs',
    args: ['--stdio'],
  },
  {
    // @vue/language-server 2.2 (MIT) with hybridMode off: it answers for the
    // whole .vue file itself, on Sunday's TypeScript (tsdk).
    key: 'vue',
    languages: ['vue'],
    pkg: '@vue/language-server',
    entry: 'bin/vue-language-server.js',
    vendor: 'node_modules/@vue/language-server/bin/vue-language-server.js',
    args: ['--stdio'],
  },
  {
    // svelte-language-server (MIT) with svelte 5; TypeScript through NODE_PATH.
    key: 'svelte',
    languages: ['svelte'],
    pkg: 'svelte-language-server',
    entry: 'bin/server.js',
    vendor: 'node_modules/svelte-language-server/bin/server.js',
    args: ['--stdio'],
  },
  {
    // Schema files come through Sunday (vscode/content): see schemaFetch.ts.
    key: 'yaml',
    languages: ['yaml'],
    pkg: 'yaml-language-server',
    entry: 'bin/yaml-language-server',
    vendor: 'node_modules/yaml-language-server/bin/yaml-language-server',
    args: ['--stdio'],
  },
  {
    key: 'dockerfile',
    languages: ['dockerfile'],
    pkg: 'dockerfile-language-server-nodejs',
    entry: 'bin/docker-langserver',
    vendor: 'node_modules/dockerfile-language-server-nodejs/bin/docker-langserver',
    args: ['--stdio'],
  },
  {
    key: 'tailwind',
    languages: ['html', 'css', 'scss', 'less', 'javascript', 'typescript', 'vue', 'svelte', 'markdown'],
    pkg: '@tailwindcss/language-server',
    entry: 'bin/tailwindcss-language-server',
    vendor: 'node_modules/@tailwindcss/language-server/bin/tailwindcss-language-server',
    args: ['--stdio'],
    companion: true,
    runsProjectCode: true,
  },
  {
    key: 'compose',
    languages: ['yaml'],
    pkg: '@microsoft/compose-language-service',
    entry: 'bin/docker-compose-langserver',
    vendor: 'node_modules/@microsoft/compose-language-service/bin/docker-compose-langserver',
    args: ['--stdio'],
    companion: true,
  },
  {
    key: 'bash',
    languages: ['shell'],
    pkg: 'bash-language-server',
    entry: 'out/cli.js',
    vendor: 'node_modules/bash-language-server/out/cli.js',
    args: ['start'],
  },
  {
    key: 'mdx',
    languages: ['mdx'],
    pkg: '@mdx-js/language-server',
    entry: 'lib/index.js',
    vendor: 'node_modules/@mdx-js/language-server/lib/index.js',
    args: ['--stdio'],
  },
  {
    key: 'astro',
    languages: ['astro'],
    pkg: '@astrojs/language-server',
    entry: 'bin/nodeServer.js',
    vendor: 'sunday/sunday-astro-server.cjs',
    args: ['--stdio'],
    optionalProjectCode: true,
  },
  {
    key: 'prisma',
    languages: ['prisma'],
    pkg: '@prisma/language-server',
    entry: 'dist/bin.js',
    vendor: 'sunday/sunday-prisma-server.cjs',
    args: ['--stdio'],
    optionalProjectCode: true,
  },
];

/**
 * What the Bash server is told (its workspace/configuration section): never
 * explainshell (it would send the command under the cursor to a web
 * service), and shellcheck and shfmt by absolute path (found on PATH's
 * absolute folders) or not at all. Windows needs an .exe: a .cmd cannot be
 * started directly.
 */
export function bashServerConfiguration(find: (bin: string) => string | null, platform: NodeJS.Platform): { bashIde: Record<string, unknown> } {
  const tool = (bin: string): string => {
    const found = find(bin);
    if (!found) return '';
    return platform === 'win32' && !/\.exe$/i.test(found) ? '' : found;
  };
  return {
    bashIde: {
      explainshellEndpoint: '',
      shellcheckPath: tool('shellcheck'),
      shfmt: { path: tool('shfmt') },
      backgroundAnalysisMaxFiles: 500,
      globPattern: '**/*@(.sh|.inc|.bash|.command)',
    },
  };
}

/** A language's own built-in server (never a companion). */
export function builtinServerForLanguage(languageId: string): BuiltinServerSpec | undefined {
  return BUILTIN_SERVERS.find((s) => !s.companion && s.languages.includes(languageId));
}

/**
 * Whether a folder, or one above it up to the workspace folder, is a
 * Tailwind CSS project (a monorepo keeps it in packages/web, say). Outside the
 * workspace folder it never is.
 */
export function isInTailwindProject(
  dir: string,
  root: string,
  deps: { exists(file: string): boolean; readText(file: string): string | null },
): boolean {
  if (!dir || !root) return false;
  const top = path.resolve(root);
  let d = path.resolve(dir);
  const rel = path.relative(top, d);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  for (;;) {
    if (isTailwindProject(d, deps)) return true;
    if (path.relative(top, d) === '') return false;
    const up = path.dirname(d);
    if (up === d) return false;
    d = up;
  }
}

/**
 * The folder a server must be allowed to run project code in before it
 * starts, or null when it may start (it runs no project code, or the folder
 * is allowed). With no folder open it never starts.
 */
export function projectCodeGate(
  spec: Pick<BuiltinServerSpec, 'runsProjectCode'> | undefined,
  cwd: unknown,
  isAllowed: (folder: string) => boolean,
): string | null {
  if (!spec?.runsProjectCode) return null;
  const folder = typeof cwd === 'string' ? cwd : '';
  return folder && path.isAbsolute(folder) && isAllowed(folder) ? null : folder;
}

/** Config files that make a folder a Tailwind CSS project. */
export const TAILWIND_CONFIG_FILES = ['tailwind.config.js', 'tailwind.config.cjs', 'tailwind.config.mjs', 'tailwind.config.ts'];

/**
 * A Tailwind CSS project: its package.json lists tailwindcss (or a Tailwind
 * plugin for a bundler), or it has a tailwind.config file. Read-only checks;
 * nothing of the project runs.
 */
export function isTailwindProject(folder: string, deps: { exists(file: string): boolean; readText(file: string): string | null }): boolean {
  if (!folder) return false;
  if (TAILWIND_CONFIG_FILES.some((n) => deps.exists(path.join(folder, n)))) return true;
  const text = deps.readText(path.join(folder, 'package.json'));
  if (text === null) return false;
  try {
    const pkg = JSON.parse(text) as { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> };
    const names = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
    return names.some((n) => n === 'tailwindcss' || n.startsWith('@tailwindcss/'));
  } catch {
    return false;
  }
}

export function builtinServerByKey(key: string): BuiltinServerSpec | undefined {
  return BUILTIN_SERVERS.find((s) => s.key === key);
}

/**
 * Packaged apps keep these packages in `app.asar.unpacked` (see asarUnpack in
 * electron-builder.yml): language servers start child processes and read
 * thousands of files, which is unreliable from inside the asar archive.
 */
export function unpackedPath(p: string): string {
  return p.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
}

/**
 * Folder of an installed package, found along Node's own node_modules search
 * paths. Avoids require.resolve('<pkg>/package.json'), which fails for
 * packages whose "exports" map does not list package.json.
 */
export function findPackageDir(
  pkg: string,
  searchPaths: (pkg: string) => string[],
  exists: (p: string) => boolean,
): string {
  for (const base of searchPaths(pkg)) {
    const dir = path.join(base, pkg);
    if (exists(path.join(dir, 'package.json'))) return dir;
  }
  throw new Error(`package not found: ${pkg}`);
}

export interface BuiltinLaunch {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** Start it without Sunday's credentials in its environment (every built-in server). */
  cleanEnv?: boolean;
  /** Sent in the LSP initialize request. */
  initializationOptions: Record<string, unknown>;
}

export interface ResolveDeps {
  /** Absolute folder of an installed npm package, or throws. */
  packageDir: (pkg: string) => string;
  /** The Electron (or Node) binary that runs the server script. */
  execPath: string;
  exists: (p: string) => boolean;
  /** Folder of the built main process (dist-electron), where bundles live. */
  bundleDir?: string;
  /** vendor/lang-servers in development, resources/lang-servers when packaged. */
  langServersDir?: string;
}

/**
 * How to start a built-in server. Returns an error string (never throws) when
 * the package is missing, so the editor falls back to Monaco's own services.
 */
export function resolveBuiltinLaunch(
  spec: BuiltinServerSpec,
  deps: ResolveDeps,
): { ok: true; launch: BuiltinLaunch } | { ok: false; error: string } {
  const bundled = spec.bundle && deps.bundleDir ? unpackedPath(path.join(deps.bundleDir, spec.bundle)) : null;
  let script: string;
  if (spec.vendor) {
    script = deps.langServersDir ? path.join(deps.langServersDir, spec.vendor) : '';
    if (!script || !deps.exists(script)) {
      return { ok: false, error: `built-in ${spec.key} server is not installed (${spec.pkg}; scripts/fetch-lang-servers.mjs)` };
    }
  } else if (bundled && deps.exists(bundled)) {
    script = bundled;
  } else {
    let dir: string;
    try {
      dir = unpackedPath(deps.packageDir(spec.pkg));
    } catch {
      return { ok: false, error: `built-in ${spec.key} server is not installed (${spec.pkg})` };
    }
    script = path.join(dir, spec.entry);
    if (!deps.exists(script)) return { ok: false, error: `built-in ${spec.key} server entry missing: ${script}` };
  }

  const initializationOptions: Record<string, unknown> = {};
  const env: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1' };
  // TypeScript, Vue and Svelte all use the TypeScript that ships with Sunday.
  let tsLib = '';
  if (spec.key === 'typescript' || spec.key === 'vue' || spec.key === 'svelte' || spec.key === 'astro') {
    try {
      tsLib = path.join(unpackedPath(deps.packageDir('typescript')), 'lib');
    } catch {
      return { ok: false, error: 'built-in TypeScript is not installed (typescript)' };
    }
    if (!deps.exists(path.join(tsLib, 'tsserver.js'))) {
      return { ok: false, error: `built-in tsserver missing in ${tsLib}` };
    }
  }
  if (spec.key === 'vue') initializationOptions.typescript = { tsdk: tsLib };
  if (spec.key === 'vue') initializationOptions.vue = { hybridMode: false };
  if (spec.key === 'astro') initializationOptions.typescript = { tsdk: tsLib };
  // The Svelte server requires 'typescript' itself: point Node at the folder
  // that holds Sunday's (the packaged lang-servers folder has none of its own).
  if (spec.key === 'svelte') env.NODE_PATH = path.dirname(path.dirname(tsLib));
  if (spec.key === 'typescript') {
    // Always the TypeScript that ships with Sunday, like VS Code's default.
    initializationOptions.tsserver = { path: tsLib };
    // Rename renames the symbol in every file. tsserver's default renames an
    // imported name only in this file, by writing `import { old as new }`.
    initializationOptions.preferences = { providePrefixAndSuffixTextForRename: false };
  }
  // VS Code's HTML/CSS/JSON servers offer Format Document only when asked to;
  // the HTML one also answers for <style> and <script> blocks inside a page.
  if (spec.key === 'html' || spec.key === 'css' || spec.key === 'json') initializationOptions.provideFormatter = true;
  if (spec.key === 'html') initializationOptions.embeddedLanguages = { css: true, javascript: true };
  return {
    ok: true,
    launch: {
      command: deps.execPath,
      args: [script, ...spec.args],
      env,
      // No built-in server gets Sunday's credentials: none needs them, and
      // some read the project's files and settings.
      cleanEnv: true,
      initializationOptions,
    },
  };
}
