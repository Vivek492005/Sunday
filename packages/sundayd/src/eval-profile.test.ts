// QUALITY_PLAN E3: the bare eval profile, and the rule that it is ignored
// outside eval runs.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRequest } from '@sunday/protocol';
import { createDefaultRegistry } from '@sunday/tools';
import { SundayDaemon } from './daemon.js';
import { BARE_TOOL_NAMES, evalProfileFromEnv, restrictRegistry } from './eval-profile.js';
import { INJECTION_GUARD } from './system-prompt.js';

describe('evalProfileFromEnv', () => {
  const quiet = () => undefined;

  it('is bare only when SUNDAY_EVAL=1 and SUNDAY_EVAL_PROFILE=bare', () => {
    expect(evalProfileFromEnv({ SUNDAY_EVAL: '1', SUNDAY_EVAL_PROFILE: 'bare' }, quiet)).toBe('bare');
  });

  it('ignores the profile outside eval runs, and says so', () => {
    const warnings: string[] = [];
    expect(evalProfileFromEnv({ SUNDAY_EVAL_PROFILE: 'bare' }, (m) => warnings.push(m))).toBe('full');
    expect(evalProfileFromEnv({ SUNDAY_EVAL: '0', SUNDAY_EVAL_PROFILE: 'bare' }, quiet)).toBe('full');
    expect(evalProfileFromEnv({ SUNDAY_EVAL: 'true', SUNDAY_EVAL_PROFILE: 'bare' }, quiet)).toBe('full');
    expect(warnings.join('\n')).toMatch(/ignoring SUNDAY_EVAL_PROFILE=bare/);
  });

  it('defaults to full and rejects unknown values', () => {
    expect(evalProfileFromEnv({}, quiet)).toBe('full');
    expect(evalProfileFromEnv({ SUNDAY_EVAL: '1', SUNDAY_EVAL_PROFILE: 'none' }, quiet)).toBe('full');
  });

  it('warns loudly when bare is active', () => {
    const warnings: string[] = [];
    evalProfileFromEnv({ SUNDAY_EVAL: '1', SUNDAY_EVAL_PROFILE: 'bare' }, (m) => warnings.push(m));
    expect(warnings.join('\n')).toMatch(/EVAL PROFILE "bare" ACTIVE/);
  });
});

describe('restrictRegistry', () => {
  it('keeps exactly the basic tools from the default registry', () => {
    const full = createDefaultRegistry();
    const bare = restrictRegistry(full);
    expect(bare.names().sort()).toEqual([...BARE_TOOL_NAMES].sort());
    expect(full.names().length).toBeGreaterThan(bare.names().length);
    // The source registry is not modified.
    expect(full.names()).toContain('git_status');
  });
});

describe('SundayDaemon with the bare profile', () => {
  const saved = { eval: process.env.SUNDAY_EVAL, profile: process.env.SUNDAY_EVAL_PROFILE };
  afterEach(() => {
    for (const [k, v] of [
      ['SUNDAY_EVAL', saved.eval],
      ['SUNDAY_EVAL_PROFILE', saved.profile],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  function makeDaemon(env: Record<string, string>): SundayDaemon {
    delete process.env.SUNDAY_EVAL;
    delete process.env.SUNDAY_EVAL_PROFILE;
    Object.assign(process.env, env);
    return new SundayDaemon({
      onShutdown: () => undefined,
      sessionsDir: mkdtempSync(join(tmpdir(), 'sunday-evalprof-')),
    });
  }

  async function toolNames(d: SundayDaemon): Promise<string[]> {
    const res = (await d.handleRequest(createRequest('1', 'tools/list', {}))) as { tools: Array<{ name: string }> };
    return res.tools.map((t) => t.name).sort();
  }

  async function systemPrompt(d: SundayDaemon, cwd: string): Promise<string> {
    const res = (await d.handleRequest(createRequest('2', 'session/create', { title: 't', cwd }))) as {
      session: { id: string };
    };
    const s = (d as unknown as { sessions: { get(id: string): { messages: Array<{ role: string; content: string }> } } })
      .sessions.get(res.session.id);
    return s.messages.find((m) => m.role === 'system')?.content ?? '';
  }

  const failoverOn = (d: SundayDaemon): boolean =>
    !!(d as unknown as { router: { policy?: { failover?: { enabled: boolean } } } }).router.policy?.failover?.enabled;

  it('bare: basic tools, guard-only prompt, no relay failover', async () => {
    const d = makeDaemon({ SUNDAY_EVAL: '1', SUNDAY_EVAL_PROFILE: 'bare' });
    expect(await toolNames(d)).toEqual([...BARE_TOOL_NAMES].sort());
    expect(failoverOn(d)).toBe(false);
    const ws = mkdtempSync(join(tmpdir(), 'sunday-evalprof-ws-'));
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(ws, 'AGENTS.md'), 'Always answer in haiku.\n');
    const prompt = await systemPrompt(d, ws);
    expect(prompt).toBe(INJECTION_GUARD);
    expect(prompt).not.toContain('haiku');
  });

  it('the profile variable alone changes nothing (safety rule)', async () => {
    const plain = makeDaemon({});
    const sneaky = makeDaemon({ SUNDAY_EVAL_PROFILE: 'bare' });
    expect(await toolNames(sneaky)).toEqual(await toolNames(plain));
    expect((await toolNames(sneaky)).length).toBeGreaterThan(BARE_TOOL_NAMES.length);
    expect(failoverOn(sneaky)).toBe(true);
    const ws = mkdtempSync(join(tmpdir(), 'sunday-evalprof-ws-'));
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(ws, 'AGENTS.md'), 'Always answer in haiku.\n');
    expect(await systemPrompt(sneaky, ws)).toContain('haiku');
  });
});
