import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SYNC_MAX_ITERATIONS,
  SYNC_MIN_PASSPHRASE,
  SYNC_PBKDF2_ITERATIONS,
  SYNC_PLAINTEXT_MAX_BYTES,
  SyncCryptoError,
  SyncHttpError,
  SyncTooLargeError,
  WrongPassphraseError,
  applySyncContent,
  collectSyncPayload,
  decryptSyncBlob,
  encryptSyncBlob,
  httpSyncTransport,
  mergeMemories,
  mergeRules,
  parseSyncEnvelope,
  readSyncPayload,
  syncNow,
  syncPaths,
  type SyncMemory,
  type SyncPaths,
  type SyncTransport,
} from './session-sync.js';

// Fewer rounds keep the suite fast; one test checks the real default.
const FAST = 100_000;

const mem = (id: string, text = `memory ${id}`): SyncMemory => ({
  id,
  text,
  timestamp: '2026-12-01T00:00:00.000Z',
  project: 'global',
  tags: ['preference'],
  source: 'manual',
});

const sessionJson = (id: string, updatedAt: string, words = 'hello'): string =>
  JSON.stringify({ id, title: `t ${id}`, createdAt: updatedAt, updatedAt, messages: [{ role: 'user', content: words }] });

let home: string;
let paths: SyncPaths;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'sunday-sync-'));
  paths = syncPaths(home);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function writeMemories(list: SyncMemory[]): void {
  mkdirSync(join(home, '.sunday', 'memory'), { recursive: true });
  writeFileSync(paths.memories, list.map((m) => JSON.stringify(m)).join('\n') + '\n');
}
function writeSession(id: string, updatedAt: string, words?: string): void {
  mkdirSync(paths.sessionsDir, { recursive: true });
  writeFileSync(join(paths.sessionsDir, `${id}.json`), sessionJson(id, updatedAt, words));
}

describe('envelope', () => {
  it('round-trips with the default 600,000 rounds', async () => {
    const blob = await encryptSyncBlob({ a: 1 }, 'pass');
    expect(parseSyncEnvelope(blob).iterations).toBe(SYNC_PBKDF2_ITERATIONS);
    expect(SYNC_PBKDF2_ITERATIONS).toBe(600_000);
    expect(await decryptSyncBlob(blob, 'pass')).toEqual({ a: 1 });
  });

  it('still opens blobs written with 100,000 rounds', async () => {
    const blob = await encryptSyncBlob({ old: true }, 'pass', 100_000);
    expect(await decryptSyncBlob(blob, 'pass')).toEqual({ old: true });
  });

  it('refuses an envelope that asks for too many or too few rounds, before deriving a key', async () => {
    const blob = JSON.parse(await encryptSyncBlob({}, 'pass', FAST)) as Record<string, unknown>;
    for (const iterations of [SYNC_MAX_ITERATIONS + 1, 99_999, 1.5e5 + 0.5, '100000']) {
      expect(() => parseSyncEnvelope(JSON.stringify({ ...blob, iterations }))).toThrow(SyncCryptoError);
    }
  });

  it('refuses a short salt or IV', async () => {
    const blob = JSON.parse(await encryptSyncBlob({}, 'pass', FAST)) as Record<string, unknown>;
    expect(() => parseSyncEnvelope(JSON.stringify({ ...blob, salt: 'AAAA' }))).toThrow(SyncCryptoError);
    expect(() => parseSyncEnvelope(JSON.stringify({ ...blob, iv: 'AAAA' }))).toThrow(SyncCryptoError);
  });

  it('a wrong passphrase or a changed byte fails as WrongPassphraseError', async () => {
    const blob = await encryptSyncBlob({ a: 1 }, 'right', FAST);
    await expect(decryptSyncBlob(blob, 'wrong')).rejects.toBeInstanceOf(WrongPassphraseError);
    const env = JSON.parse(blob) as { data: string };
    const raw = Buffer.from(env.data, 'base64');
    raw[0] ^= 1;
    const tampered = JSON.stringify({ ...env, data: raw.toString('base64') });
    await expect(decryptSyncBlob(tampered, 'right')).rejects.toBeInstanceOf(WrongPassphraseError);
  });

  it('never puts the passphrase in the blob', async () => {
    const blob = await encryptSyncBlob({ a: 1 }, 'correct horse battery', FAST);
    expect(blob).not.toContain('correct horse battery');
  });
});

