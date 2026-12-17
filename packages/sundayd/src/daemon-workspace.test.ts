// Phase 8 Stage 3: daemon/* + mcp/secrets/provide RPC dispatch tests.
import { mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequest } from '@sunday/protocol';
import { SundayDaemon } from './daemon.js';
import { workspaceTrust, isWorkspaceTrusted, isTooBroadTrustRoot } from './trust.js';
import { workspaceSecrets } from './workspace-secrets.js';

const TEST_BOOT_TOKEN = 'test-boot-token';

function makeDaemon(opts: { onWorkspaceTrustChanged?: (root: string) => void } = {}): SundayDaemon {
  // handleRequest() dispatches directly without starting the transport, so
  // the default stdio transport is never started (safe in tests).
  return new SundayDaemon({
    onShutdown: () => undefined,
    onWorkspaceTrustChanged: opts.onWorkspaceTrustChanged,
    bootToken: TEST_BOOT_TOKEN,
  });
}

describe('daemon/configure + daemon/set-workspace-trust + daemon/status', () => {
  beforeEach(() => {
    workspaceTrust.clear();
    workspaceSecrets.clear();
  });
  afterEach(() => {
    workspaceTrust.clear();
    workspaceSecrets.clear();
  });

  it('daemon/configure records the workspace trust verdict when the boot token is sent', async () => {
    const daemon = makeDaemon();
    const ws = mkdtempSync(join(tmpdir(), 'ws-d-'));
    const res = (await daemon.handleRequest(
      createRequest('1', 'daemon/configure', { workspaceRoot: ws, trusted: true, bootToken: TEST_BOOT_TOKEN }),
    )) as { ok: boolean; trustApplied?: boolean };
    expect(res).toEqual({ ok: true, trustApplied: true });
    expect(isWorkspaceTrusted(ws)).toBe(true);
  });

  // Audit item 3: a socket client could trust a folder without the token,
  // which loads its .sunday/mcp.json, hooks and skill scripts.
  it('daemon/configure ignores a trust claim without the boot token, or with a wrong one', async () => {
    const seen: string[] = [];
    const daemon = makeDaemon({ onWorkspaceTrustChanged: (r) => seen.push(r) });
    const ws = mkdtempSync(join(tmpdir(), 'ws-d-'));
    for (const extra of [{}, { bootToken: 'wrong-token' }]) {
      const res = (await daemon.handleRequest(
        createRequest('1', 'daemon/configure', { workspaceRoot: ws, trusted: true, ...extra }),
      )) as { ok: boolean; trustApplied?: boolean };
      expect(res).toEqual({ ok: true, trustApplied: false });
      expect(isWorkspaceTrusted(ws)).toBe(false);
    }
    expect(seen).toHaveLength(0);
  });

  // Wiring gap i: sign-out could not remove the hosted token from a running
  // daemon, which kept calling the hosted gateway with it.
  it('daemon/configure sets the hosted token and removes it when sent null', async () => {
    const before = process.env.SUNDAY_API_TOKEN;
    try {
      delete process.env.SUNDAY_API_TOKEN;
      const daemon = makeDaemon();
      const ws = mkdtempSync(join(tmpdir(), 'ws-d-'));
      await daemon.handleRequest(createRequest('1', 'daemon/configure', { workspaceRoot: ws, sundayApiToken: 'tok-1' }));
      expect(process.env.SUNDAY_API_TOKEN).toBe('tok-1');
      // Omitted: unchanged.
      await daemon.handleRequest(createRequest('2', 'daemon/configure', { workspaceRoot: ws }));
      expect(process.env.SUNDAY_API_TOKEN).toBe('tok-1');
      const res = await daemon.handleRequest(
        createRequest('3', 'daemon/configure', { workspaceRoot: ws, sundayApiToken: null }),
      );
      expect(res).toMatchObject({ ok: true });
      expect(process.env.SUNDAY_API_TOKEN).toBeUndefined();
    } finally {
      if (before === undefined) delete process.env.SUNDAY_API_TOKEN;
      else process.env.SUNDAY_API_TOKEN = before;
    }
  });

  it('daemon/configure lowers trust without the token', async () => {
    const daemon = makeDaemon();
    const ws = mkdtempSync(join(tmpdir(), 'ws-d-'));
    await daemon.handleRequest(createRequest('1', 'daemon/configure', { workspaceRoot: ws, trusted: true, bootToken: TEST_BOOT_TOKEN }));
    expect(isWorkspaceTrusted(ws)).toBe(true);
    const res = (await daemon.handleRequest(
      createRequest('2', 'daemon/configure', { workspaceRoot: ws, trusted: false }),
    )) as { ok: boolean; trustApplied?: boolean };
    expect(res).toEqual({ ok: true, trustApplied: true });
    expect(isWorkspaceTrusted(ws)).toBe(false);
  });

  it('never trusts a drive root or the home folder, which would trust everything below them', async () => {
    const daemon = makeDaemon();
    const drive = parse(tmpdir()).root;
    for (const root of [drive, homedir()]) {
      const res = (await daemon.handleRequest(
        createRequest('1', 'daemon/configure', { workspaceRoot: root, trusted: true, bootToken: TEST_BOOT_TOKEN }),
      )) as { ok: boolean; trustApplied?: boolean };
      expect(res.trustApplied).toBe(false);
      await expect(
        daemon.handleRequest(createRequest('2', 'daemon/set-workspace-trust', { workspaceRoot: root, trusted: true, bootToken: TEST_BOOT_TOKEN })),
      ).rejects.toThrow(/drive root or the home folder/);
    }
    expect(isWorkspaceTrusted(join(homedir(), 'some-repo'))).toBe(false);
    expect(isTooBroadTrustRoot(join(homedir(), 'some-repo'))).toBe(false);
    expect(isTooBroadTrustRoot(drive)).toBe(true);
  });

  it('a configure call without trusted reports nothing about trust', async () => {
    const daemon = makeDaemon();
    const ws = mkdtempSync(join(tmpdir(), 'ws-d-'));
    const res = await daemon.handleRequest(createRequest('1', 'daemon/configure', { workspaceRoot: ws }));
    expect(res).toEqual({ ok: true });
  });

  it('daemon/set-workspace-trust updates the verdict and notifies', async () => {
    const seen: string[] = [];
    const daemon = makeDaemon({ onWorkspaceTrustChanged: (r) => seen.push(r) });
    const ws = mkdtempSync(join(tmpdir(), 'ws-d-'));
    const res = (await daemon.handleRequest(
      createRequest('1', 'daemon/set-workspace-trust', { workspaceRoot: ws, trusted: false, bootToken: TEST_BOOT_TOKEN }),
    )) as { ok: boolean; workspaceRoot: string };
    expect(res.ok).toBe(true);
    expect(isWorkspaceTrusted(ws)).toBe(false);
    expect(seen).toHaveLength(1);
  });

  it('daemon/status lists configured workspaces', async () => {
    const daemon = makeDaemon();
    const wsA = mkdtempSync(join(tmpdir(), 'ws-d-a-'));
    const wsB = mkdtempSync(join(tmpdir(), 'ws-d-b-'));
    await daemon.handleRequest(createRequest('1', 'daemon/configure', { workspaceRoot: wsA, trusted: true, bootToken: TEST_BOOT_TOKEN }));
    await daemon.handleRequest(createRequest('2', 'daemon/configure', { workspaceRoot: wsB, trusted: false }));
    const res = (await daemon.handleRequest(createRequest('3', 'daemon/status', {}))) as {
      workspaces: Array<{ root: string; trusted: boolean }>;
      multiWorkspace: boolean;
    };
    expect(res.multiWorkspace).toBe(true);
    expect(res.workspaces).toHaveLength(2);
    const byRoot = new Map(res.workspaces.map((w) => [w.root, w.trusted]));
    // Roots are canonicalized; look them up the same way the daemon does.
    const { canonicalizeWorkspaceRoot } = await import('./trust.js');
    expect(byRoot.get(canonicalizeWorkspaceRoot(wsA))).toBe(true);
    expect(byRoot.get(canonicalizeWorkspaceRoot(wsB))).toBe(false);
  });

  it('daemon/status reports empty before any workspace is configured', async () => {
    const daemon = makeDaemon();
    const res = (await daemon.handleRequest(createRequest('1', 'daemon/status', {}))) as {
      workspaces: unknown[];
      multiWorkspace: boolean;
    };
    expect(res.workspaces).toEqual([]);
    expect(res.multiWorkspace).toBe(false);
  });
});

