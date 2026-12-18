/**
 * Second Brain search by words and by meaning.
 *
 * Word search (BM25 in `second-brain.ts`) misses a note that says the same
 * thing in other words: "how do we ship containers to the test server"
 * shares no word with "We deploy with Docker Compose on the staging box".
 * With an embedder, every note in scope also gets a vector, and notes close
 * in meaning to the query join the word hits. The two rankings are merged by
 * reciprocal rank fusion, so neither score scale has to be tuned against
 * the other.
 *
 * A note found by meaning alone must reach {@link MEANING_MIN_SIMILARITY}
 * and lie within {@link MEANING_MAX_GAP} of the best such note: unrelated
 * questions then find nothing, and a strong match does not drag a tail of
 * weak ones with it. Without an embedder, or when embedding fails, the
 * result is exactly the word search.
 *
 * Vectors are cached per note in `<memory dir>/vectors-<model>.json`, keyed
 * by a hash of the note's text, so each note is embedded once.
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { memoryTerms, type LongTermMemory, type MemorySearchOptions, type MemoryStore } from './second-brain.js';

/** Anything that turns texts into vectors (`@sunday/context`'s EmbeddingBackend fits). */
export interface TextEmbedder {
  /** Names the model; vectors from different models are never mixed. */
  readonly name: string;
  embed(texts: string[]): Promise<Float32Array[]>;
}

/**
 * Cosine floor for a note found by meaning alone. On the small hand-written
 * eval set in `memory-meaning.eval.json`, the right notes scored 0.17 to
 * 0.53 (2 of 19 below this floor, so missed) and unrelated questions at most
 * 0.15 (all-MiniLM-L6-v2, int8). The IDE's memoryMeaning.live.test.ts
 * checks the whole search on that set.
 */
export const MEANING_MIN_SIMILARITY = 0.25;
/** A meaning-only note must be this close to the best meaning-only note. */
export const MEANING_MAX_GAP = 0.15;
const RRF_K = 60;
/** Notes embedded per search at most (newest first); the rest on later searches. */
const DEFAULT_MAX_NEW = 300;

export type MatchedBy = 'words' | 'meaning' | 'both';

export interface MemoryHit {
  memory: LongTermMemory;
  matchedBy: MatchedBy;
  /** Cosine similarity to the query, when the note has a vector. */
  similarity?: number;
}

export interface SearchMemoriesOptions extends MemorySearchOptions {
  /** Called once when embedding fails; the search then uses words only. */
  onError?: (err: unknown) => void;
  /** Cap on notes embedded during one search. Default 300. */
  maxNewEmbeddings?: number;
}

function textHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function encodeVector(v: Float32Array): string {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64');
}

function decodeVector(s: string): Float32Array | undefined {
  const bytes = Buffer.from(s, 'base64');
  if (bytes.length === 0 || bytes.length % 4 !== 0) return undefined;
  const copy = new Uint8Array(bytes); // own, 4-byte-aligned buffer
  return new Float32Array(copy.buffer);
}

function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

interface CachedVector {
  hash: string;
  vector: string;
}

/** Note vectors on disk, one file per model. Reading or writing never throws. */
export class MemoryVectorCache {
  private entries = new Map<string, CachedVector>();
  private changed = false;

  private constructor(
    readonly file: string,
    readonly model: string,
  ) {}

  static fileFor(memoryDir: string, model: string): string {
    return join(memoryDir, `vectors-${model.replace(/[^a-zA-Z0-9._-]/g, '_')}.json`);
  }

  static async load(memoryDir: string, model: string): Promise<MemoryVectorCache> {
    const cache = new MemoryVectorCache(MemoryVectorCache.fileFor(memoryDir, model), model);
    try {
      const data = JSON.parse(await readFile(cache.file, 'utf8')) as { model?: string; notes?: Record<string, CachedVector> };
      if (data.model === model && data.notes && typeof data.notes === 'object') {
        for (const [id, e] of Object.entries(data.notes)) {
          if (e && typeof e.hash === 'string' && typeof e.vector === 'string') cache.entries.set(id, e);
        }
      }
    } catch {
      /* missing or unreadable: start empty */
    }
    return cache;
  }

  /** The note's vector, if cached for its current text. */
  get(mem: LongTermMemory): Float32Array | undefined {
    const e = this.entries.get(mem.id);
    return e && e.hash === textHash(mem.text) ? decodeVector(e.vector) : undefined;
  }

  set(mem: LongTermMemory, vector: Float32Array): void {
    this.entries.set(mem.id, { hash: textHash(mem.text), vector: encodeVector(vector) });
    this.changed = true;
  }