describe('payload versions', () => {
  it('version 1 keeps its rules and drops memory metadata that has no text', () => {
    const c = readSyncPayload({ version: 1, sessions: [], memoriesMeta: [{ id: 'x' }], rules: ['[r1] Use pnpm'] });
    expect(c.memories).toEqual([]);
    expect(c.rules).toBe('- [r1] Use pnpm\n');
  });

  it('version 2 drops malformed memories and sessions with unsafe ids', () => {
    const c = readSyncPayload({
      version: 2,
      memories: [mem('a'), { id: 'b' }],
      rules: null,
      sessions: [
        { id: 'ok-1', updatedAt: 'x', json: sessionJson('ok-1', 'x') },
        { id: '../evil', updatedAt: 'x', json: sessionJson('../evil', 'x') },
        { id: 'other', updatedAt: 'x', json: sessionJson('not-other', 'x') },
      ],
    });
    expect(c.memories.map((m) => m.id)).toEqual(['a']);
    expect(c.sessions.map((s) => s.id)).toEqual(['ok-1']);
  });

  it('rejects an unknown shape', () => {
    expect(() => readSyncPayload({ version: 3 })).toThrow(SyncCryptoError);
  });
});

describe('merging', () => {
  it('memories join by id and keep this computer\'s copy', () => {
    const r = mergeMemories([mem('a', 'local a'), mem('b')], [mem('a', 'remote a'), mem('c')]);
    expect(r.memories.map((m) => m.text)).toEqual(['local a', 'memory b', 'memory c']);
    expect(r.added).toBe(1);
  });

  it('rules gain only the remote rules they lack, matched by [id]', () => {
    const local = '# Rules\n- [r1] Use pnpm <!-- {"a":1} -->\n';
    const remote = '- [r1] Use pnpm, not npm <!-- {"b":2} -->\n- [r2] Prefer tabs\n';
    const r = mergeRules(local, remote);
    expect(r.text).toBe('# Rules\n- [r1] Use pnpm <!-- {"a":1} -->\n- [r2] Prefer tabs\n');
    expect(r.added).toBe(1);
    expect(mergeRules(r.text, remote)).toEqual({ text: r.text, added: 0 });
  });

  it('rules: an empty local file takes the remote one; an empty remote changes nothing', () => {
    expect(mergeRules(null, '- [r1] A\n').text).toBe('- [r1] A\n');
    expect(mergeRules('- [r1] A\n', null)).toEqual({ text: '- [r1] A\n', added: 0 });
  });
});

describe('collecting', () => {
  it('collects full memories, the rules text and sessions newest first', async () => {
    writeMemories([mem('a'), mem('b')]);
    writeFileSync(paths.rules, '- [r1] Use pnpm\n');
    writeSession('s-old', '2026-12-01T00:00:00.000Z');
    writeSession('s-new', '2026-12-20T00:00:00.000Z');
    const p = await collectSyncPayload(paths, { includeSessions: true });
    expect(p.version).toBe(2);
    expect(p.memories.map((m) => m.text)).toEqual(['memory a', 'memory b']);
    expect(p.rules).toBe('- [r1] Use pnpm\n');
    expect(p.sessions.map((s) => s.id)).toEqual(['s-new', 's-old']);
    expect(p.sessionsLeftOut).toBe(0);
  });

  it('leaves sessions out unless asked', async () => {
    writeSession('s1', '2026-12-01T00:00:00.000Z');
    const p = await collectSyncPayload(paths, { includeSessions: false });
    expect(p.sessions).toEqual([]);
  });

  it('leaves the oldest sessions out when they do not fit', async () => {
    const big = 'x'.repeat(3000);
    writeSession('s1', '2026-12-01T00:00:00.000Z', big);
    writeSession('s2', '2026-12-02T00:00:00.000Z', big);
    writeSession('s3', '2026-12-03T00:00:00.000Z', big);
    const p = await collectSyncPayload(paths, { includeSessions: true, maxBytes: 7500 });
    expect(p.sessions.map((s) => s.id)).toEqual(['s3', 's2']);
    expect(p.sessionsLeftOut).toBe(1);
    expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThanOrEqual(7500);
  });

  it('says so when memories and rules alone are too large', async () => {
    writeMemories([mem('a', 'y'.repeat(5000))]);
    await expect(collectSyncPayload(paths, { includeSessions: false, maxBytes: 1000 })).rejects.toBeInstanceOf(
      SyncTooLargeError,
    );
  });

  it('the largest payload still fits the gateway cap once encrypted', async () => {
    const payload = { s: 'z'.repeat(SYNC_PLAINTEXT_MAX_BYTES - 8) };
    expect(Buffer.byteLength(JSON.stringify(payload))).toBe(SYNC_PLAINTEXT_MAX_BYTES);
    const blob = await encryptSyncBlob(payload, 'p', FAST);
    expect(Buffer.byteLength(blob)).toBeLessThanOrEqual(5 * 1024 * 1024);
  });
});