describe('mcp/secrets/provide', () => {
  beforeEach(() => {
    workspaceTrust.clear();
    workspaceSecrets.clear();
  });
  afterEach(() => {
    workspaceTrust.clear();
    workspaceSecrets.clear();
  });

  it('stores secrets scoped to the workspace', async () => {
    const daemon = makeDaemon();
    const wsA = mkdtempSync(join(tmpdir(), 'ws-d-'));
    const wsB = mkdtempSync(join(tmpdir(), 'ws-d-'));
    const res = (await daemon.handleRequest(
      createRequest('1', 'mcp/secrets/provide', {
        workspaceRoot: wsA,
        secrets: { API_KEY: 'aaa' },
        bootToken: TEST_BOOT_TOKEN,
      }),
    )) as { ok: boolean; count: number };
    expect(res.ok).toBe(true);
    expect(res.count).toBe(1);
    expect(workspaceSecrets.resolve(wsA, 'API_KEY')).toBe('aaa');
    // Not visible from the other workspace (fail closed).
    expect(workspaceSecrets.resolve(wsB, 'API_KEY')).toBeUndefined();
  });

  it('rejects invalid params', async () => {
    const daemon = makeDaemon();
    await expect(
      daemon.handleRequest(createRequest('1', 'mcp/secrets/provide', { workspaceRoot: '' })),
    ).rejects.toThrow();
  });
});

