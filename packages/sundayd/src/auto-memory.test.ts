// Second Brain automation: memories are extracted from the user's own
// messages and reach later sessions' system prompts. Before this the
// extractor ran only in its own unit tests and nothing read memories.jsonl
// into the prompt.
import { mkdtemp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { projectIdFor } from '@sunday/context';
import { MemoryStore } from '@sunday/skills';
import { AUTO_MEMORY_ENV, loadPromptMemories, rememberFromMessage } from './auto-memory.js';
import { buildSessionSystemPrompt } from './system-prompt.js';

const savedHome = process.env.SUNDAY_HOME;
afterEach(() => {
  if (savedHome === undefined) delete process.env.SUNDAY_HOME;
  else process.env.SUNDAY_HOME = savedHome;
});

async function tempHome(): Promise<{ home: string; store: MemoryStore; ws: string }> {
  const home = await mkdtemp(join(tmpdir(), 'sunday-mem-'));
  const ws = join(home, 'ws');
  await mkdir(ws, { recursive: true });
  return { home, store: new MemoryStore({ homeDir: home }), ws };
}

const env = {};

describe('rememberFromMessage', () => {
  it('saves a decision from the user message, tagged with the project', async () => {
    const { store, ws } = await tempHome();
    const saved = await rememberFromMessage(store, 'We decided to use Postgres for the job queue.', { workspaceRoot: ws, env });
    expect(saved).toHaveLength(1);
    expect(saved[0].tags).toContain('decision');
    expect(saved[0].project).toBe(projectIdFor(ws));
    expect(saved[0].source).toBe('auto');
  });

  it('saves nothing from an ordinary request, and nothing twice', async () => {
    const { store, ws } = await tempHome();
    expect(await rememberFromMessage(store, 'Add a test for the parser.', { workspaceRoot: ws, env })).toHaveLength(0);
    await rememberFromMessage(store, 'I prefer named exports over default exports.', { workspaceRoot: ws, env });
    expect(await rememberFromMessage(store, 'i prefer named exports over default exports', { workspaceRoot: ws, env })).toHaveLength(0);
    expect(await store.list()).toHaveLength(1);
  });

  it('never stores a secret', async () => {
    const { store, ws } = await tempHome();
    const msg = 'We decided to use the key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA for staging.';
    expect(await rememberFromMessage(store, msg, { workspaceRoot: ws, env })).toHaveLength(0);
    expect(await store.list()).toHaveLength(0);
  });

  it('is off during eval runs and when turned off', async () => {
    const { store, ws } = await tempHome();
    const msg = 'We decided to use Postgres for the job queue.';
    expect(await rememberFromMessage(store, msg, { workspaceRoot: ws, env: { SUNDAY_EVAL: '1' } })).toHaveLength(0);
    expect(await rememberFromMessage(store, msg, { workspaceRoot: ws, env: { [AUTO_MEMORY_ENV]: '0' } })).toHaveLength(0);
    expect(await store.list()).toHaveLength(0);
  });
});

describe('Second Brain in the system prompt', () => {
  it("includes this project's and global memories, not other projects'", async () => {
    const { home, store, ws } = await tempHome();
    process.env.SUNDAY_HOME = home;
    await store.save({ text: 'We decided to use Postgres for the job queue.', project: projectIdFor(ws), tags: ['decision'], source: 'auto' });
    await store.save({ text: 'I prefer tabs for indentation.', project: 'global', tags: ['preference'], source: 'manual' });
    await store.save({ text: 'We chose Redis for caching.', project: projectIdFor(join(home, 'other')), tags: ['decision'], source: 'auto' });

    const prompt = await buildSessionSystemPrompt({ workspaceDir: ws, userDir: home });
    expect(prompt).toContain('### Second Brain');
    expect(prompt).toContain('Postgres for the job queue');
    expect(prompt).toContain('tabs for indentation');
    expect(prompt).not.toContain('Redis');
    // The block points the agent at the tool that reaches older notes.
    expect(prompt).toContain('Call recall_memory to search every saved note');
  });

  it('caps how many memories a session carries', async () => {
    const { store, ws } = await tempHome();
    for (let i = 0; i < 12; i++) {
      await store.save({ text: `We decided to use option number ${i}.`, project: projectIdFor(ws), tags: ['decision'], source: 'auto' });
    }
    expect(await loadPromptMemories(store, ws)).toHaveLength(8);
  });

  it('adds no section when there are no memories', async () => {
    const { home, ws } = await tempHome();
    process.env.SUNDAY_HOME = home;
    expect(await buildSessionSystemPrompt({ workspaceDir: ws, userDir: home })).not.toContain('### Second Brain');
  });
});