describe('applying a download', () => {
  it('adds what is missing, keeps what is here, and backs up first', async () => {
    writeMemories([mem('a', 'local a')]);
    writeFileSync(paths.rules, '- [r1] A\n');
    writeSession('here', '2026-12-01T00:00:00.000Z', 'local words');
    const now = new Date('2026-12-23T10:11:12.000Z');
    const r = await applySyncContent(
      paths,
      {
        memories: [mem('a', 'remote a'), mem('b')],
        rules: '- [r1] A changed\n- [r2] B\n',
        sessions: [
          { id: 'here', updatedAt: 'x', json: sessionJson('here', 'x', 'remote words') },
          { id: 'new', updatedAt: 'y', json: sessionJson('new', 'y') },
        ],
      },
      now,
    );
    expect(r).toMatchObject({ memoriesAdded: 1, rulesAdded: 1, sessionsAdded: 1, sessionsAlreadyHere: 1 });
    expect(readFileSync(paths.memories, 'utf8')).toContain('local a');
    expect(readFileSync(paths.memories, 'utf8')).not.toContain('remote a');
    expect(readFileSync(paths.rules, 'utf8')).toBe('- [r1] A\n- [r2] B\n');
    expect(readFileSync(join(paths.sessionsDir, 'here.json'), 'utf8')).toContain('local words');
    expect(existsSync(join(paths.sessionsDir, 'new.json'))).toBe(true);
    expect(r.backups).toEqual([`${paths.memories}.20261223-101112.bak`, `${paths.rules}.20261223-101112.bak`]);
    expect(readFileSync(r.backups[0], 'utf8')).toContain('local a');
    if (process.platform !== 'win32') {
      expect(statSync(join(paths.sessionsDir, 'new.json')).mode & 0o777).toBe(0o600);
    }
  });

  it('keeps every line of the memories file as it was, also lines it cannot read', async () => {
    const odd = '{"id":"old-format","text":"kept","timestamp":1700000000000}';
    writeMemories([]);
    writeFileSync(paths.memories, `${JSON.stringify(mem('a'))}\n${odd}\nnot json at all`);
    const r = await applySyncContent(paths, { memories: [mem('b')], rules: null, sessions: [] });
    expect(r.memoriesAdded).toBe(1);
    expect(readFileSync(paths.memories, 'utf8')).toBe(
      `${JSON.stringify(mem('a'))}\n${odd}\nnot json at all\n${JSON.stringify(mem('b'))}\n`,
    );
  });

  it('a session that has only a .log here is not overwritten', async () => {
    mkdirSync(paths.sessionsDir, { recursive: true });
    writeFileSync(join(paths.sessionsDir, 'logged.log'), '');
    const r = await applySyncContent(paths, {
      memories: [],
      rules: null,
      sessions: [{ id: 'logged', updatedAt: 'x', json: sessionJson('logged', 'x') }],
    });
    expect(r.sessionsAdded).toBe(0);
    expect(readdirSync(paths.sessionsDir)).toEqual(['logged.log']);
  });

  it('changes nothing and backs up nothing when nothing is new', async () => {
    writeMemories([mem('a')]);
    const r = await applySyncContent(paths, { memories: [mem('a')], rules: null, sessions: [] });
    expect(r).toEqual({ memoriesAdded: 0, rulesAdded: 0, sessionsAdded: 0, sessionsAlreadyHere: 0, backups: [] });
    expect(readdirSync(join(home, '.sunday', 'memory'))).toEqual(['memories.jsonl']);
  });
});