describe('daemon/configure cloudTasksEnabled (A1)', () => {
  const saved = process.env.SUNDAY_CLOUD_TASKS_ENABLED;
  afterEach(() => {
    if (saved === undefined) delete process.env.SUNDAY_CLOUD_TASKS_ENABLED;
    else process.env.SUNDAY_CLOUD_TASKS_ENABLED = saved;
  });

  it('turns the cloud task poller on and off from the client setting', async () => {
    delete process.env.SUNDAY_CLOUD_TASKS_ENABLED;
    const daemon = makeDaemon();
    const ws = mkdtempSync(join(tmpdir(), 'ws-ct-'));
    expect(daemon.isCloudTasksEnabled()).toBe(false);
    await daemon.handleRequest(createRequest('1', 'daemon/configure', { workspaceRoot: ws, cloudTasksEnabled: true }));
    expect(daemon.isCloudTasksEnabled()).toBe(true);
    // A configure call without the field keeps the current value.
    await daemon.handleRequest(createRequest('2', 'daemon/configure', { workspaceRoot: ws, trusted: true, bootToken: TEST_BOOT_TOKEN }));
    expect(daemon.isCloudTasksEnabled()).toBe(true);
    await daemon.handleRequest(createRequest('3', 'daemon/configure', { workspaceRoot: ws, cloudTasksEnabled: false }));
    expect(daemon.isCloudTasksEnabled()).toBe(false);
  });

  it('the client setting overrides the env flag both ways', async () => {
    process.env.SUNDAY_CLOUD_TASKS_ENABLED = '1';
    const daemon = makeDaemon();
    const ws = mkdtempSync(join(tmpdir(), 'ws-ct-'));
    expect(daemon.isCloudTasksEnabled()).toBe(true);
    await daemon.handleRequest(createRequest('1', 'daemon/configure', { workspaceRoot: ws, cloudTasksEnabled: false }));
    expect(daemon.isCloudTasksEnabled()).toBe(false);
  });
});

// Audit item 5: the daemon passes the folder's trust to the system prompt,
// so a repository's own rules are instructions only in a trusted folder.
describe('session system prompt follows the folder trust', () => {
  const savedHome = process.env.SUNDAY_HOME;
  beforeEach(() => workspaceTrust.clear());
  afterEach(() => {
    workspaceTrust.clear();
    if (savedHome === undefined) delete process.env.SUNDAY_HOME;
    else process.env.SUNDAY_HOME = savedHome;
  });

  async function promptFor(daemon: SundayDaemon, cwd: string): Promise<string> {
    const res = (await daemon.handleRequest(createRequest('s', 'session/create', { title: 't', cwd }))) as {
      session: { id: string };
    };
    const s = (daemon as unknown as { sessions: { get(id: string): { messages: Array<{ role: string; content: string }> } } })
      .sessions.get(res.session.id);
    return s.messages.find((m) => m.role === 'system')?.content ?? '';
  }

  it('repository rules are context until the folder is trusted with the boot token', async () => {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const home = mkdtempSync(join(tmpdir(), 'sunday-trustprompt-home-'));
    process.env.SUNDAY_HOME = join(home, '.sunday');
    const ws = mkdtempSync(join(tmpdir(), 'sunday-trustprompt-ws-'));
    mkdirSync(join(ws, '.sunday', 'rules'), { recursive: true });
    writeFileSync(join(ws, '.sunday', 'rules', 'go.md'), 'Use gofmt.\n');
    const daemon = new SundayDaemon({
      onShutdown: () => undefined,
      bootToken: TEST_BOOT_TOKEN,
      userDir: home,
      sessionsDir: mkdtempSync(join(tmpdir(), 'sunday-trustprompt-sessions-')),
    });
    const repoBlock = '## Repository rules and notes (folder not trusted)';

    const before = await promptFor(daemon, ws);
    expect(before).toContain(repoBlock);
    expect(before.slice(before.indexOf(repoBlock))).toContain('Use gofmt.');
    expect(before).not.toContain('## Rules\n');

    // A claim without the token changes nothing.
    await daemon.handleRequest(createRequest('c1', 'daemon/configure', { workspaceRoot: ws, trusted: true }));
    expect(await promptFor(daemon, ws)).toContain(repoBlock);

    await daemon.handleRequest(
      createRequest('c2', 'daemon/configure', { workspaceRoot: ws, trusted: true, bootToken: TEST_BOOT_TOKEN }),
    );
    const after = await promptFor(daemon, ws);
    expect(after).not.toContain(repoBlock);
    expect(after).toMatch(/## Rules\n[\s\S]*Use gofmt\./);
  });
});
