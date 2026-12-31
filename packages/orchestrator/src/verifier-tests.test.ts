/**
 * The verifier with the project's own tests: a mock host whose runCommand is
 * scripted per folder, and worktrees that are real temp folders holding a
 * Node project (so the test command is found and its packages look installed).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ToolRegistry } from '@sunday/tools';
import type { ChatEvent } from '@sunday/protocol';
import { FileOrchestrationStateStore, getOrchestrationRunState, runOrchestration } from './runner.js';
import type { HostCommandRequest, HostCommandResult, OrchestratorHost, SubAgentRunOptions } from './host.js';
import type { OrchestrationEvent, PlannedUnit } from './schemas.js';

function nodeProject(dir: string): string {
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' }, devDependencies: { vitest: '^3' } }));
  fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), '');
  fs.mkdirSync(path.join(dir, 'node_modules'));
  return dir;
}

const unit = (id: string, owns: string[]): PlannedUnit => ({ id, title: `unit ${id}`, owns_paths: owns, acceptance: ['it works'], budget: 5 });
const exit = (code: number, output = ''): HostCommandResult => ({ ran: true, exitCode: code, timedOut: false, output });

interface Harness {
  host: OrchestratorHost;
  events: OrchestrationEvent[];
  agents: SubAgentRunOptions[];
  commands: HostCommandRequest[];
}

/**
 * `answer(cwd, n)` gives the n-th (0-based) command result for a folder;
 * `isRoot` tells the workspace root apart from the units' worktrees.
 */
function harness(answer: (isRoot: boolean, n: number) => HostCommandResult, root: string): Harness {
  const events: OrchestrationEvent[] = [];
  const agents: SubAgentRunOptions[] = [];
  const commands: HostCommandRequest[] = [];
  const perFolder = new Map<string, number>();
  const tools = new ToolRegistry();
  tools.register({
    definition: { name: 'git_diff', description: 'fake', parameters: { type: 'object', properties: {} } },
    async execute() {
      return { output: '+++ b/src/cart.ts\n+export const total = 1;' };
    },
  });
  const host: OrchestratorHost = {
    router: {} as OrchestratorHost['router'],
    tools,
    defaultModel: 'test-model',
    async dispatch(method: string, params: unknown): Promise<unknown> {
      const p = params as Record<string, string>;
      if (method === 'worktree/add') return { path: nodeProject(fs.mkdtempSync(path.join(os.tmpdir(), 'sun-vt-wt-'))), branch: p['branch'] };
      if (method === 'worktree/merge') return { merged: true, sha: 'sha-1', target: 'main' };
      if (method === 'worktree/remove') return { removed: true };
      if (method === 'checkpoint/create') return { id: 'cp', sha: 'abc', createdAt: new Date().toISOString() };
      throw new Error(`unexpected dispatch: ${method}`);
    },
    notify: (e) => void events.push(e),
    async runSubAgent(o: SubAgentRunOptions): Promise<void> {
      agents.push(o);
      if (o.title.startsWith('SUNDAY verifier:')) {
        o.onEvent({ type: 'text-delta', delta: JSON.stringify({ verdict: 'pass', evidence: 'criteria read and met' }) } as ChatEvent);
      }
      o.onEvent({ type: 'turn-end', finishReason: 'stop' } as ChatEvent);
    },
    async runCommand(req: HostCommandRequest): Promise<HostCommandResult> {
      commands.push(req);
      const n = perFolder.get(req.cwd) ?? 0;
      perFolder.set(req.cwd, n + 1);
      return answer(req.cwd === root, n);
    },
  };
  return { host, events, agents, commands };
}

const store = (): FileOrchestrationStateStore => new FileOrchestrationStateStore(fs.mkdtempSync(path.join(os.tmpdir(), 'sun-vt-store-')));
const verifiers = (h: Harness): SubAgentRunOptions[] => h.agents.filter((a) => a.title.startsWith('SUNDAY verifier:'));
const features = (h: Harness): SubAgentRunOptions[] => h.agents.filter((a) => a.title.startsWith('SUNDAY feature:'));
const ROOT = '/tmp/sun-vt-root';

