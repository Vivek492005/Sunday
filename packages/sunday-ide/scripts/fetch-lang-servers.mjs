// Installs language servers (Vue, Svelte, YAML, Dockerfile, Tailwind CSS, Compose) and Prettier into vendor/lang-servers with
// `npm ci`, pinned by scripts/lang-servers/package-lock.json: every package is
// checked against its integrity hash. Shipped outside app.asar (extraResources)
// so each server finds its own dependencies, as in a normal npm install:
//   - @vue/language-server 2.2.12 (MIT), run with hybridMode off, on Sunday's TypeScript
//   - svelte-language-server 0.19.2 (MIT), with svelte 5
//   - prettier 3.10.3 (MIT): Format Document for web files (electron/prettierFormat.ts)
//   - yaml-language-server 2.0.0 (MIT): YAML errors, schema checks, completion and hover
//   - dockerfile-language-server-nodejs 0.15.0 (MIT): Dockerfile errors, completion and hover
//   - @tailwindcss/language-server 0.16.0 (MIT): Tailwind class completion, hover and checks,
//     run next to the other servers, only in a folder the user allowed (it loads the project's tailwindcss)
//   - @microsoft/compose-language-service 1.0.0 (MIT): Docker Compose completion, next to the YAML server
//   - cspell-lib 10.7.0 (MIT), with its bundled dictionaries: spell check (electron/spellRunner.ts);
//     one of them, @cspell/dict-en-common-misspellings, is CC-BY-SA-4.0, shipped unmodified
// Neither gets its own TypeScript (peer dependencies are left out): Vue is told
// where Sunday's is (tsdk), Svelte finds it through NODE_PATH.
// Runs before build and test; does nothing when the pinned copy is already there.
//
//   node scripts/fetch-lang-servers.mjs
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const IDE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(IDE, 'scripts', 'lang-servers');
export const VENDOR_DIR = path.join(IDE, 'vendor', 'lang-servers');
const STAMP_NAME = '.sunday-version';

/** Server entry scripts, relative to VENDOR_DIR (see electron/builtinLanguageServers.ts). */
export const ENTRIES = [
  'node_modules/@vue/language-server/bin/vue-language-server.js',
  'node_modules/svelte-language-server/bin/server.js',
  'node_modules/prettier/index.mjs',
  'node_modules/yaml-language-server/bin/yaml-language-server',
  'node_modules/dockerfile-language-server-nodejs/bin/docker-langserver',
  'node_modules/@tailwindcss/language-server/bin/tailwindcss-language-server',
  'node_modules/@microsoft/compose-language-service/bin/docker-compose-langserver',
  'node_modules/cspell-lib/dist/lib/index.js',
];

/** The stamp names the exact manifest and lockfile the folder was installed from. */
export function stampOf(pkg, lock) {
  return createHash('sha256').update(pkg).update('\0').update(lock).digest('hex');
}

function main() {
  const pkg = readFileSync(path.join(SRC, 'package.json'));
  const lock = readFileSync(path.join(SRC, 'package-lock.json'));
  const stamp = stampOf(pkg, lock);
  const stampFile = path.join(VENDOR_DIR, STAMP_NAME);
  if (existsSync(stampFile) && readFileSync(stampFile, 'utf8') === stamp && ENTRIES.every((e) => existsSync(path.join(VENDOR_DIR, e)))) {
    console.log('lang-servers: pinned copy present');
    return;
  }
  const tmp = `${VENDOR_DIR}.tmp`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  copyFileSync(path.join(SRC, 'package.json'), path.join(tmp, 'package.json'));
  copyFileSync(path.join(SRC, 'package-lock.json'), path.join(tmp, 'package-lock.json'));
  // npm ci installs exactly the lockfile and fails on any integrity mismatch.
  // No install scripts run; peers (TypeScript) are left out. A fixed command
  // string: nothing from outside reaches the shell.
  execSync('npm ci --omit=dev --omit=peer --ignore-scripts --no-audit --no-fund --no-update-notifier', { cwd: tmp, stdio: 'inherit' });
  for (const e of ENTRIES) {
    if (!existsSync(path.join(tmp, e))) throw new Error(`lang-servers: missing after install: ${e}`);
  }
  writeFileSync(path.join(tmp, STAMP_NAME), stamp);
  rmSync(VENDOR_DIR, { recursive: true, force: true });
  renameSync(tmp, VENDOR_DIR);
  console.log(`lang-servers: installed into ${path.relative(IDE, VENDOR_DIR)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
