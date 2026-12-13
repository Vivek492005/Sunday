// Automatic checkpoints: the loop calls beforeFirstWrite once per turn, just
// before the first file-changing tool runs. Before this, checkpoints existed
// only when someone made one by hand.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MockChatProvider, ProviderRegistry, type ChatChunk } from '@sunday/gateway';
import { ToolRegistry, readFileTool, writeFileTool } from '@sunday/tools';
import { autoCheckpointEnabled } from './daemon.js';
import { AgentLoop } from './loop.js';
import { PolicyGate } from './policy.js';
import type { StoredSession } from './sessions.js';

const call = (id: string, name: string, args: Record<string, unknown>): ChatChunk[] => [
  { type: 'tool-call', call: { id, name, arguments: args } },
  { type: 'done', finishReason: 'tool_calls' },
];
const finish: ChatChunk[] = [{ type: 'done', finishReason: 'stop' }];

async function runTurn(
  scripts: ChatChunk[][],
  opts: { policy?: PolicyGate; hook?: (sid: string, tid: string) => Promise<void> } = {},
): Promise<{ dir: string; calls: string[] }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sunday-autockpt-'));
  await fs.writeFile(path.join(dir, 'a.txt'), 'v1\n');
  const tools = new ToolRegistry();
  tools.register(readFileTool);
  tools.register(writeFileTool);
  const providers = new ProviderRegistry();
  providers.register(new MockChatProvider({ scripts, id: 'mock' }));
  const calls: string[] = [];
  const loop = new AgentLoop(
    { tools, providers },
    { event: () => undefined },
    {
      policy: opts.policy ?? new PolicyGate(),
      defaultModel: 'mock:mock-model',
      workspaceTrusted: true,
      beforeFirstWrite:
        opts.hook ??
        (async (sid, tid) => {
          calls.push(`${sid}/${tid}`);
        }),
    },
  );
  const now = new Date().toISOString();
  const session: StoredSession = { id: 's1', title: 't', createdAt: now, updatedAt: now, messages: [], cwd: dir };
  await loop.runTurn('turn-1', session, 'go', { model: 'mock:mock-model' });
  return { dir, calls };
}

describe('automatic checkpoint before agent changes', () => {
  it('runs once per turn, before the first write', async () => {
    const { dir, calls } = await runTurn([
      call('w1', 'write_file', { path: 'a.txt', content: 'v2\n' }),
      call('w2', 'write_file', { path: 'b.txt', content: 'new\n' }),
      finish,
    ]);
    expect(calls).toEqual(['s1/turn-1']);
    expect(await fs.readFile(path.join(dir, 'b.txt'), 'utf8')).toBe('new\n');
  });

  it('is not called for a turn that only reads', async () => {
    const { calls } = await runTurn([call('r1', 'read_file', { path: 'a.txt' }), finish]);
    expect(calls).toEqual([]);
  });

  it('is not called when the write is denied', async () => {
    const { dir, calls } = await runTurn(
      [call('w1', 'write_file', { path: 'a.txt', content: 'v2\n' }), finish],
      { policy: new PolicyGate({ deny: ['write_file'] }) },
    );
    expect(calls).toEqual([]);
    expect(await fs.readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('v1\n');
  });

  it('does not block the change when the snapshot fails', async () => {
    const { dir } = await runTurn([call('w1', 'write_file', { path: 'a.txt', content: 'v2\n' }), finish], {
      hook: async () => {
        throw new Error('disk full');
      },
    });
    expect(await fs.readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('v2\n');
  });

  it('is on by default and off in eval runs or when turned off', () => {
    expect(autoCheckpointEnabled({})).toBe(true);
    expect(autoCheckpointEnabled({ SUNDAY_EVAL: '1' })).toBe(false);
    expect(autoCheckpointEnabled({ SUNDAY_AUTO_CHECKPOINT: '0' })).toBe(false);
  });
});