describe('verifier with the project tests (sequential)', () => {
  it('tests that break after the change fail the attempt without asking the verifier, and the agent gets the output', async () => {
    // Worktree runs: baseline passes, attempt 1 fails, attempt 2 passes.
    const h = harness((_root, n) => (n === 1 ? exit(1, 'FAIL src/cart.test.ts > total') : exit(0, 'Tests 4 passed')), ROOT);
    const result = await runOrchestration(h.host, { goal: 'g', workspaceRoot: ROOT, plan: { units: [unit('u1', ['src/**'])] }, store: store() });

    expect(result.units.map((u) => `${u.id}:${u.status}`)).toEqual(['u1:merged']);
    expect(h.commands.map((c) => c.command)).toEqual(['pnpm test', 'pnpm test', 'pnpm test']);
    // Asked once: for the attempt whose tests passed.
    expect(verifiers(h)).toHaveLength(1);
    expect(verifiers(h)[0].prompt).toContain('TEST RESULT (run by Sunday, not by you)');
    expect(verifiers(h)[0].prompt).toContain('- after the change: passed (exit code 0)');
    // The retry carries the failing test output back to the Feature Agent.
    expect(features(h)).toHaveLength(2);
    expect(features(h)[1].prompt).toContain('the project tests fail after this change');
    expect(features(h)[1].prompt).toContain('FAIL src/cart.test.ts > total');
    const verifying = h.events.filter((e) => e.phase === 'verifying').map((e) => e.detail ?? '');
    expect(verifying[0]).toContain('failed after this change (they passed before it)');
  });

  it('tests that already failed before the change go to the verifier as context and do not block', async () => {
    const h = harness(() => exit(1, 'FAIL old.test.ts'), ROOT);
    const result = await runOrchestration(h.host, { goal: 'g', workspaceRoot: ROOT, plan: { units: [unit('u1', ['src/**'])] }, store: store() });

    expect(result.units[0].status).toBe('merged');
    expect(features(h)).toHaveLength(1);
    expect(verifiers(h)[0].prompt).toContain('- before the change: failed (exit code 1)');
    expect(h.events.find((e) => e.phase === 'verifying')?.detail).toContain('also failed before this change');
  });

  it('tests the policy refused are reported as not run, and the verifier is told it cannot run commands', async () => {
    const h = harness(() => ({ ran: false, reason: "tool 'run_terminal' requires explicit user approval" }), ROOT);
    await runOrchestration(h.host, { goal: 'g', workspaceRoot: ROOT, plan: { units: [unit('u1', ['src/**'])] }, store: store() });

    const v = verifiers(h)[0];
    expect(v.prompt).toContain('Project tests: NOT RUN.');
    expect(v.prompt).toContain('requires explicit user approval');
    expect(v.systemPrompt).toContain('You cannot run commands');
    expect(v.systemPrompt).not.toContain('Run the FULL test suite');
    expect(h.events.find((e) => e.phase === 'verifying')?.detail).toContain('tests not run:');
  });
});

describe('verifier with the project tests (parallel merge)', () => {
  it('root tests that break after the merge fail the run without asking the verifier', async () => {
    const root = nodeProject(fs.mkdtempSync(path.join(os.tmpdir(), 'sun-vt-root-')));
    // Root: baseline passes, after the merge fails. Worktrees always pass.
    const h = harness((isRoot, n) => (isRoot && n >= 1 ? exit(1, 'FAIL integration.test.ts') : exit(0)), root);
    const s = store();
    await runOrchestration(h.host, {
      goal: 'g',
      workspaceRoot: root,
      plan: { units: [unit('u1', ['src/a/**']), unit('u2', ['src/b/**'])] },
      parallel: true,
      maxParallel: 2,
      store: s,
    });

    expect(h.commands.filter((c) => c.cwd === root)).toHaveLength(2);
    // Each unit was verified; the merged result was not sent to the verifier.
    expect(verifiers(h).map((v) => v.title).sort()).toEqual(['SUNDAY verifier: u1', 'SUNDAY verifier: u2']);
    const failed = h.events.find((e) => e.phase === 'failed' && e.unitId === '');
    expect(failed?.detail).toContain('the project tests fail after this change');
    expect(failed?.detail).toContain('FAIL integration.test.ts');
    expect(getOrchestrationRunState(failed?.runId ?? '')?.status).toBe('failed');
  });
});
