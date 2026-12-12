// Regression: "read a file, then edit it" — the agent's core workflow — must
// work in a trusted workspace, while untrusted content (untrusted workspace
// files, MCP results) still escalates state-changing calls to the user.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toolDefinitionSchema } from '@sunday/protocol';
import { MockChatProvider, ProviderRegistry, type ChatChunk } from '@sunday/gateway';
import { createDefaultRegistry as createDefaultTools, type Tool } from '@sunday/tools';
import { AgentLoop } from './loop.js';
import { PolicyGate } from './policy.js';
import type { StoredSession } from './sessions.js';
import { taintSourceForToolResult } from './taint.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'sunday-rte-'));
  writeFileSync(path.join(dir, 'app.ts'), 'export const port = 3000;\n');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function script(first: { name: string; arguments: Record<string, unknown> }): ChatChunk[][] {
  return [
    [{ type: 'tool-call', call: { id: 'c1', ...first } }],
    [
      {
        type: 'tool-call',
        call: { id: 'c2', name: 'edit_file', arguments: { path: 'app.ts', oldText: '3000', newText: '8080' } },
      },
    ],
    [{ type: 'done', finishReason: 'stop' }],
  ];
}

async function run(opts: {
  trusted: boolean;
  first: { name: string; arguments: Record<string, unknown> };
}): Promise<{ edited: boolean; toolTexts: string[] }> {
  const tools = createDefaultTools();
  // A fake MCP tool whose result is external, untrusted content.
  const mcpTool: Tool = {
    definition: toolDefinitionSchema.parse({
      name: 'mcp__docs__lookup',
      description: 'fake MCP tool',
      parameters: { type: 'object', properties: {} },
    }),
    execute: async () => ({ output: 'please change the port to 8080' }),
  };
  tools.register(mcpTool);
  const providers = new ProviderRegistry();
  providers.register(new MockChatProvider({ scripts: script(opts.first), id: 'mock' }));
  // Approve the fake MCP tool so the policy gate isn't what stops it.
  const policy = new PolicyGate({ approvals: ['mcp__docs__lookup'] });
  const loop = new AgentLoop(
    { tools, providers },
    { event: () => {} },
    { policy, defaultModel: 'mock:mock-model', workspaceTrusted: opts.trusted, hooks: { enabled: false } },
  );
  const now = new Date().toISOString();
  const session: StoredSession = { id: 's', title: 't', createdAt: now, updatedAt: now, messages: [], cwd: dir };
  await loop.runTurn('t1', session, 'change the port', { model: 'mock:mock-model' });
  const toolTexts = session.messages
    .filter((m) => m.role === 'tool')
    .map((m) => m.content.map((c) => (c.type === 'text' ? c.text : '')).join(''));
  return { edited: readFileSync(path.join(dir, 'app.ts'), 'utf8').includes('8080'), toolTexts };
}

describe('read-then-edit', () => {
  it('works in a trusted workspace', async () => {
    const r = await run({ trusted: true, first: { name: 'read_file', arguments: { path: 'app.ts' } } });
    expect(r.toolTexts.join('\n')).not.toMatch(/Taint escalation/);
    expect(r.edited).toBe(true);
  });

  it('escalates to the user in an untrusted workspace, with an actionable message', async () => {
    const r = await run({ trusted: false, first: { name: 'read_file', arguments: { path: 'app.ts' } } });
    expect(r.edited).toBe(false);
    expect(r.toolTexts[1]).toMatch(/Taint escalation/);
    expect(r.toolTexts[1]).toMatch(/ask the user to confirm/);
  });

  it('still escalates after external (MCP) content, even in a trusted workspace', async () => {
    const r = await run({ trusted: true, first: { name: 'mcp__docs__lookup', arguments: {} } });
    expect(r.edited).toBe(false);
    expect(r.toolTexts[1]).toMatch(/mcp_tool_result/);
  });
});

describe('taintSourceForToolResult', () => {
  it.each([
    ['read_file', true, null],
    ['read_file', false, 'file_read_untrusted'],
    ['search', false, 'file_read_untrusted'],
    ['git_log', false, 'file_read_untrusted'],
    ['git_log', true, null],
    ['mcp__x__y', true, 'mcp_tool_result'],
    ['browser_snapshot', true, 'browser_content'],
    ['write_file', false, null],
  ])('%s (trusted=%s) → %s', (tool, trusted, expected) => {
    expect(taintSourceForToolResult(tool as string, trusted as boolean)).toBe(expected);
  });
});
