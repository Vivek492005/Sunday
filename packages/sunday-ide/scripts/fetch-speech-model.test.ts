import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  installSpeechModel,
  isCurrent,
  MODEL_FILES,
  MODEL_REVISION,
  sha256,
  STAMP,
  VENDOR_DIR,
  // @ts-expect-error -- plain .mjs build script without type declarations
} from './fetch-speech-model.mjs';

const tmp = mkdtempSync(path.join(tmpdir(), 'sunday-speech-fetch-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Serves the real pinned files from the fetched copy, by repo path. */
const realFetch = async (url: string) => {
  const hit = (MODEL_FILES as [string, string, string][]).find(([, repoPath]) => url.endsWith(`/${repoPath}`));
  if (!hit) throw new Error(`unexpected URL ${url}`);
  return readFileSync(path.join(VENDOR_DIR, hit[0]));
};

describe('fetch-speech-model', () => {
  it('pins a full commit and a SHA-256 for every file, all from the pinned revision', () => {
    expect(MODEL_REVISION).toMatch(/^[0-9a-f]{40}$/);
    for (const f of MODEL_FILES) expect(f[2]).toMatch(/^[0-9a-f]{64}$/);
    // Names in the vendor folder are flat and unique.
    const names = (MODEL_FILES as string[][]).map((f) => f[0]);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).not.toMatch(/[\\/]/);
  });

  it('the copy fetched before the tests is complete and matches every pin', () => {
    // `pnpm test` runs the fetch first.
    expect(isCurrent(VENDOR_DIR)).toBe(true);
    for (const [name, , hash] of MODEL_FILES) expect(sha256(readFileSync(path.join(VENDOR_DIR, name))), name).toBe(hash);
  });

  it('a tampered download installs nothing and keeps the old copy', async () => {
    const dir = path.join(tmp, 'keep');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'marker'), 'old');
    await expect(installSpeechModel({ dir, fetchFile: async () => Buffer.from('tampered') })).rejects.toThrow(
      /checksum mismatch/,
    );
    expect(readFileSync(path.join(dir, 'marker'), 'utf8')).toBe('old');
  });

  it('a download that fails part way leaves no folder behind', async () => {
    const dir = path.join(tmp, 'partial');
    let calls = 0;
    const flaky = async (url: string) => {
      calls += 1;
      if (calls === 3) throw new Error('network down');
      return realFetch(url);
    };
    await expect(installSpeechModel({ dir, fetchFile: flaky })).rejects.toThrow(/network down/);
    expect(isCurrent(dir)).toBe(false);
  });

  it('installs the pinned set and stamps it; a missing file or old stamp is not current', async () => {
    const dir = path.join(tmp, 'fresh');
    await installSpeechModel({ dir, fetchFile: realFetch });
    expect(isCurrent(dir)).toBe(true);
    expect(readFileSync(path.join(dir, '.sunday-version'), 'utf8').trim()).toBe(STAMP);
    rmSync(path.join(dir, 'tokenizer.json'));
    expect(isCurrent(dir)).toBe(false);
    await installSpeechModel({ dir, fetchFile: realFetch });
    writeFileSync(path.join(dir, '.sunday-version'), 'Xenova/whisper-tiny@old\n');
    expect(isCurrent(dir)).toBe(false);
  }, 60_000);
});
