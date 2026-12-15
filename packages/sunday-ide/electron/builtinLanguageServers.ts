/**
 * Built-in language servers — the same engines VS Code relies on, shipped
 * inside Sunday so code intelligence works with nothing to install:
 *
 * - TypeScript / JavaScript: `typescript-language-server` driving the
 *   bundled TypeScript `tsserver` (the program VS Code runs for TS/JS).
 *   Unlike Monaco's in-browser worker it reads the whole project:
 *   tsconfig.json, files that are not open, and types in node_modules.
 * - Python: Pyright, the open-source core of VS Code's Pylance.
 *
 * Servers run on Electron's own Node (ELECTRON_RUN_AS_NODE=1), so users need
 * no separate Node or Python tooling. The renderer only names a server key;
 * the command and script path are decided here, in the main process, so a
 * renderer can never make the IDE spawn an arbitrary program through this.
 */
import path from 'node:path';

export interface BuiltinServerSpec {
  /** Stable key; also the LSP process key (prefixed with "builtin:"). */
  key: 'typescript' | 'python';
  /** Monaco language ids this server answers for. */
  languages: string[];
  /** npm package that contains the server entry script. */
  pkg: string;
  /** Entry script, relative to the package folder. */
  entry: string;
  args: string[];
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
];

export function builtinServerForLanguage(languageId: string): BuiltinServerSpec | undefined {
  return BUILTIN_SERVERS.find((s) => s.languages.includes(languageId));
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
  /** Sent in the LSP initialize request. */
  initializationOptions: Record<string, unknown>;
}

export interface ResolveDeps {
  /** Absolute folder of an installed npm package, or throws. */
  packageDir: (pkg: string) => string;
  /** The Electron (or Node) binary that runs the server script. */
  execPath: string;
  exists: (p: string) => boolean;
}

/**
 * How to start a built-in server. Returns an error string (never throws) when
 * the package is missing, so the editor falls back to Monaco's own services.
 */
export function resolveBuiltinLaunch(
  spec: BuiltinServerSpec,
  deps: ResolveDeps,
): { ok: true; launch: BuiltinLaunch } | { ok: false; error: string } {
  let dir: string;
  try {
    dir = unpackedPath(deps.packageDir(spec.pkg));
  } catch {
    return { ok: false, error: `built-in ${spec.key} server is not installed (${spec.pkg})` };
  }
  const script = path.join(dir, spec.entry);
  if (!deps.exists(script)) return { ok: false, error: `built-in ${spec.key} server entry missing: ${script}` };

  const initializationOptions: Record<string, unknown> = {};
  if (spec.key === 'typescript') {
    // Always the TypeScript that ships with Sunday, like VS Code's default.
    let tsLib: string;
    try {
      tsLib = path.join(unpackedPath(deps.packageDir('typescript')), 'lib');
    } catch {
      return { ok: false, error: 'built-in TypeScript is not installed (typescript)' };
    }
    if (!deps.exists(path.join(tsLib, 'tsserver.js'))) {
      return { ok: false, error: `built-in tsserver missing in ${tsLib}` };
    }
    initializationOptions.tsserver = { path: tsLib };
    // Rename renames the symbol in every file. tsserver's default renames an
    // imported name only in this file, by writing `import { old as new }`.
    initializationOptions.preferences = { providePrefixAndSuffixTextForRename: false };
  }
  return {
    ok: true,
    launch: {
      command: deps.execPath,
      args: [script, ...spec.args],
      env: { ELECTRON_RUN_AS_NODE: '1' },
      initializationOptions,
    },
  };
}
