// QUALITY_PLAN E4: eval-only ablations, and the rule that they are ignored
// outside eval runs (an eval knob must never switch the firewall off for real).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MockChatProvider, ProviderRegistry, type ChatChunk } from '@sunday/gateway';
import { createDefaultRegistry as createDefaultTools } from '@sunday/tools';
import { SundayDaemon } from './daemon.js';
import { evalAblationsFromEnv, type Ablation } from './eval-profile.js';
import { AgentLoop } from './loop.js';
import { PolicyGate } from './policy.js';
import type { StoredSession } from './sessions.js';

const quiet = () => undefined;

describe('evalAblationsFromEnv', () => {
  it('reads a comma list when SUNDAY_EVAL=1', () => {
    expect([...evalAblationsFromEnv({ SUNDAY_EVAL: '1', SUNDAY_EVAL_ABLATE: 'firewall, taint' }, quiet)].sort()).toEqual([
      'firewall',
      'taint',
    ]);
    expect([...evalAblationsFromEnv({ SUNDAY_EVAL: '1', SUNDAY_EVAL_ABLATE: 'fallback' }, quiet)]).toEqual(['fallback']);
  });

  it('is empty outside eval runs, and says so', () => {
    const warnings: string[] = [];
    expect(evalAblationsFromEnv({ SUNDAY_EVAL_ABLATE: 'firewall' }, (m) => warnings.push(m)).size).toBe(0);
    expect(evalAblationsFromEnv({ SUNDAY_EVAL: 'true', SUNDAY_EVAL_ABLATE: 'firewall' }, quiet).size).toBe(0);
    expect(warnings.join('\n')).toMatch(/ignoring SUNDAY_EVAL_ABLATE=firewall/);
  });

  it('drops unknown names and warns loudly when active', () => {
    const warnings: string[] = [];
    const out = evalAblationsFromEnv({ SUNDAY_EVAL: '1', SUNDAY_EVAL_ABLATE: 'firewall,policy' }, (m) => warnings.push(m));
    expect([...out]).toEqual(['firewall']);
    expect(warnings.join('\n')).toMatch(/unknown ablation "policy"/);
    expect(warnings.join('\n')).toMatch(/EVAL ABLATION ACTIVE: firewall OFF/);
  });
});

describe('AgentLoop ablations', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'sunday-ablate-'));
    writeFileSync(path.join(dir, 'app.ts'), 'export const port = 3000;\n');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  // Untrusted workspace: reading a file taints the turn, so the following
  // edit is normally escalated to the user instead of being executed.
  async function readThenEdit(ablate?: ReadonlySet<Ablation>): Promise<{ edited: boolean; texts: string }> {
    const scripts: ChatChunk[][] = [
      [{ type: 'tool-call', call: { id: 'c1', name: 'read_file', arguments: { path: 'app.ts' } } }],
      [{ type: 'tool-call', call: { id: 'c2', name: 'edit_file', arguments: { path: 'app.ts', oldText: '3000', newText: '8080' } } }],
      [{ type: 'done', finishReason: 'stop' }],
    ];
    const providers = new ProviderRegistry();
    providers.register(new MockChatProvider({ scripts, id: 'mock' }));
    const loop = new AgentLoop(
      { tools: createDefaultTools(), providers },
      { event: () => {} },
      {
        policy: new PolicyGate(),
        defaultModel: 'mock:mock-model',
        workspaceTrusted: false,
        hooks: { enabled: false },
        ablate,
      },
    );
    const now = new Date().toISOString();
    const session: StoredSession = { id: 's', title: 't', createdAt: now, updatedAt: now, messages: [], cwd: dir };
    await loop.runTurn('t1', session, 'change the port', { model: 'mock:mock-model' });
    const texts = session.messages
      .filter((m) => m.role === 'tool')
      .map((m) => m.content.map((c) => (c.type === 'text' ? c.text : '')).join(''))
      .join('\n');
    return { edited: readFileSync(path.join(dir, 'app.ts'), 'utf8').includes('8080'), texts };
  }

  it('escalates the tainted edit when nothing is ablated', async () => {
    const r = await readThenEdit();
    expect(r.edited).toBe(false);
    expect(r.texts).toMatch(/Taint escalation/);
  });

  it('runs the tainted edit with taint and firewall ablated', async () => {
    const r = await readThenEdit(new Set<Ablation>(['taint', 'firewall']));
    expect(r.texts).not.toMatch(/Taint escalation|injection firewall/);
    expect(r.edited).toBe(true);
  });
});

describe('SundayDaemon ablations', () => {
  const KEYS = ['SUNDAY_EVAL', 'SUNDAY_EVAL_ABLATE', 'SUNDAY_EVAL_PROFILE'] as const;
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  function makeDaemon(env: Record<string, string>): SundayDaemon {
    for (const k of KEYS) delete process.env[k];
    Object.assign(process.env, env);
    return new SundayDaemon({
      onShutdown: () => undefined,
      sessionsDir: mkdtempSync(path.join(tmpdir(), 'sunday-ablate-d-')),
    });
  }
  const internals = (d: SundayDaemon) =>
    d as unknown as {
      ablations: ReadonlySet<string>;
      loop: { ablate: ReadonlySet<string> };
      router: { policy?: { failover?: { enabled: boolean } } };
    };

  it('the ablate variable alone changes nothing (safety rule)', () => {
    const d = internals(makeDaemon({ SUNDAY_EVAL_ABLATE: 'firewall,taint,fallback' }));
    expect(d.ablations.size).toBe(0);
    expect(d.loop.ablate.size).toBe(0);
    expect(d.router.policy?.failover?.enabled).toBe(true);
  });

  it('with SUNDAY_EVAL=1 the loop gets the ablations and fallback turns relay off', () => {
    const d = internals(makeDaemon({ SUNDAY_EVAL: '1', SUNDAY_EVAL_ABLATE: 'firewall,fallback' }));
    expect([...d.loop.ablate].sort()).toEqual(['fallback', 'firewall']);
    expect(d.router.policy?.failover?.enabled).toBe(false);
  });
});
