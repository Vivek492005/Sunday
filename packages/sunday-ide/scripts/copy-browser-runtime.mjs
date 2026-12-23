/**
 * The agent browser's runtime, copied into vendor/browser-runtime for the
 * installer (electron-builder.yml ships it as resources/browser-runtime):
 *
 *   playwright-core/  Microsoft's Playwright library (Apache-2.0). It drives
 *                     the Google Chrome or Microsoft Edge already on the
 *                     computer; unlike the full `playwright` package it never
 *                     downloads a browser, and it has no dependencies.
 *   axe-core/         Deque's accessibility rules (MPL-2.0): axe.min.js, its
 *                     licences and the package.json naming its version.
 *
 * Nothing is downloaded here: both come from @sunday/browserd's own
 * dependencies, which the workspace lockfile pins. The copy must match the
 * exact version browserd declares, so the shipped library is the tested one.
 * browserd finds them through SUNDAY_PLAYWRIGHT_CORE and SUNDAY_AXE_CORE,
 * which electron/main.ts sets.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const IDE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VENDOR_DIR = path.join(IDE, 'vendor', 'browser-runtime');
const BROWSERD_PKG = path.join(IDE, '..', 'browserd', 'package.json');
// axe.min.js bundles a few small libraries; their licences are in LICENSE-3RD-PARTY.txt.
const AXE_FILES = ['axe.min.js', 'LICENSE', 'LICENSE-3RD-PARTY.txt', 'package.json'];

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** The folders of browserd's playwright-core and axe-core, and the versions browserd pins. */
export function sources(browserdPkg = BROWSERD_PKG) {
  const pkg = readJson(browserdPkg);
  const req = createRequire(browserdPkg);
  const dirOf = (name) => path.dirname(req.resolve(`${name}/package.json`));
  return {
    playwright: { dir: dirOf('playwright-core'), version: pkg.dependencies?.['playwright-core'] },
    axe: { dir: dirOf('axe-core'), version: pkg.dependencies?.['axe-core'] },
  };
}

/** True when `dir` holds the package at exactly `version`. */
function hasVersion(dir, version) {
  const file = path.join(dir, 'package.json');
  return existsSync(file) && readJson(file).version === version;
}

/**
 * Copy both into `to` (default vendor/browser-runtime). playwright-core must
 * be the exact version browserd pins; axe-core is the one browserd resolves.
 * Returns what it did, for the log and the tests.
 */
export function copyBrowserRuntime({ from = sources(), to = VENDOR_DIR } = {}) {
  const want = from.playwright.version;
  if (!want || !/^\d+\.\d+\.\d+$/.test(want)) {
    throw new Error(`@sunday/browserd must pin playwright-core to an exact version (found ${want ?? 'none'})`);
  }
  const found = readJson(path.join(from.playwright.dir, 'package.json')).version;
  if (found !== want) {
    throw new Error(`installed playwright-core is ${found}, but @sunday/browserd pins ${want}: run pnpm install`);
  }
  const axeVersion = readJson(path.join(from.axe.dir, 'package.json')).version;
  const pwDest = path.join(to, 'playwright-core');
  const axeDest = path.join(to, 'axe-core');
  if (hasVersion(pwDest, want) && hasVersion(axeDest, axeVersion) && existsSync(path.join(pwDest, 'index.mjs'))) {
    return { copied: false, playwright: want, axe: axeVersion };
  }
  // Build in a work folder and swap it in, so a stopped copy never looks complete.
  const work = `${to}.partial`;
  rmSync(work, { recursive: true, force: true });
  mkdirSync(path.join(work, 'axe-core'), { recursive: true });
  cpSync(from.playwright.dir, path.join(work, 'playwright-core'), { recursive: true, dereference: true });
  for (const f of AXE_FILES) cpSync(path.join(from.axe.dir, f), path.join(work, 'axe-core', f));
  writeFileSync(
    path.join(work, 'README.txt'),
    `The agent browser's runtime, copied by scripts/copy-browser-runtime.mjs.\n` +
      `playwright-core ${want} (Apache-2.0) and axe-core ${axeVersion} (MPL-2.0; source: https://github.com/dequelabs/axe-core).\n`,
  );
  rmSync(to, { recursive: true, force: true });
  mkdirSync(path.dirname(to), { recursive: true });
  renameSync(work, to);
  return { copied: true, playwright: want, axe: axeVersion };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const r = copyBrowserRuntime();
    console.log(
      `browser runtime ${r.copied ? 'copied' : 'up to date'}: playwright-core ${r.playwright}, axe-core ${r.axe} (${path.relative(IDE, VENDOR_DIR)})`,
    );
  } catch (err) {
    console.error(String(err?.message ?? err));
    process.exit(1);
  }
}
