// Fetches Ruff (Astral, MIT licensed), the Python formatter behind Format
// Document and format-on-save for .py files, into vendor/ruff. Each platform's
// archive is pinned by version and SHA-256 (the values Ruff publishes next to
// each release asset), and so is the licence text. Runs before build and test;
// does nothing when the pinned copy is already there. On a platform with no
// pinned archive it does nothing, and Sunday falls back to a ruff on PATH.
//
//   node scripts/fetch-ruff.mjs
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { download } from './download.mjs';

export const RUFF_VERSION = '0.17.6';
const RELEASE = `https://github.com/astral-sh/ruff/releases/download/${RUFF_VERSION}`;

/** platform-arch -> release asset and its SHA-256. */
export const RUFF_ASSETS = {
  'win32-x64': { file: 'ruff-x86_64-pc-windows-msvc.zip', sha256: '00c5d5793d308e8575b16b7303527110dd49bd02d46db0a8668b0eefdca14c2e' },
  'darwin-arm64': { file: 'ruff-aarch64-apple-darwin.tar.gz', sha256: '72a886253072cd1bb6a5978a33a5a7add848ee315a8b0f1589f164a11c26328d' },
  'darwin-x64': { file: 'ruff-x86_64-apple-darwin.tar.gz', sha256: '5e554db9c2663e1b84911446cab0a9fd4aa6d9a14dc751a4869d2f92209dcb70' },
  'linux-x64': { file: 'ruff-x86_64-unknown-linux-gnu.tar.gz', sha256: '94b33791f48cd54ab35ad673a443a5c001d3e6d87effeaba9899070b700d45f3' },
  'linux-arm64': { file: 'ruff-aarch64-unknown-linux-gnu.tar.gz', sha256: 'd4eea36ee6228f6c6bbcf0aea4ebf66fe0e595eedc6cffe628d7b8ba3623390f' },
};
const IDE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Ruff's LICENSE at the pinned tag (github.com/astral-sh/ruff/blob/<version>/LICENSE),
// kept in the repo: the release archives do not include it, and
// raw.githubusercontent.com refuses CI runners at times. Replace it, and its
// SHA-256, together with RUFF_VERSION.
export const RUFF_LICENSE_FILE = path.join(IDE, 'scripts', 'licenses', `ruff-${RUFF_VERSION}-LICENSE.txt`);
export const RUFF_LICENSE_SHA256 = '2597d854122b77ddc71971564ca2350a37608575ce324adc5650a2b2051c8f18';
export const VENDOR_DIR = path.join(IDE, 'vendor', 'ruff');
const STAMP_NAME = '.sunday-version';

/** The pinned asset for this platform, or null when Ruff is not pinned for it. */
export function assetFor(platform = process.platform, arch = process.arch) {
  return RUFF_ASSETS[`${platform}-${arch}`] ?? null;
}

export function binName(platform = process.platform) {
  return platform === 'win32' ? 'ruff.exe' : 'ruff';
}

export function assetUrl(asset) {
  return `${RELEASE}/${asset.file}`;
}

function stampOf(asset) {
  return `${RUFF_VERSION} ${asset.sha256}`;
}

/** Throws unless buf hashes to the expected SHA-256. */
export function verifySha256(buf, expected, what = 'Ruff') {
  const got = createHash('sha256').update(buf).digest('hex');
  if (got !== expected) throw new Error(`${what} checksum mismatch: expected ${expected}, got ${got}`);
}

/**
 * Reads one file out of a ZIP archive (stored or deflated), found through the
 * central directory. Enough for Ruff's Windows archive, which holds ruff.exe;
 * not a general ZIP reader (no ZIP64, no encryption).
 */
export function extractZipEntry(buf, name) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a ZIP archive (no end of central directory)');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('corrupt ZIP central directory');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const entryName = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (entryName === name) {
      if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error('corrupt ZIP local header');
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + compSize);
      const out = method === 0 ? Buffer.from(data) : method === 8 ? inflateRawSync(data) : null;
      if (!out) throw new Error(`unsupported ZIP compression method ${method}`);
      if (out.length !== size) throw new Error(`ZIP entry ${name} has the wrong size`);
      return out;
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`ZIP archive has no ${name}`);
}

/** Is the pinned version for this platform already in dir? */
export function isCurrent(dir = VENDOR_DIR, platform = process.platform, arch = process.arch) {
  const asset = assetFor(platform, arch);
  if (!asset) return false;
  const stamp = path.join(dir, STAMP_NAME);
  return (
    existsSync(stamp) &&
    readFileSync(stamp, 'utf8').trim() === stampOf(asset) &&
    existsSync(path.join(dir, binName(platform))) &&
    existsSync(path.join(dir, 'LICENSE'))
  );
}

/** Unpack a verified archive (and licence) into dir, replacing what is there. */
export function installArchive(buf, licence, asset, dir = VENDOR_DIR, platform = process.platform) {
  verifySha256(buf, asset.sha256);
  verifySha256(licence, RUFF_LICENSE_SHA256, 'Ruff licence');
  const bin = binName(platform);
  let binary;
  if (asset.file.endsWith('.zip')) {
    binary = extractZipEntry(buf, bin);
  } else {
    const work = mkdtempSync(path.join(tmpdir(), 'sunday-ruff-'));
    try {
      writeFileSync(path.join(work, 'ruff.tgz'), buf);
      // Relative names only: GNU tar reads "C:\..." as a remote host.
      execFileSync('tar', ['-xzf', 'ruff.tgz'], { cwd: work, stdio: 'ignore' });
      const inner = path.join(work, asset.file.replace(/\.tar\.gz$/, ''), bin);
      if (!existsSync(inner)) throw new Error(`Ruff archive has no ${asset.file.replace(/\.tar\.gz$/, '')}/${bin}`);
      binary = readFileSync(inner);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  const staging = `${dir}.tmp`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  writeFileSync(path.join(staging, bin), binary);
  if (platform !== 'win32') chmodSync(path.join(staging, bin), 0o755);
  writeFileSync(path.join(staging, 'LICENSE'), licence);
  writeFileSync(path.join(staging, STAMP_NAME), `${stampOf(asset)}\n`);
  rmSync(dir, { recursive: true, force: true });
  cpSync(staging, dir, { recursive: true });
  rmSync(staging, { recursive: true, force: true });
}

/** Make sure the pinned Ruff is in VENDOR_DIR; returns its path, or null when not pinned here. */
export async function ensureRuff({ dir = VENDOR_DIR, log = console.log } = {}) {
  const asset = assetFor();
  if (!asset) {
    log(`no pinned Ruff for ${process.platform}-${process.arch}: Python formatting will use a ruff on PATH`);
    return null;
  }
  if (!isCurrent(dir)) {
    log(`fetching Ruff ${RUFF_VERSION} (${asset.file}, pinned, SHA-256 checked)`);
    installArchive(await download(assetUrl(asset)), readFileSync(RUFF_LICENSE_FILE), asset, dir);
  }
  return path.join(dir, binName());
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  ensureRuff().then(
    (bin) => console.log(bin ? `Ruff ${RUFF_VERSION} ready: ${path.relative(IDE, bin)}` : 'Ruff skipped'),
    (err) => {
      console.error(String(err?.message ?? err));
      process.exit(1);
    },
  );
}
