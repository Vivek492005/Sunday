// Tests for Second Brain search by words and meaning. A small "concept"
// embedder stands in for the real model: each vector counts the words of a
// few topics, plus a constant part so unrelated texts are not orthogonal
// to everything. The real model is checked in the IDE's live test.
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

import { MemoryVectorCache, searchMemories, type TextEmbedder } from './memory-meaning.js';
import { GLOBAL_PROJECT, MemoryStore, memoryTerms } from './second-brain.js';

const TOPICS = [
  ['deploy', 'ship', 'docker', 'containers', 'staging', 'server', 'release'],
  ['paneer', 'food', 'recipe', 'tikka'],
  ['pnpm', 'npm', 'yarn', 'package', 'manager'],
];

class TopicEmbedder implements TextEmbedder {
  readonly name = 'topics-v1';
  readonly calls: string[][] = [];
  async embed(texts: string[]): Promise<Float32Array[]> {
    this.calls.push(texts);
    return texts.map((t) => {
      const words = t.toLowerCase().split(/[^a-z]+/);
      const v = new Float32Array(TOPICS.length + 1);
      TOPICS.forEach((topic, i) => (v[i] = words.filter((w) => topic.includes(w)).length));
      v[TOPICS.length] = 0.2;
      const n = Math.hypot(...v);
      return v.map((x) => x / n);
    });
  }
}

class FailingEmbedder implements TextEmbedder {
  readonly name = 'broken';
  async embed(): Promise<Float32Array[]> {
    throw new Error('model failed to load');
  }
}

const DEPLOY = 'We deploy with Docker Compose on the staging box before every release.';
const FOOD = 'My favourite food is paneer tikka.';
const PNPM = 'Use pnpm, never npm or yarn, in this repo.';

let homeDir: string;
let store: MemoryStore;
let embedder: TopicEmbedder;

beforeEach(async () => {
  homeDir = await mkdtemp(join(tmpdir(), 'sunday-meaning-'));
  store = new MemoryStore({ homeDir });
  embedder = new TopicEmbedder();
});

async function seed(...texts: string[]): Promise<void> {
  for (const text of texts) await store.save({ text, project: 'p1', tags: [], source: 'manual' });
}

const texts = (hits: Array<{ memory: { text: string } }>) => hits.map((h) => h.memory.text);

