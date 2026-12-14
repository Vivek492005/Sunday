import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error -- plain .mjs build script without type declarations
import { installArchive, isCurrent, JS_DEBUG_SHA256, JS_DEBUG_URL, JS_DEBUG_VERSION, VENDOR_DIR, verifySha256 } from './fetch-js-debug.mjs';

const tmp = mkdtempSync(path.join(tmpdir(), 'sunday-fetch-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('fetch-js-debug', () => {
  it('pins an official Microsoft release URL', () => {
    expect(JS_DEBUG_URL).toBe(
      `https://github.com/microsoft/vscode-js-debug/releases/download/v${JS_DEBUG_VERSION}/js-debug-dap-v${JS_DEBUG_VERSION}.tar.gz`,
    );
    expect(JS_DEBUG_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects bytes that do not match the pinned checksum', () => {
    expect(() => verifySha256(Buffer.from('not the archive'))).toThrow(/checksum mismatch/);
  });

  it('installs nothing from a tampered archive and keeps the old copy', () => {
    const dir = path.join(tmp, 'keep');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'marker'), 'old');
    expect(() => installArchive(Buffer.from('tampered'), dir)).toThrow(/checksum mismatch/);
    expect(readFileSync(path.join(dir, 'marker'), 'utf8')).toBe('old');
  });

  it('is not current without the stamp, the entry, or the CommonJS marker', () => {
    const dir = path.join(tmp, 'partial');
    mkdirSync(path.join(dir, 'src'), { recursive: true });
    expect(isCurrent(dir)).toBe(false);
    writeFileSync(path.join(dir, 'src', 'dapDebugServer.js'), '');
    writeFileSync(path.join(dir, '.sunday-version'), `${JS_DEBUG_VERSION} ${JS_DEBUG_SHA256}\n`);
    expect(isCurrent(dir)).toBe(false); // no package.json yet
    writeFileSync(path.join(dir, 'package.json'), '{ "type": "commonjs" }\n');
    expect(isCurrent(dir)).toBe(true);
    writeFileSync(path.join(dir, '.sunday-version'), `0.0.1 ${JS_DEBUG_SHA256}\n`);
    expect(isCurrent(dir)).toBe(false); // other version
  });

  it('the copy fetched before the tests is the pinned, CommonJS-marked one', () => {
    // `pnpm test` runs the fetch first.
    expect(isCurrent(VENDOR_DIR)).toBe(true);
    expect(JSON.parse(readFileSync(path.join(VENDOR_DIR, 'package.json'), 'utf8')).type).toBe('commonjs');
    expect(existsSync(path.join(VENDOR_DIR, 'LICENSE'))).toBe(true);
    expect(readFileSync(path.join(VENDOR_DIR, 'LICENSE'), 'utf8')).toMatch(/MIT License/);
  });
});
