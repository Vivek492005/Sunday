import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  installEmbedModel,
  isCurrent,
  MODEL_FILES,
  MODEL_REVISION,
  RUNTIME_FILES,
  sha256,
  STAMP,
  VENDOR_DIR,
  // @ts-expect-error -- plain .mjs build script without type declarations
} from './fetch-embed-model.mjs';

const tmp = mkdtempSync(path.join(tmpdir(), 'sunday-embed-fetch-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Serves the real pinned files from the fetched copy, by repo path. */
const realFetch = async (url: string) => {
  const hit = (MODEL_FILES as [string, string, string][]).find(([, repoPath]) => url.endsWith(`/${repoPath}`));
  if (!hit) throw new Error(`unexpected URL ${url}`);
  return readFileSync(path.join(VENDOR_DIR, hit[0]));
};

describe('fetch-embed-model', () => {
  it('pins a full commit and a SHA-256 for every file', () => {
    expect(MODEL_REVISION).toMatch(/^[0-9a-f]{40}$/);
    for (const f of MODEL_FILES) expect(f[2]).toMatch(/^[0-9a-f]{64}$/);
    for (const f of RUNTIME_FILES) expect(f[1]).toMatch(/^[0-9a-f]{64}$/);
  });

  it('the copy fetched before the tests is complete and matches every pin', () => {
    // `pnpm test` runs the fetch first.
    expect(isCurrent(VENDOR_DIR)).toBe(true);
    for (const [name, , hash] of MODEL_FILES) expect(sha256(readFileSync(path.join(VENDOR_DIR, name))), name).toBe(hash);
    for (const [name, hash] of RUNTIME_FILES) expect(sha256(readFileSync(path.join(VENDOR_DIR, name))), name).toBe(hash);
  });

  it('a tampered download installs nothing and keeps the old copy', async () => {
    const dir = path.join(tmp, 'keep');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'marker'), 'old');
    await expect(installEmbedModel({ dir, fetchFile: async () => Buffer.from('tampered') })).rejects.toThrow(
      /checksum mismatch/,
    );
    expect(readFileSync(path.join(dir, 'marker'), 'utf8')).toBe('old');
  });

  it('a runtime file from another onnxruntime-web version is refused', async () => {
    const dist = path.join(tmp, 'other-dist');
    mkdirSync(dist, { recursive: true });
    for (const [name] of RUNTIME_FILES) writeFileSync(path.join(dist, name), 'other version');
    const dir = path.join(tmp, 'runtime');
    await expect(installEmbedModel({ dir, fetchFile: realFetch, distDir: dist })).rejects.toThrow(/checksum mismatch/);
    expect(isCurrent(dir)).toBe(false);
  });

  it('installs the pinned set and stamps it; a missing file or old stamp is not current', async () => {
    const dir = path.join(tmp, 'fresh');
    await installEmbedModel({ dir, fetchFile: realFetch });
    expect(isCurrent(dir)).toBe(true);
    expect(readFileSync(path.join(dir, '.sunday-version'), 'utf8').trim()).toBe(STAMP);
    rmSync(path.join(dir, 'tokenizer.json'));
    expect(isCurrent(dir)).toBe(false);
    await installEmbedModel({ dir, fetchFile: realFetch });
    writeFileSync(path.join(dir, '.sunday-version'), 'Xenova/all-MiniLM-L6-v2@old\n');
    expect(isCurrent(dir)).toBe(false);
  }, 60_000);
});
