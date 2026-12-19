/**
 * Run Dev Server: which project a web file belongs to, and the command that
 * serves it. A page that loads compiled code (React, Vue, Svelte, TypeScript)
 * shows nothing when its files are served as they are (Go Live), so for a
 * project built with a dev tool (Vite, Next, Create React App…) the editor's
 * Run button runs the project's own dev script instead, the way a developer
 * would type `npm run dev`.
 *
 * Nothing runs here: this only reads package.json files and lists lockfiles.
 */
import path from 'node:path';

export interface WebProject {
  /** The folder with package.json: the dev server runs here. */
  dir: string;
  /** package.json "name", or the folder name. */
  name: string;
  /** The script that serves the project, e.g. "dev". */
  script: string;
  /** The package manager its lockfile names. */
  runner: 'npm' | 'pnpm' | 'yarn' | 'bun';
  /** What runs in the terminal, e.g. "npm run dev" (after an install when packages are missing). */
  command: string;
  /** No node_modules yet: the command installs the packages first. */
  needsInstall: boolean;
  /** The dev tool found in its dependencies, e.g. "Vite". */
  tool: string;
}

/** Dev tools by package name, first match wins (frameworks before bundlers). */
const DEV_TOOLS: ReadonlyArray<readonly [string, string]> = [
  ['next', 'Next.js'],
  ['nuxt', 'Nuxt'],
  ['@sveltejs/kit', 'SvelteKit'],
  ['astro', 'Astro'],
  ['@remix-run/dev', 'Remix'],
  ['gatsby', 'Gatsby'],
  ['@angular/cli', 'Angular'],
  ['react-scripts', 'Create React App'],
  ['@vue/cli-service', 'Vue CLI'],
  ['vite', 'Vite'],
  ['parcel', 'Parcel'],
  ['webpack-dev-server', 'webpack'],
];

/**
 * The same tools as their commands, for a project whose dev script calls one
 * that is not in its own package.json (a monorepo hoists it, or it is global).
 */
const DEV_COMMANDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(^|[\s;&|])next(\s|$)/, 'Next.js'],
  [/(^|[\s;&|])nuxi?(\s|$)/, 'Nuxt'],
  [/(^|[\s;&|])astro(\s|$)/, 'Astro'],
  [/(^|[\s;&|])gatsby(\s|$)/, 'Gatsby'],
  [/(^|[\s;&|])ng\s+serve\b/, 'Angular'],
  [/(^|[\s;&|])react-scripts\s+start\b/, 'Create React App'],
  [/(^|[\s;&|])vue-cli-service\s+serve\b/, 'Vue CLI'],
  [/(^|[\s;&|])vite(\s|$)/, 'Vite'],
  [/(^|[\s;&|])parcel(\s|$)/, 'Parcel'],
  [/(^|[\s;&|])webpack(-dev-server|\s+serve)\b/, 'webpack'],
];

/** Scripts that start a dev server, in the order people name them. */
const SERVE_SCRIPTS = ['dev', 'start', 'serve'] as const;

const LOCKFILES: ReadonlyArray<readonly [string, WebProject['runner']]> = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lockb', 'bun'],
  ['bun.lock', 'bun'],
  ['package-lock.json', 'npm'],
];

/**
 * The dev server of one package.json, or null when it has no dev tool or no
 * script that starts one. `files` are the names in the same folder.
 */
export function detectWebProject(pkgText: string, dir: string, files: readonly string[]): WebProject | null {
  let pkg: unknown;
  try {
    pkg = JSON.parse(pkgText);
  } catch {
    return null;
  }
  if (!pkg || typeof pkg !== 'object') return null;
  const p = pkg as { name?: unknown; scripts?: unknown; dependencies?: unknown; devDependencies?: unknown };
  const scripts = p.scripts && typeof p.scripts === 'object' ? (p.scripts as Record<string, unknown>) : {};
  const deps = {
    ...(p.dependencies && typeof p.dependencies === 'object' ? (p.dependencies as Record<string, unknown>) : {}),
    ...(p.devDependencies && typeof p.devDependencies === 'object' ? (p.devDependencies as Record<string, unknown>) : {}),
  };
  const script = SERVE_SCRIPTS.find((s) => typeof scripts[s] === 'string' && (scripts[s] as string).trim() !== '');
  if (!script) return null;
  const scriptText = String(scripts[script]);
  const tool = DEV_TOOLS.find(([pkgName]) => pkgName in deps)?.[1] ?? DEV_COMMANDS.find(([re]) => re.test(scriptText))?.[1];
  if (!tool) return null;
  const names = new Set(files.map((f) => f.toLowerCase()));
  const runner = LOCKFILES.find(([lock]) => names.has(lock))?.[1] ?? 'npm';
  const run = runner === 'yarn' ? `yarn ${script}` : `${runner} run ${script}`;
  const needsInstall = !names.has('node_modules');
  const install = runner === 'yarn' ? 'yarn install' : `${runner} install`;
  // && works in cmd.exe and POSIX shells, the shells Sunday's terminal starts (as Run File uses).
  const command = needsInstall ? `${install} && ${run}` : run;
  const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : path.basename(dir);
  return { dir, name, script, runner, command, needsInstall, tool };
}

export interface WebProjectFs {
  readFile(p: string): string | null;
  list(dir: string): string[];
}

/** How far up from the file to look for package.json when no folder bounds it. */
const MAX_LEVELS = 8;

/**
 * The web project a file belongs to: the nearest folder above it with a
 * package.json, up to `root` (the open folder) when the file is inside it.
 * The nearest package.json decides; a monorepo's top-level one is not used
 * for a package that has its own.
 */
export function findWebProject(filePath: string, root: string | null, fs: WebProjectFs): WebProject | null {
  const norm = (p: string) => path.resolve(p).toLowerCase();
  const stop = root && norm(filePath).startsWith(norm(root) + path.sep.toLowerCase()) ? norm(root) : null;
  let dir = path.dirname(path.resolve(filePath));
  for (let i = 0; i < MAX_LEVELS; i++) {
    const text = fs.readFile(path.join(dir, 'package.json'));
    if (text !== null) return detectWebProject(text, dir, fs.list(dir));
    if (stop && norm(dir) === stop) return null;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

