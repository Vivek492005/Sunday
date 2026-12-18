/**
 * Meaning-based memory search with the REAL model the build fetches
 * (scripts/fetch-embed-model.mjs → vendor/embed-model) on the hand-written
 * eval set in packages/skills/src/memory-meaning.eval.json. No mocks: real
 * MemoryStore, real ONNX runtime, real tokenizer.
 *
 * Measured on Windows when this was written: word search found 0 of 19
 * paraphrased questions in its top 3, word + meaning found 17 (16 at rank 1);
 * all 5 keyword questions stayed at rank 1; the 6 unrelated questions got no
 * meaning-only results. The bars below leave one question of slack.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalEmbeddingBackend, localEmbedModelReady } from '@sunday/context/dist/local-embeddings.js';
import { MemoryStore, searchMemories, type TextEmbedder } from '@sunday/skills';
import { createMemoryService } from './memoryService.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODEL_DIR = path.join(here, '..', 'vendor', 'embed-model');
const EVAL = JSON.parse(
  readFileSync(path.join(here, '..', '..', 'skills', 'src', 'memory-meaning.eval.json'), 'utf8'),
) as { notes: string[]; paraphrase: [string, number][]; keyword: [string, number][]; unrelated: string[] };

let home: string;
let store: MemoryStore;
let backend: LocalEmbeddingBackend;
const ids: string[] = [];
let embedCalls = 0;
const counting: TextEmbedder = {
  get name() {
    return backend.name;
  },
  embed: (texts) => {
    embedCalls += texts.length;
    return backend.embed(texts);
  },
};

async function top3(q: string, embedder?: TextEmbedder) {
  const hits = await searchMemories(store, q, { limit: 3 }, embedder);
  return hits.map((h) => ({ note: ids.indexOf(h.memory.id), by: h.matchedBy }));
}

beforeAll(async () => {
  home = mkdtempSync(path.join(tmpdir(), 'sunday-meaning-'));
  store = new MemoryStore({ homeDir: home });
  for (const text of EVAL.notes) {
    ids.push((await store.save({ text, project: 'global', tags: [], source: 'manual' })).id);
  }
  backend = new LocalEmbeddingBackend(MODEL_DIR);
});

afterAll(async () => {
  await backend?.dispose();
  rmSync(home, { recursive: true, force: true });
});

describe('meaning-based memory search (real model)', () => {
  it('the build fetched the complete model and runtime', () => {
    // `pnpm test` runs scripts/fetch-embed-model.mjs first.
    expect(localEmbedModelReady(MODEL_DIR)).toBe(true);
  });

  it('embeds every note once, then only the question on later searches', async () => {
    embedCalls = 0;
    await searchMemories(store, 'warm up the cache', { limit: 3 }, counting);
    expect(embedCalls).toBe(EVAL.notes.length + 1);
    embedCalls = 0;
    await searchMemories(store, 'another question', { limit: 3 }, counting);
    expect(embedCalls).toBe(1);
  }, 60_000);

  it('finds paraphrased notes that word search misses', async () => {
    let words = 0;
    let hybrid = 0;
    for (const [q, want] of EVAL.paraphrase) {
      if ((await top3(q)).some((h) => h.note === want)) words++;
      if ((await top3(q, backend)).some((h) => h.note === want)) hybrid++;
    }
    console.log(`paraphrase top-3: words ${words}/${EVAL.paraphrase.length}, words+meaning ${hybrid}/${EVAL.paraphrase.length}`);
    expect(words).toBe(0); // the set shares no searchable words by design
    expect(hybrid).toBeGreaterThanOrEqual(EVAL.paraphrase.length - 3);
  }, 120_000);

  it('keeps every keyword match at rank 1', async () => {
    for (const [q, want] of EVAL.keyword) {
      expect((await top3(q, backend))[0]?.note, q).toBe(want);
    }
  }, 60_000);

  it('adds no meaning-only results for unrelated questions', async () => {
    for (const q of EVAL.unrelated) {
      expect((await top3(q, backend)).filter((h) => h.by === 'meaning'), q).toEqual([]);
    }
  }, 60_000);

  it('the Memory panel service marks a note found by meaning alone', async () => {
    const svc = createMemoryService(store, () => backend);
    const hits = await svc.searchMemories('how do we ship containers to the test server', 5);
    expect(hits[0]?.text).toContain('Docker Compose');
    expect(hits[0]?.matchedBy).toBe('meaning');
  }, 60_000);
});