describe('searchMemories', () => {
  it('without an embedder returns exactly the word search, marked as words', async () => {
    await seed(DEPLOY, FOOD, PNPM, 'Staging credentials live in the vault.');
    const hits = await searchMemories(store, 'staging deploy', { limit: 5 });
    expect(texts(hits)).toEqual((await store.search('staging deploy', { limit: 5 })).map((m) => m.text));
    expect(hits.every((h) => h.matchedBy === 'words')).toBe(true);
  });

  it('finds a note by meaning when it shares no word with the question', async () => {
    await seed(DEPLOY, FOOD, PNPM);
    const query = 'how do we ship containers to the test server';
    expect(await store.search(query)).toEqual([]); // words alone find nothing
    const hits = await searchMemories(store, query, {}, embedder);
    expect(texts(hits)).toEqual([DEPLOY]);
    expect(hits[0]!.matchedBy).toBe('meaning');
    expect(hits[0]!.similarity).toBeGreaterThan(0.9);
  });

  it('an unrelated question finds nothing, as with words alone', async () => {
    await seed(DEPLOY, FOOD, PNPM);
    expect(await searchMemories(store, 'best cricket team in the league', {}, embedder)).toEqual([]);
  });

  it('a note matched by words and meaning ranks above one matched by words only', async () => {
    const vault = 'Credentials for the box live in the vault.';
    await seed(vault, DEPLOY);
    const hits = await searchMemories(store, 'deploy box', {}, embedder);
    expect(hits.map((h) => [h.memory.text, h.matchedBy])).toEqual([
      [DEPLOY, 'both'],
      [vault, 'words'],
    ]);
  });

  it('drops a meaning-only note far below the best one (the gap rule)', async () => {
    const mixed = 'ship docker paneer food';
    await seed(DEPLOY, mixed);
    const hits = await searchMemories(store, 'containers server', {}, embedder);
    // `mixed` is above the similarity floor but far below DEPLOY.
    expect(hits[0]!.memory.text).toBe(DEPLOY);
    expect(texts(hits)).not.toContain(mixed);
  });

  it('embeds each note once and only new notes afterwards; deleted notes leave the cache', async () => {
    await seed(DEPLOY, FOOD);
    await searchMemories(store, 'ship containers', {}, embedder);
    expect(embedder.calls).toHaveLength(2); // the notes, then the query
    expect([...embedder.calls[0]!].sort()).toEqual([DEPLOY, FOOD].sort());
    expect(embedder.calls[1]).toEqual(['ship containers']);
    embedder.calls.length = 0;
    await searchMemories(store, 'yarn', {}, embedder);
    expect(embedder.calls).toEqual([['yarn']]);
    embedder.calls.length = 0;
    await seed(PNPM);
    await searchMemories(store, 'yarn', {}, embedder);
    expect(embedder.calls).toEqual([[PNPM], ['yarn']]);

    const food = (await store.list()).find((m) => m.text === FOOD)!;
    await store.delete(food.id);
    await searchMemories(store, 'yarn', {}, embedder);
    const file = MemoryVectorCache.fileFor(store.memoryDir, embedder.name);
    const cached = JSON.parse(await readFile(file, 'utf8')) as { model: string; notes: Record<string, unknown> };
    expect(cached.model).toBe('topics-v1');
    expect(Object.keys(cached.notes)).not.toContain(food.id);
    expect(Object.keys(cached.notes)).toHaveLength(2);
  });

  it('a note whose text changed on disk is embedded again', async () => {
    await seed(DEPLOY, FOOD);
    await searchMemories(store, 'ship containers', {}, embedder);
    const notesFile = join(store.memoryDir, 'memories.jsonl');
    const edited = 'My favourite food is dal makhani.';
    await writeFile(notesFile, (await readFile(notesFile, 'utf8')).replace(FOOD, edited));
    embedder.calls.length = 0;
    await searchMemories(store, 'yarn', {}, embedder);
    expect(embedder.calls).toEqual([[edited], ['yarn']]);
  });

  it('a corrupt cache file is ignored and rebuilt', async () => {
    await seed(DEPLOY);
    const file = MemoryVectorCache.fileFor(store.memoryDir, embedder.name);
    await writeFile(file, '{not json', 'utf8');
    const hits = await searchMemories(store, 'ship containers', {}, embedder);
    expect(texts(hits)).toEqual([DEPLOY]);
    expect(JSON.parse(await readFile(file, 'utf8')).model).toBe('topics-v1');
  });

  it('when embedding fails it reports once and falls back to the word search', async () => {
    await seed(DEPLOY, 'Staging credentials live in the vault.');
    const errors: unknown[] = [];
    const hits = await searchMemories(store, 'staging', { onError: (e) => errors.push(e) }, new FailingEmbedder());
    expect(errors).toHaveLength(1);
    expect(texts(hits)).toEqual((await store.search('staging')).map((m) => m.text));
  });

  it('meaning search keeps to the projects asked for', async () => {
    await store.save({ text: DEPLOY, project: 'other', tags: [], source: 'manual' });
    await store.save({ text: FOOD, project: 'p1', tags: [], source: 'manual' });
    const hits = await searchMemories(store, 'ship containers', { projects: ['p1', GLOBAL_PROJECT] }, embedder);
    expect(texts(hits)).not.toContain(DEPLOY);
  });

  it('a question with no searchable words still finds by meaning, else lists the newest like the word search', async () => {
    await seed(DEPLOY, FOOD);
    expect(memoryTerms('do we do it')).toEqual([]);
    const none = await searchMemories(store, 'do we do it', { limit: 5 }, embedder);
    expect(texts(none)).toEqual((await store.search('do we do it', { limit: 5 })).map((m) => m.text));
  });

  it('respects the limit', async () => {
    await seed(DEPLOY, 'Release notes ship with every deploy.', 'Docker images build on the staging server.');
    const hits = await searchMemories(store, 'containers', { limit: 2 }, embedder);
    expect(hits).toHaveLength(2);
  });
});
