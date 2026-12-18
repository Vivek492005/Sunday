// Unit tests for the local embedding backend's pure parts and its refusal
// to start without model files. The real model runs in the IDE's live test
// (packages/sunday-ide/electron/memoryMeaning.live.test.ts).
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  LOCAL_EMBED_FILES,
  LocalEmbeddingBackend,
  localEmbedderFromEnv,
  localEmbedModelReady,
  meanPoolNormalize,
  truncateTokenIds,
} from './local-embeddings.js';

describe('local embeddings', () => {
  it('keeps short token lists and cuts long ones so [SEP] stays last', () => {
    expect(truncateTokenIds([101, 7, 8, 102], 8)).toEqual([101, 7, 8, 102]);
    const long = [101, ...Array.from({ length: 10 }, (_, i) => i + 1), 102];
    expect(truncateTokenIds(long, 5)).toEqual([101, 1, 2, 3, 102]);
  });

  it('mean-pools token vectors and scales the result to length 1', () => {
    // two tokens of dim 2: (3, 0) and (1, 4) -> mean (2, 2) -> (0.707, 0.707)
    const v = meanPoolNormalize([3, 0, 1, 4], 2, 2);
    expect(v[0]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(v[1]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(Array.from(meanPoolNormalize([0, 0], 1, 2))).toEqual([0, 0]); // no divide by zero
  });

  it('a folder missing any model file is not ready, and embed() rejects without loading', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sunday-embed-'));
    expect(localEmbedModelReady(undefined)).toBe(false);
    expect(localEmbedModelReady(dir)).toBe(false);
    for (const f of LOCAL_EMBED_FILES.slice(0, -1)) await writeFile(join(dir, f), 'x');
    expect(localEmbedModelReady(dir)).toBe(false);
    await writeFile(join(dir, LOCAL_EMBED_FILES.at(-1)!), 'x');
    expect(localEmbedModelReady(dir)).toBe(true);

    const empty = await mkdtemp(join(tmpdir(), 'sunday-embed-empty-'));
    const backend = new LocalEmbeddingBackend(empty);
    expect(backend.remote).toBe(false);
    await expect(backend.embed(['hello'])).rejects.toThrow(/incomplete/);
    // A failed embed does not block later calls in the queue.
    await expect(backend.embed(['again'])).rejects.toThrow(/incomplete/);
  });
});

describe('localEmbedderFromEnv', () => {
  async function fakeModelDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'sunday-embed-env-'));
    for (const f of LOCAL_EMBED_FILES) await writeFile(join(dir, f), '');
    return dir;
  }

  it('is undefined when the variable is unset, blank or names an incomplete folder', async () => {
    expect(localEmbedderFromEnv({})).toBeUndefined();
    expect(localEmbedderFromEnv({ SUNDAY_EMBED_MODEL_DIR: '  ' })).toBeUndefined();
    const empty = await mkdtemp(join(tmpdir(), 'sunday-embed-env-'));
    expect(localEmbedderFromEnv({ SUNDAY_EMBED_MODEL_DIR: empty })).toBeUndefined();
  });

  it('shares one backend per folder, and switches when the folder changes', async () => {
    const a = await fakeModelDir();
    const b = await fakeModelDir();
    const first = localEmbedderFromEnv({ SUNDAY_EMBED_MODEL_DIR: a });
    expect(first).toBeInstanceOf(LocalEmbeddingBackend);
    expect(localEmbedderFromEnv({ SUNDAY_EMBED_MODEL_DIR: a })).toBe(first);
    const second = localEmbedderFromEnv({ SUNDAY_EMBED_MODEL_DIR: b });
    expect(second).toBeInstanceOf(LocalEmbeddingBackend);
    expect(second).not.toBe(first);
  });
});
