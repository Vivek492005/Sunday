/**
 * recall_memory with meaning-based search. The model is replaced by a tiny
 * topic embedder (vi.mock of ./memory-embedder.js), so this runs without the
 * real model; the IDE's memoryMeaning.live.test.ts covers the real one.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { projectIdFor } from '@sunday/context';
import { MemoryStore, type TextEmbedder } from '@sunday/skills';

const TOPICS = ['deploy docker compose staging ship containers test server', 'tabs spaces indent'];
function vec(text: string): Float32Array {
  const words = new Set(text.toLowerCase().split(/\W+/));
  const v = new Float32Array(TOPICS.length);
  TOPICS.forEach((t, i) => {
    v[i] = t.split(' ').filter((w) => words.has(w)).length;
  });
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}
const state = vi.hoisted(() => ({ embedder: undefined as TextEmbedder | undefined, warned: [] as unknown[] }));
vi.mock('./memory-embedder.js', () => ({
  memoryEmbedder: () => state.embedder,
  warnMeaningSearchFailed: (e: unknown) => state.warned.push(e),
}));

const { createSundaydTools } = await import('./agent-tools.js');

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'sunday-recall-meaning-'));
  const ws = join(root, 'ws');
  const home = join(root, 'home');
  const store = new MemoryStore({ homeDir: home });
  await store.save({
    text: 'We deploy with Docker Compose on the staging box before every release.',
    project: projectIdFor(ws), tags: ['decision'], source: 'auto',
  });
  await store.save({ text: 'I prefer tabs over spaces.', project: 'global', tags: ['preference'], source: 'manual' });
  const tools = createSundaydTools({
    workspaceDir: ws,
    userDir: home,
    // Never read the developer's real MCP config.
    mcp: { userConfigPath: join(ws, 'no-user-mcp.json'), workspaceConfigPath: join(ws, 'no-ws-mcp.json') },
  });
  await tools.ready;
  return { ws, tools };
}

describe('recall_memory with meaning-based search', () => {
  it('finds a note that shares no words with the query, and says it matched by meaning', async () => {
    state.embedder = { name: 'topics-v1', embed: async (texts) => texts.map(vec) };
    const { ws, tools } = await setup();
    const r = await tools.registry.call('recall_memory', { query: 'ship containers to the test server' }, { cwd: ws });
    expect(r.isError).toBeFalsy();
    expect(r.output).toContain('Docker Compose on the staging box before every release. (related by meaning)');
    expect(r.output).not.toContain('tabs');
  });

  it('a word match carries no meaning label', async () => {
    state.embedder = { name: 'topics-v1', embed: async (texts) => texts.map(vec) };
    const { ws, tools } = await setup();
    const r = await tools.registry.call('recall_memory', { query: 'tabs' }, { cwd: ws });
    expect(r.output).toContain('[global] [preference] I prefer tabs over spaces.');
    expect(r.output).not.toContain('(related by meaning)');
  });

  it('a failing model falls back to word search and reports it', async () => {
    state.warned = [];
    state.embedder = { name: 'broken', embed: async () => Promise.reject(new Error('model gone')) };
    const { ws, tools } = await setup();
    const words = await tools.registry.call('recall_memory', { query: 'docker' }, { cwd: ws });
    expect(words.output).toContain('Docker Compose');
    const none = await tools.registry.call('recall_memory', { query: 'ship containers to the test server' }, { cwd: ws });
    expect(none.output).toMatch(/^No saved notes match/);
    expect(state.warned.map((e) => (e as Error).message)).toContain('model gone');
  });
});
