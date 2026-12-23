// Tests for the extension's sync commands. The encryption and the merge are
// tested in packages/context/src/session-sync.test.ts; these cover the
// command flow: disabled, signed out, cancelled, wrong passphrase, and the
// difference between upload (both ways) and download (merge only).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  window: { showInputBox: vi.fn(), showInformationMessage: vi.fn(), showErrorMessage: vi.fn() },
  commands: { registerCommand: vi.fn() },
  workspace: { getConfiguration: () => ({ get: (_k: string, d: unknown) => d }) },
  extensions: { getExtension: () => undefined },
}));

import { decryptSyncBlob, encryptSyncBlob, readSyncPayload, type SyncTransport } from '@sunday/context/dist/session-sync.js';
import { SYNC_BLOB_MAX_BYTES, SYNC_DISABLED_MESSAGE, runSyncCommand, type SyncCommandDeps } from './sync.js';

const FAST = 100_000;
const memory = (id: string) => ({ id, text: `memory ${id}`, timestamp: 't', project: 'p', tags: [], source: 'manual' });

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'sunday-ext-sync-'));
  mkdirSync(join(home, '.sunday', 'memory'), { recursive: true });
  writeFileSync(join(home, '.sunday', 'memory', 'memories.jsonl'), JSON.stringify(memory('local')) + '\n');
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

interface FakeGateway {
  stored: { blob: string; updatedAt: string } | null;
  puts: number;
  transport: SyncTransport;
}

function gateway(stored: { blob: string; updatedAt: string } | null): FakeGateway {
  const g: FakeGateway = {
    stored,
    puts: 0,
    transport: {
      get: async () => (g.stored ? { status: 200, blob: g.stored.blob, updatedAt: g.stored.updatedAt } : { status: 404 }),
      put: async (blob: string, updatedAt: string, base: string | null) => {
        g.puts++;
        if ((g.stored?.updatedAt ?? null) !== base) return { status: 409 };
        g.stored = { blob, updatedAt };
        return { status: 200 };
      },
    },
  };
  return g;
}

function deps(g: FakeGateway, over: Partial<SyncCommandDeps> = {}): SyncCommandDeps {
  return {
    isEnabled: () => true,
    includeSessions: () => false,
    promptPassphrase: async () => 'a good passphrase',
    getToken: async () => 'session-token',
    transportFor: () => g.transport,
    home,
    showInfo: vi.fn(),
    showError: vi.fn(),
    log: () => undefined,
    iterations: FAST,
    ...over,
  };
}

const remoteBlob = (pass: string) =>
  encryptSyncBlob(
    { version: 2, exportedAt: 'r', memories: [memory('remote')], rules: '- [r1] Use pnpm\n', sessions: [], sessionsLeftOut: 0 },
    pass,
    FAST,
  );

describe('runSyncCommand', () => {
  it('explains how to enable when disabled, without asking or calling anything', async () => {
    const g = gateway(null);
    const d = deps(g, { isEnabled: () => false, promptPassphrase: vi.fn() });
    expect(await runSyncCommand('upload', d)).toBe('disabled');
    expect(d.showInfo).toHaveBeenCalledWith(SYNC_DISABLED_MESSAGE);
    expect(d.promptPassphrase).not.toHaveBeenCalled();
  });

  it('asks to sign in when there is no session token', async () => {
    const d = deps(gateway(null), { getToken: async () => undefined });
    expect(await runSyncCommand('upload', d)).toBe('failed');
    expect(d.showError).toHaveBeenCalledWith(expect.stringContaining('Sign in'));
  });

  it('a dismissed or empty passphrase box cancels', async () => {
    const g = gateway(null);
    expect(await runSyncCommand('upload', deps(g, { promptPassphrase: async () => undefined }))).toBe('cancelled');
    expect(await runSyncCommand('upload', deps(g, { promptPassphrase: async () => '' }))).toBe('cancelled');
    expect(g.puts).toBe(0);
  });

  it('refuses a passphrase under 8 characters and says why', async () => {
    const g = gateway(null);
    const d = deps(g, { promptPassphrase: async () => 'short' });
    expect(await runSyncCommand('upload', d)).toBe('failed');
    expect(d.showError).toHaveBeenCalledWith(expect.stringContaining('at least 8 characters'));
    expect(g.puts).toBe(0);
  });

  it('upload merges the account copy in, keeps local memories, then uploads', async () => {
    const g = gateway({ blob: await remoteBlob('a good passphrase'), updatedAt: 'r' });
    const d = deps(g);
    expect(await runSyncCommand('upload', d)).toBe('synced');
    const text = readFileSync(join(home, '.sunday', 'memory', 'memories.jsonl'), 'utf8');
    expect(text).toContain('memory local');
    expect(text).toContain('memory remote');
    expect(readFileSync(join(home, '.sunday', 'rules.md'), 'utf8')).toBe('- [r1] Use pnpm\n');
    expect(g.puts).toBe(1);
    expect(d.showInfo).toHaveBeenCalledWith(expect.stringContaining('1 memories, 1 rules and 0 sessions added here'));
  });

  it('download merges and uploads nothing', async () => {
    const g = gateway({ blob: await remoteBlob('a good passphrase'), updatedAt: 'r' });
    expect(await runSyncCommand('download', deps(g))).toBe('synced');
    expect(g.puts).toBe(0);
    expect(readFileSync(join(home, '.sunday', 'memory', 'memories.jsonl'), 'utf8')).toContain('memory remote');
  });

  it('a wrong passphrase changes nothing and uploads nothing', async () => {
    const g = gateway({ blob: await remoteBlob('the real one'), updatedAt: 'r' });
    const d = deps(g);
    const before = readFileSync(join(home, '.sunday', 'memory', 'memories.jsonl'), 'utf8');
    expect(await runSyncCommand('upload', d)).toBe('failed');
    expect(d.showError).toHaveBeenCalledWith(expect.stringContaining('Wrong passphrase'));
    expect(g.puts).toBe(0);
    expect(readFileSync(join(home, '.sunday', 'memory', 'memories.jsonl'), 'utf8')).toBe(before);
  });

  it('sends chat sessions only when "Include chat sessions" is on', async () => {
    const dir = join(home, '.sunday', 'sessions');
    mkdirSync(dir, { recursive: true });
    const id = 's-1';
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, updatedAt: '2026-12-20T10:00:00.000Z', messages: [] }));
    const sent = async (on: boolean) => {
      const g = gateway(null);
      expect(await runSyncCommand('upload', deps(g, { includeSessions: () => on }))).toBe('synced');
      const blob = g.stored?.blob ?? '';
      return readSyncPayload(await decryptSyncBlob(blob, 'a good passphrase')).sessions.map((s) => s.id);
    };
    expect(await sent(false)).toEqual([]);
    expect(await sent(true)).toEqual([id]);
  });

  it('keeps the 5 MiB cap', () => {
    expect(SYNC_BLOB_MAX_BYTES).toBe(5 * 1024 * 1024);
  });
});
