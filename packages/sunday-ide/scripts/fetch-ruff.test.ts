import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error -- plain .mjs build script without type declarations
import { assetFor, assetUrl, binName, extractZipEntry, installArchive, isCurrent, RUFF_ASSETS, RUFF_LICENSE_FILE, RUFF_LICENSE_SHA256, RUFF_VERSION, VENDOR_DIR, verifySha256 } from './fetch-ruff.mjs';

const tmp = mkdtempSync(path.join(tmpdir(), 'sunday-fetch-ruff-'));
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const realLicence = RUFF_LICENSE_FILE;
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** A minimal ZIP with the given entries, stored (method 0) or deflated (method 8). */
function makeZip(entries: { name: string; data: Buffer; deflate?: boolean }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const body = e.deflate ? deflateRawSync(e.data) : e.data;
    const name = Buffer.from(e.name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(e.deflate ? 8 : 0, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(e.deflate ? 8 : 0, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

describe('fetch-ruff', () => {
  it('pins official Astral release assets with SHA-256s, and the licence at the same tag', () => {
    for (const asset of Object.values(RUFF_ASSETS) as { file: string; sha256: string }[]) {
      expect(assetUrl(asset)).toBe(`https://github.com/astral-sh/ruff/releases/download/${RUFF_VERSION}/${asset.file}`);
      expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(RUFF_LICENSE_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('keeps the licence for the pinned version in the repo, byte for byte as pinned', () => {
    expect(path.basename(RUFF_LICENSE_FILE)).toBe(`ruff-${RUFF_VERSION}-LICENSE.txt`);
    const licence = readFileSync(RUFF_LICENSE_FILE);
    expect(createHash('sha256').update(licence).digest('hex')).toBe(RUFF_LICENSE_SHA256);
    expect(licence.toString('utf8')).toMatch(/^MIT License\n/);
  });

  it('picks the archive for each platform Sunday ships, and none for others', () => {
    expect(assetFor('win32', 'x64').file).toBe('ruff-x86_64-pc-windows-msvc.zip');
    expect(assetFor('darwin', 'arm64').file).toBe('ruff-aarch64-apple-darwin.tar.gz');
    expect(assetFor('linux', 'x64').file).toBe('ruff-x86_64-unknown-linux-gnu.tar.gz');
    expect(assetFor('freebsd', 'x64')).toBeNull();
    expect(binName('win32')).toBe('ruff.exe');
    expect(binName('linux')).toBe('ruff');
  });

  it('rejects bytes that do not match the pinned checksum', () => {
    expect(() => verifySha256(Buffer.from('not ruff'), RUFF_ASSETS['win32-x64'].sha256)).toThrow(/checksum mismatch/);
  });

  it('reads stored and deflated entries out of a ZIP, and says when one is missing', () => {
    const exe = Buffer.from('MZ fake ruff '.repeat(50));
    const zip = makeZip([{ name: 'README.txt', data: Buffer.from('hi') }, { name: 'ruff.exe', data: exe, deflate: true }]);
    expect(extractZipEntry(zip, 'ruff.exe').equals(exe)).toBe(true);
    expect(extractZipEntry(zip, 'README.txt').toString()).toBe('hi');
    expect(() => extractZipEntry(zip, 'other.exe')).toThrow(/has no other\.exe/);
    expect(() => extractZipEntry(Buffer.from('plain text, not a zip at all'), 'ruff.exe')).toThrow(/not a ZIP/);
  });

  it('installs nothing from a tampered archive and keeps the old copy', () => {
    const dir = path.join(tmp, 'keep');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'marker'), 'old');
    expect(() => installArchive(Buffer.from('tampered'), Buffer.from('licence'), RUFF_ASSETS['win32-x64'], dir, 'win32')).toThrow(/checksum mismatch/);
    expect(readFileSync(path.join(dir, 'marker'), 'utf8')).toBe('old');
  });

  it('refuses a licence that does not match the pin, even with a good archive', () => {
    const zip = makeZip([{ name: 'ruff.exe', data: Buffer.from('fake ruff'), deflate: true }]);
    const dir = path.join(tmp, 'licence');
    expect(() => installArchive(zip, Buffer.from('not the licence'), { file: 'ruff-test.zip', sha256: sha(zip) }, dir, 'win32')).toThrow(/Ruff licence checksum mismatch/);
    expect(existsSync(dir)).toBe(false);
  });

  it.runIf(existsSync(realLicence))('installs the binary from a ZIP (Windows) or a tar.gz (macOS, Linux), with the licence and a stamp', () => {
    const licence = readFileSync(realLicence);
    const exe = Buffer.from('fake windows ruff '.repeat(20));
    const zip = makeZip([{ name: 'ruff.exe', data: exe, deflate: true }]);
    const winDir = path.join(tmp, 'win');
    installArchive(zip, licence, { file: 'ruff-x.zip', sha256: sha(zip) }, winDir, 'win32');
    expect(readFileSync(path.join(winDir, 'ruff.exe')).equals(exe)).toBe(true);
    expect(readFileSync(path.join(winDir, 'LICENSE')).equals(licence)).toBe(true);
    expect(readFileSync(path.join(winDir, '.sunday-version'), 'utf8')).toBe(`${RUFF_VERSION} ${sha(zip)}\n`);

    const src = path.join(tmp, 'tarsrc');
    mkdirSync(path.join(src, 'ruff-x86_64-unknown-linux-gnu'), { recursive: true });
    writeFileSync(path.join(src, 'ruff-x86_64-unknown-linux-gnu', 'ruff'), 'fake linux ruff');
    execFileSync('tar', ['-czf', 'r.tar.gz', 'ruff-x86_64-unknown-linux-gnu'], { cwd: src });
    const tgz = readFileSync(path.join(src, 'r.tar.gz'));
    const linuxDir = path.join(tmp, 'linux');
    installArchive(tgz, licence, { file: 'ruff-x86_64-unknown-linux-gnu.tar.gz', sha256: sha(tgz) }, linuxDir, 'linux');
    expect(readFileSync(path.join(linuxDir, 'ruff'), 'utf8')).toBe('fake linux ruff');
    expect(existsSync(path.join(linuxDir, 'ruff.exe'))).toBe(false);
  }, 30_000); // runs tar twice: seconds under a loaded test run

  it('is not current without the stamp, the binary or the licence', () => {
    const dir = path.join(tmp, 'partial');
    mkdirSync(dir, { recursive: true });
    const asset = RUFF_ASSETS['linux-x64'];
    expect(isCurrent(dir, 'linux', 'x64')).toBe(false);
    writeFileSync(path.join(dir, 'ruff'), '');
    writeFileSync(path.join(dir, '.sunday-version'), `${RUFF_VERSION} ${asset.sha256}\n`);
    expect(isCurrent(dir, 'linux', 'x64')).toBe(false); // no licence yet
    writeFileSync(path.join(dir, 'LICENSE'), 'MIT');
    expect(isCurrent(dir, 'linux', 'x64')).toBe(true);
    expect(isCurrent(dir, 'darwin', 'arm64')).toBe(false); // another platform's stamp
    expect(isCurrent(dir, 'freebsd', 'x64')).toBe(false); // nothing pinned
  });

  it.runIf(assetFor())('the copy fetched before the tests is the pinned Ruff, with its licence', () => {
    // `pnpm test` runs the fetch first.
    expect(isCurrent(VENDOR_DIR)).toBe(true);
    expect(readFileSync(path.join(VENDOR_DIR, 'LICENSE'), 'utf8')).toMatch(/^MIT License/);
    const bin = path.join(VENDOR_DIR, binName());
    expect(existsSync(bin)).toBe(true);
    expect(execFileSync(bin, ['--version'], { encoding: 'utf8' }).trim()).toBe(`ruff ${RUFF_VERSION}`);
  });
});