/** An in-memory gateway with the same conflict rule as the real one. */
function fakeGateway(): SyncTransport & { stored: { blob: string; updatedAt: string } | null; puts: number } {
  const g = {
    stored: null as { blob: string; updatedAt: string } | null,
    puts: 0,
    async get() {
      return g.stored ? { status: 200, blob: g.stored.blob, updatedAt: g.stored.updatedAt } : { status: 404 };
    },
    async put(blob: string, updatedAt: string, base: string | null) {
      g.puts++;
      if ((g.stored?.updatedAt ?? null) !== base) return { status: 409 };
      g.stored = { blob, updatedAt };
      return { status: 200 };
    },
  };
  return g;
}

describe('syncNow', () => {
  it('two computers end up with each other\'s memories, rules and sessions', async () => {
    const gw = fakeGateway();
    const homeB = mkdtempSync(join(tmpdir(), 'sunday-sync-b-'));
    try {
      const pathsB = syncPaths(homeB);
      writeMemories([mem('a')]);
      writeFileSync(paths.rules, '- [r1] A\n');
      writeSession('sa', '2026-12-01T00:00:00.000Z');
      mkdirSync(join(homeB, '.sunday', 'memory'), { recursive: true });
      writeFileSync(pathsB.memories, JSON.stringify(mem('b')) + '\n');

      const first = await syncNow({ iterations: FAST, paths, passphrase: 'pp-secret', transport: gw, includeSessions: true });
      expect(first.downloaded).toBeNull();
      expect(first.uploaded).toMatchObject({ memories: 1, rules: true, sessions: 1 });

      const second = await syncNow({ iterations: FAST, paths: pathsB, passphrase: 'pp-secret', transport: gw, includeSessions: true });
      expect(second.downloaded).toMatchObject({ memoriesAdded: 1, sessionsAdded: 1 });
      expect(second.uploaded.memories).toBe(2);

      const third = await syncNow({ iterations: FAST, paths, passphrase: 'pp-secret', transport: gw, includeSessions: true });
      expect(third.downloaded?.memoriesAdded).toBe(1);
      const ids = readFileSync(paths.memories, 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as SyncMemory).id);
      expect(ids.sort()).toEqual(['a', 'b']);
      expect(readFileSync(pathsB.rules, 'utf8')).toBe('- [r1] A\n');
    } finally {
      rmSync(homeB, { recursive: true, force: true });
    }
  });

  it('refuses a passphrase shorter than 8 characters before any network call', async () => {
    const gw = fakeGateway();
    let gets = 0;
    const counted: SyncTransport = { get: async () => (gets++, gw.get()), put: gw.put };
    await expect(syncNow({ iterations: FAST, paths, passphrase: '1234567', transport: counted, includeSessions: false })).rejects.toThrow(
      `at least ${SYNC_MIN_PASSPHRASE} characters`,
    );
    expect(gets).toBe(0);
    expect(gw.puts).toBe(0);
    await expect(syncNow({ iterations: FAST, paths, passphrase: '12345678', transport: counted, includeSessions: false })).resolves.toBeTruthy();
  });

  it('a wrong passphrase writes nothing and uploads nothing', async () => {
    const gw = fakeGateway();
    await syncNow({ iterations: FAST, paths, passphrase: 'right-secret', transport: gw, includeSessions: false });
    writeMemories([mem('z')]);
    const before = readFileSync(paths.memories, 'utf8');
    const puts = gw.puts;
    await expect(syncNow({ iterations: FAST, paths, passphrase: 'wrong-secret', transport: gw, includeSessions: false })).rejects.toBeInstanceOf(
      WrongPassphraseError,
    );
    expect(gw.puts).toBe(puts);
    expect(readFileSync(paths.memories, 'utf8')).toBe(before);
  });

  it('runs once more when another computer uploads in between', async () => {
    const gw = fakeGateway();
    await syncNow({ iterations: FAST, paths, passphrase: 'pp-secret', transport: gw, includeSessions: false });
    // Another computer uploads right after our download.
    const realGet = gw.get.bind(gw);
    let raced = false;
    gw.get = async () => {
      const r = await realGet();
      if (!raced) {
        raced = true;
        const other = await encryptSyncBlob(
          { version: 2, exportedAt: 'o', memories: [mem('other')], rules: null, sessions: [], sessionsLeftOut: 0 },
          'pp-secret',
          FAST,
        );
        gw.stored = { blob: other, updatedAt: '2026-12-23T00:00:00.000Z' };
      }
      return r;
    };
    const r = await syncNow({ iterations: FAST, paths, passphrase: 'pp-secret', transport: gw, includeSessions: false });
    expect(r.downloaded?.memoriesAdded).toBe(1);
    expect(readFileSync(paths.memories, 'utf8')).toContain('memory other');
  });

  it('a second conflict and other HTTP errors stop with a clear message', async () => {
    let puts = 0;
    const always409: SyncTransport = { get: async () => ({ status: 404 }), put: async () => (puts++, { status: 409 }) };
    await expect(syncNow({ iterations: FAST, paths, passphrase: 'p-secret', transport: always409, includeSessions: false })).rejects.toThrow(
      /Another computer synced/,
    );
    // One more round, then it stops: never a loop against a busy account.
    expect(puts).toBe(2);
    const expired: SyncTransport = { get: async () => ({ status: 401 }), put: async () => ({ status: 200 }) };
    await expect(syncNow({ iterations: FAST, paths, passphrase: 'p-secret', transport: expired, includeSessions: false })).rejects.toBeInstanceOf(
      SyncHttpError,
    );
  });

  it('download-only merges and uploads nothing', async () => {
    const gw = fakeGateway();
    const homeB = mkdtempSync(join(tmpdir(), 'sunday-sync-b-'));
    try {
      writeMemories([mem('a')]);
      await syncNow({ iterations: FAST, paths, passphrase: 'pp-secret', transport: gw, includeSessions: false });
      const puts = gw.puts;
      const r = await syncNow({ iterations: FAST, paths: syncPaths(homeB), passphrase: 'pp-secret', transport: gw, includeSessions: false, downloadOnly: true });
      expect(r.downloaded?.memoriesAdded).toBe(1);
      expect(gw.puts).toBe(puts);
    } finally {
      rmSync(homeB, { recursive: true, force: true });
    }
  });
});

describe('httpSyncTransport', () => {
  it('reads the copy, and uploads with the copy it was based on and the session token', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const answers = [
      new Response(JSON.stringify({ blob: 'B', updated_at: 'T1' }), { status: 200 }),
      new Response('{}', { status: 404 }),
      new Response('{}', { status: 409 }),
    ];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return answers.shift()!;
    }) as unknown as typeof fetch;
    const t = httpSyncTransport('https://gw.example/', 'tok', fake);
    expect(await t.get()).toEqual({ status: 200, blob: 'B', updatedAt: 'T1' });
    expect(await t.get()).toEqual({ status: 404 });
    expect(await t.put('NEW', 'T2', 'T1')).toEqual({ status: 409 });
    expect(calls.map((c) => c.url)).toEqual(Array(3).fill('https://gw.example/sync/sessions'));
    expect(calls.every((c) => (c.init?.headers as Record<string, string>).authorization === 'Bearer tok')).toBe(true);
    expect(calls[2].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[2].init?.body))).toEqual({ blob: 'NEW', updated_at: 'T2', base_updated_at: 'T1' });
  });
});
