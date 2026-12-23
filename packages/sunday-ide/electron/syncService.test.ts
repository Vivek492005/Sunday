import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decryptSyncBlob, encryptSyncBlob, readSyncPayload } from '@sunday/context/dist/session-sync.js';
import type { GatewayCallResult } from './accountManager.js';
import { MIN_PASSPHRASE, describeSync, gatewaySyncTransport, runSync, syncStatus, type SyncCall } from './syncService.js';

const FAST = 100_000;
const memory = (id: string) => ({ id, text: `memory ${id}`, timestamp: 't', project: 'p', tags: [], source: 'manual' });

/** The gateway's /sync/sessions as gatewayCall would report it. */
interface FakeCall {
  stored: { blob: string; updated_at: string } | null;
  posts: Record<string, unknown>[];
  call: SyncCall;
}

function fakeCall(stored: { blob: string; updated_at: string } | null = null): FakeCall {
  const g: FakeCall = {
    stored,
    posts: [],
    call: (async (method, route, body) => {
      if (route !== '/sync/sessions') return { ok: false, error: 'bad route', signedOut: false };
      if (method === 'GET') {
        return g.stored
          ? { ok: true, body: g.stored }
          : { ok: false, error: 'no synced sessions for this user', signedOut: false, code: 'sync_not_found' };
      }
      g.posts.push(body ?? {});
      const base = body?.base_updated_at as string | null | undefined;
      if (base !== undefined && (g.stored?.updated_at ?? null) !== base) {
        return { ok: false, error: 'conflict', signedOut: false, code: 'sync_conflict' };
      }
      g.stored = { blob: String(body?.blob), updated_at: String(body?.updated_at) };
      return { ok: true, body: { ok: true } };
    }) as SyncCall,
  };
  return g;
}

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'sunday-ide-sync-'));
  mkdirSync(join(home, '.sunday', 'memory'), { recursive: true });
  writeFileSync(join(home, '.sunday', 'memory', 'memories.jsonl'), JSON.stringify(memory('here')) + '\n');
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('gatewaySyncTransport', () => {
  it('maps gatewayCall results to HTTP-like statuses', async () => {
    const answers: GatewayCallResult[] = [
      { ok: false, error: 'x', signedOut: true },
      { ok: false, error: 'x', signedOut: false, code: 'sync_not_found' },
      { ok: false, error: 'x', signedOut: false, code: 'sync_conflict' },
      { ok: false, error: 'x', signedOut: false, code: 'sync_blob_too_large' },
      { ok: false, error: 'network', signedOut: false },
      { ok: true, body: { nope: 1 } },
    ];
    const statuses: number[] = [];
    for (const a of answers) {
      const t = gatewaySyncTransport(async () => a);
      statuses.push((await t.get()).status);
    }
    expect(statuses).toEqual([401, 404, 409, 413, 502, 502]);
  });
});

describe('syncStatus', () => {
  it('reports signed out, no copy, a copy with its time, and other failures', async () => {
    expect(await syncStatus(async () => ({ ok: false, error: 'x', signedOut: true }))).toEqual({ state: 'signed-out' });
    expect(await syncStatus(fakeCall().call)).toEqual({ state: 'no-copy' });
    expect(await syncStatus(fakeCall({ blob: 'b', updated_at: '2026-12-23T00:00:00.000Z' }).call)).toEqual({
      state: 'copy',
      updatedAt: '2026-12-23T00:00:00.000Z',
    });
    expect(await syncStatus(async () => ({ ok: false, error: 'could not reach Sunday', signedOut: false }))).toEqual({
      state: 'unavailable',
      error: 'could not reach Sunday',
    });
  });
});

