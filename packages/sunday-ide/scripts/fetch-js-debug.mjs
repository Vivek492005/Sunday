// Fetches Microsoft's standalone JavaScript debugger (the js-debug DAP server,
// MIT licensed) into vendor/js-debug, pinned by version and SHA-256. Runs
// before build and test; does nothing when the pinned copy is already there.
//
//   node scripts/fetch-js-debug.mjs
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const JS_DEBUG_VERSION = '1.151.0';
export const JS_DEBUG_SHA256 = 'e106f4b93e28240a6d02587709c9b243b866f0fa4a2db3fc44d6e7f69bef27d4';
export const JS_DEBUG_URL = `https://github.com/microsoft/vscode-js-debug/releases/download/v${JS_DEBUG_VERSION}/js-debug-dap-v${JS_DEBUG_VERSION}.tar.gz`;

const IDE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VENDOR_DIR = path.join(IDE, 'vendor', 'js-debug');
const STAMP_NAME = '.sunday-version';
const STAMP = `${JS_DEBUG_VERSION} ${JS_DEBUG_SHA256}`;
const ENTRY = path.join('src', 'dapDebugServer.js');
// js-debug is CommonJS but ships no package.json. Without one, Node takes the
// module type from the nearest parent package.json, and this IDE package is
// "type": "module", so the server would fail to load as ESM.
const MODULE_TYPE_FILE = 'package.json';
const MODULE_TYPE = '{ "type": "commonjs" }\n';

/** Throws unless buf hashes to the pinned SHA-256. */
export function verifySha256(buf, expected = JS_DEBUG_SHA256) {
  const got = createHash('sha256').update(buf).digest('hex');
  if (got !== expected) throw new Error(`js-debug checksum mismatch: expected ${expected}, got ${got}`);
}

/** Is the pinned version already unpacked in dir? */
export function isCurrent(dir = VENDOR_DIR) {
  const stamp = path.join(dir, STAMP_NAME);
  return existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === STAMP && existsSync(path.join(dir, ENTRY)) && existsSync(path.join(dir, MODULE_TYPE_FILE));
}

/** Unpack a verified archive into dir (replacing what is there). */
export function installArchive(buf, dir = VENDOR_DIR) {
  verifySha256(buf);
  const work = mkdtempSync(path.join(tmpdir(), 'sunday-js-debug-'));
  try {
    writeFileSync(path.join(work, 'js-debug.tgz'), buf);
    // Relative names only: GNU tar reads "C:\..." as a remote host.
    execFileSync('tar', ['-xzf', 'js-debug.tgz'], { cwd: work, stdio: 'ignore' });
    const unpacked = path.join(work, 'js-debug');
    if (!existsSync(path.join(unpacked, ENTRY))) throw new Error(`js-debug archive has no ${ENTRY}`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(path.dirname(dir), { recursive: true });
    cpSync(unpacked, dir, { recursive: true }); // not rename: tmp may be on another drive
    writeFileSync(path.join(dir, MODULE_TYPE_FILE), MODULE_TYPE);
    writeFileSync(path.join(dir, STAMP_NAME), `${STAMP}\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Make sure the pinned debugger is in VENDOR_DIR; returns its server entry. */
export async function ensureJsDebug({ dir = VENDOR_DIR, log = console.log } = {}) {
  if (!isCurrent(dir)) {
    log(`fetching js-debug ${JS_DEBUG_VERSION} (pinned, SHA-256 checked)`);
    const res = await fetch(JS_DEBUG_URL, { redirect: 'follow' });
    if (!res.ok) throw new Error(`could not download js-debug: HTTP ${res.status} from ${JS_DEBUG_URL}`);
    installArchive(Buffer.from(await res.arrayBuffer()), dir);
  }
  return path.join(dir, ENTRY);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  ensureJsDebug().then(
    (entry) => console.log(`js-debug ${JS_DEBUG_VERSION} ready: ${path.relative(IDE, entry)}`),
    (err) => {
      console.error(String(err?.message ?? err));
      process.exit(1);
    },
  );
}