  /** Drop vectors of notes that no longer exist. */
  keepOnly(ids: Set<string>): void {
    for (const id of [...this.entries.keys()]) {
      if (!ids.has(id)) {
        this.entries.delete(id);
        this.changed = true;
      }
    }
  }

  get size(): number {
    return this.entries.size;
  }

  async saveIfChanged(): Promise<void> {
    if (!this.changed) return;
    try {
      await mkdir(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify({ model: this.model, notes: Object.fromEntries(this.entries) }), 'utf8');
      await rename(tmp, this.file);
      this.changed = false;
    } catch {
      /* a cache that cannot be written is rebuilt next time */
    }
  }
}

/**
 * Search the Second Brain by words and, with an embedder, by meaning.
 * Same scope options as `MemoryStore.search`; results best first.
 */
export async function searchMemories(
  store: MemoryStore,
  query: string,
  opts: SearchMemoriesOptions = {},
  embedder?: TextEmbedder | null,
): Promise<MemoryHit[]> {
  const limit = opts.limit ?? 10;
  const { onError, maxNewEmbeddings, ...searchOpts } = opts;
  const wordHits = await store.search(query, { ...searchOpts, limit: Math.max(limit * 3, 30) });
  const byWords = (): MemoryHit[] => wordHits.slice(0, limit).map((memory) => ({ memory, matchedBy: 'words' as const }));
  if (!embedder || query.trim() === '') return byWords();
  // With no searchable words, store.search lists the newest notes: those
  // are not word matches, so only meaning ranks them.
  const wordRanked = memoryTerms(query).length > 0 ? wordHits : [];

  let meaning: Array<{ memory: LongTermMemory; similarity: number }>;
  const similarity = new Map<string, number>();
  try {
    const all = await store.list({ limit: Number.MAX_SAFE_INTEGER });
    const inScope = all.filter(
      (m) =>
        (searchOpts.project === undefined || m.project === searchOpts.project) &&
        (searchOpts.projects === undefined || searchOpts.projects.includes(m.project)),
    );
    const cache = await MemoryVectorCache.load(store.memoryDir, embedder.name);
    // `all` is newest first, so the newest notes get vectors first.
    const missing = inScope.filter((m) => !cache.get(m)).slice(0, maxNewEmbeddings ?? DEFAULT_MAX_NEW);
    if (missing.length > 0) {
      const vectors = await embedder.embed(missing.map((m) => m.text));
      missing.forEach((m, i) => {
        const v = vectors[i];
        if (v && v.length > 0) cache.set(m, v);
      });
    }
    cache.keepOnly(new Set(all.map((m) => m.id)));
    await cache.saveIfChanged();
    const [queryVector] = await embedder.embed([query]);
    if (!queryVector || queryVector.length === 0) return byWords();
    const scored: Array<{ memory: LongTermMemory; similarity: number }> = [];
    for (const memory of inScope) {
      const v = cache.get(memory);
      if (!v) continue;
      const s = cosine(queryVector, v);
      similarity.set(memory.id, s);
      scored.push({ memory, similarity: s });
    }
    const best = Math.max(MEANING_MIN_SIMILARITY, ...scored.map((x) => x.similarity));
    meaning = scored
      .filter((x) => x.similarity >= MEANING_MIN_SIMILARITY && x.similarity >= best - MEANING_MAX_GAP)
      .sort((a, b) => b.similarity - a.similarity);
  } catch (err) {
    onError?.(err);
    return byWords();
  }

  const fused = new Map<string, { memory: LongTermMemory; score: number; words: boolean; meaning: boolean }>();
  const entry = (memory: LongTermMemory) => {
    let e = fused.get(memory.id);
    if (!e) {
      e = { memory, score: 0, words: false, meaning: false };
      fused.set(memory.id, e);
    }
    return e;
  };
  wordRanked.forEach((memory, rank) => {
    const e = entry(memory);
    e.score += 1 / (RRF_K + rank + 1);
    e.words = true;
  });
  meaning.forEach(({ memory }, rank) => {
    const e = entry(memory);
    e.score += 1 / (RRF_K + rank + 1);
    e.meaning = true;
  });
  if (fused.size === 0) return byWords();

  return [...fused.values()]
    .sort(
      (a, b) =>
        b.score - a.score ||
        (similarity.get(b.memory.id) ?? -1) - (similarity.get(a.memory.id) ?? -1) ||
        (b.memory.timestamp < a.memory.timestamp ? -1 : 1),
    )
    .slice(0, limit)
    .map((e) => ({
      memory: e.memory,
      matchedBy: e.words && e.meaning ? 'both' : e.words ? 'words' : 'meaning',
      ...(similarity.has(e.memory.id) ? { similarity: similarity.get(e.memory.id)! } : {}),
    }));
}