describe('runSync', () => {
  it(`refuses a passphrase shorter than ${MIN_PASSPHRASE} characters without calling the gateway`, async () => {
    const g = fakeCall();
    const r = await runSync({ passphrase: 'short', includeSessions: false }, { call: g.call, home, iterations: FAST });
    expect(r).toEqual({ ok: false, error: `Use a passphrase of at least ${MIN_PASSPHRASE} characters.` });
    expect(g.posts).toHaveLength(0);
  });

  it('first sync uploads; a second computer gets the memory and sends its own', async () => {
    const g = fakeCall();
    const first = await runSync({ passphrase: 'long enough pass', includeSessions: false }, { call: g.call, home, iterations: FAST });
    expect(first.ok).toBe(true);
    expect(g.posts[0]).toMatchObject({ base_updated_at: null });
    expect(g.stored?.blob).not.toContain('memory here');

    const other = mkdtempSync(join(tmpdir(), 'sunday-ide-sync-b-'));
    try {
      const second = await runSync({ passphrase: 'long enough pass', includeSessions: false }, { call: g.call, home: other, iterations: FAST });
      expect(second).toMatchObject({ ok: true, summary: expect.stringContaining('Added here: 1 memory.') });
      expect(readFileSync(join(other, '.sunday', 'memory', 'memories.jsonl'), 'utf8')).toContain('memory here');
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('a passphrase that does not open the copy changes nothing and uploads nothing', async () => {
    const blob = await encryptSyncBlob(
      { version: 2, exportedAt: 'x', memories: [memory('far')], rules: null, sessions: [], sessionsLeftOut: 0 },
      'the first passphrase',
      FAST,
    );
    const g = fakeCall({ blob, updated_at: 'x' });
    const r = await runSync({ passphrase: 'another passphrase', includeSessions: false }, { call: g.call, home, iterations: FAST });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('does not open the copy') });
    expect(g.posts).toHaveLength(0);
    expect(readFileSync(join(home, '.sunday', 'memory', 'memories.jsonl'), 'utf8')).not.toContain('memory far');
  });

  it('sends chat sessions only when the renderer asks with true', async () => {
    const dir = join(home, '.sunday', 'sessions');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 's-1.json'), JSON.stringify({ id: 's-1', updatedAt: '2026-12-20T10:00:00.000Z', messages: [] }));
    const sent = async (includeSessions: unknown) => {
      const g = fakeCall();
      expect((await runSync({ passphrase: 'long enough pass', includeSessions }, { call: g.call, home, iterations: FAST })).ok).toBe(true);
      return readSyncPayload(await decryptSyncBlob(g.stored?.blob ?? '', 'long enough pass')).sessions.map((s) => s.id);
    };
    expect(await sent('yes')).toEqual([]);
    expect(await sent(false)).toEqual([]);
    expect(await sent(true)).toEqual(['s-1']);
  });

  it('an expired sign-in says so and marks the window signed out', async () => {
    const r = await runSync(
      { passphrase: 'long enough pass', includeSessions: false },
      { call: async () => ({ ok: false, error: 'session expired', signedOut: true }), home, iterations: FAST },
    );
    expect(r).toMatchObject({ ok: false, signedOut: true, error: expect.stringContaining('Sign in again') });
  });
});

describe('describeSync', () => {
  it('says what came in, what went up, and what was left out', () => {
    expect(
      describeSync(
        { memoriesAdded: 2, rulesAdded: 1, sessionsAdded: 1, sessionsAlreadyHere: 0, backups: [] },
        { memories: 5, rules: true, sessions: 3, sessionsLeftOut: 2, bytes: 1 },
      ),
    ).toBe(
      'Added here: 2 memories, 1 rule, 1 session. New sessions appear in History after Sunday restarts. ' +
        'Uploaded, encrypted: 5 memories, your rules, 3 sessions. 2 older sessions did not fit in the 5 MiB copy and stayed here.',
    );
    expect(describeSync(null, { memories: 1, rules: false, sessions: 0, sessionsLeftOut: 0, bytes: 1 })).toBe(
      'Uploaded, encrypted: 1 memory.',
    );
  });
});
