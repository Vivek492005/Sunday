// End to end: in a real agent turn, the model is offered recall_memory, the
// call runs without an approval prompt (it only reads), and the full note
// from this project goes back to the model. Another project's note does not.
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectIdFor } from '@sunday/context';
import { MockChatProvider, ProviderRegistry, type ChatChunk, type ChatRequest } from '@sunday/gateway';
import { MemoryStore } from '@sunday/skills';
import { createSundaydTools } from './agent-tools.js';
import { AgentLoop } from './loop.js';
import type { StoredSession } from './sessions.js';

class RecordingProvider extends MockChatProvider {
  readonly requests: ChatRequest[] = [];
  override async *chat(req: ChatRequest): AsyncIterable<ChatChunk> {
    this.requests.push(req);
    yield* super.chat(req);
  }
}

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'sunday-recall-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('recall_memory in an agent turn', () => {
  it('runs without approval and hands the full note back to the model', async () => {
    const ws = path.join(root, 'ws');
    const home = path.join(root, 'home');
    await mkdir(ws, { recursive: true });
    await mkdir(home, { recursive: true });
    const store = new MemoryStore({ homeDir: home });
    await store.save({
      text: 'We decided to keep the job queue on Postgres because Redis was one more service to run.',
      project: projectIdFor(ws), tags: ['decision'], source: 'auto',
    });
    await store.save({
      text: 'We decided the queue uses SQS.',
      project: projectIdFor(path.join(root, 'other')), tags: ['decision'], source: 'auto',
    });

    const { registry, policy, ready } = createSundaydTools({
      workspaceDir: ws,
      userDir: home,
      mcp: { userConfigPath: path.join(ws, 'none.json'), workspaceConfigPath: path.join(ws, 'none-ws.json') },
    });
    await ready;
    const provider = new RecordingProvider({
      id: 'mock',
      scripts: [
        [{ type: 'tool-call', call: { id: 'c1', name: 'recall_memory', arguments: { query: 'job queue' } } }],
        [{ type: 'text-delta', delta: 'You chose Postgres.' }, { type: 'done', finishReason: 'stop' }],
      ],
    });
    const providers = new ProviderRegistry();
    providers.register(provider);
    // An untrusted folder, the default: reading memory must still not need approval.
    const loop = new AgentLoop(
      { tools: registry, providers },
      { event: () => {} },
      { policy, defaultModel: 'mock:mock-model', workspaceTrusted: false, hooks: { enabled: false } },
    );
    const now = new Date().toISOString();
    const session: StoredSession = { id: 's', title: 't', createdAt: now, updatedAt: now, messages: [], cwd: ws };
    await loop.runTurn('t1', session, 'what did we decide about the job queue?', { model: 'mock:mock-model' });

    expect(provider.requests[0]?.tools?.map((t) => t.name)).toContain('recall_memory');
    const toolText = session.messages
      .filter((m) => m.role === 'tool')
      .map((m) => m.content.map((c) => (c.type === 'text' ? c.text : '')).join(''))
      .join('\n');
    expect(toolText).toContain('because Redis was one more service to run.');
    expect(toolText).not.toContain('SQS');
    expect(toolText).not.toMatch(/approv/i);
    // The model's second request carries the tool result.
    expect(JSON.stringify(provider.requests[1]?.messages ?? [])).toContain('one more service to run');
  });
});
