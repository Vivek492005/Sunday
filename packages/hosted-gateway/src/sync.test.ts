// Unit tests for the SyncStore (D3): verbatim storage, 0600 files,
// user-id sanitization (no path traversal), missing-user behavior.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_SYNC_BLOB_BYTES, SyncStore, syncFileName } from './sync.js';

function tmpStore() {
  const dir = mkdtempSync(join(tmpdir(), 'sunday-sync-test-'));
  const store = new SyncStore(dir);
  const cleanup = (): void => rmSync(dir, { recursive: true, force: true });
  return { store, dir, cleanup };
}

describe('syncFileName', () => {
  it('uses plain ids as-is', () => {
    expect(syncFileName('user123')).toBe('user123.json');
    expect(syncFileName('a-b_c')).toBe('a-b_c.json');
  });

  it('hashes hostile ids (path traversal impossible)', () => {
    for (const bad of ['../evil', '../../x', 'a/b', 'a\\b', '', 'x'.repeat(65), '.hidden']) {
      const name = syncFileName(bad);
      expect(name).not.toContain('/');
      expect(name).not.toContain('\\');
      expect(name).not.toContain('..');
      expect(name.endsWith('.json')).toBe(true);
    }
    // deterministic + distinct
    expect(syncFileName('../evil')).toBe(syncFileName('../evil'));
    expect(syncFileName('../evil')).not.toBe(syncFileName('../other'));
  });
});

describe('SyncStore', () => {
  it('round-trips the blob verbatim (server never transforms it)', () => {
    const { store, cleanup } = tmpStore();
    try {
      const blob = '{"v":1,"data":"opaque+ciphertext=="}';
      store.save('u1', blob, '2026-10-08T00:00:00.000Z');
      const rec = store.load('u1');
      expect(rec?.blob).toBe(blob);
      // The file on disk contains the blob byte-for-byte: nothing was
      // parsed, re-serialized, or (critically) decrypted.
      const raw = readFileSync(store.pathFor('u1'), 'utf8');
      expect(JSON.parse(raw).blob).toBe(blob);
      // The envelope only wraps the blob (JSON-escaped); it never alters it.
      expect(raw).toContain(JSON.stringify(blob).slice(1, -1));
    } finally {
      cleanup();
    }
  });

  it('stores files with mode 0600', () => {
    const { store, cleanup } = tmpStore();
    try {
      store.save('u1', 'blob', 't');
      // Unix permission bits not supported on Windows.
      if (process.platform !== 'win32') {
        expect(store.modeFor('u1')).toBe(0o600);
      }
    } finally {
      cleanup();
    }
  });

  it('returns undefined for users who never synced', () => {
    const { store, cleanup } = tmpStore();
    try {
      expect(store.load('nobody')).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  it('last write wins on updated_at', () => {
    const { store, cleanup } = tmpStore();
    try {
      store.save('u1', 'first', 't1');
      store.save('u1', 'second', 't2');
      const rec = store.load('u1');
      expect(rec?.blob).toBe('second');
      expect(rec?.updated_at).toBe('t2');
    } finally {
      cleanup();
    }
  });

  it('isolates users', () => {
    const { store, cleanup } = tmpStore();
    try {
      store.save('alice', 'a-blob', 't');
      expect(store.load('bob')).toBeUndefined();
      expect(store.load('alice')?.blob).toBe('a-blob');
    } finally {
      cleanup();
    }
  });

  it('hostile user ids stay inside the sync dir', () => {
    const { store, dir, cleanup } = tmpStore();
    try {
      store.save('../../evil', 'x', 't');
      expect(store.pathFor('../../evil').startsWith(dir)).toBe(true);
    } finally {
      cleanup();
    }
  });

  it('saveIfBase refuses a stale base and accepts the current one', () => {
    const { store, cleanup } = tmpStore();
    try {
      expect(store.saveIfBase('u1', 'b1', 't1', null)).toEqual({ ok: true });
      // Built on "no copy yet", but a copy exists now.
      expect(store.saveIfBase('u1', 'b2', 't2', null)).toEqual({ ok: false, current: 't1' });
      expect(store.saveIfBase('u1', 'b2', 't2', 'old')).toEqual({ ok: false, current: 't1' });
      expect(store.load('u1')?.blob).toBe('b1');
      expect(store.saveIfBase('u1', 'b3', 't3', 't1')).toEqual({ ok: true });
      expect(store.load('u1')).toEqual({ blob: 'b3', updated_at: 't3' });
      // No base (clients before 2026-12): replaced unconditionally.
      expect(store.saveIfBase('u1', 'b4', 't4', undefined)).toEqual({ ok: true });
      expect(store.load('u1')?.blob).toBe('b4');
      // A first upload that expects a copy finds none.
      expect(store.saveIfBase('u2', 'x', 't', 't0')).toEqual({ ok: false, current: null });
    } finally {
      cleanup();
    }
  });

  it('writes through a temp file: no temp file is left behind', () => {
    const { store, dir, cleanup } = tmpStore();
    try {
      store.save('u1', 'b1', 't1');
      store.save('u1', 'b2', 't2');
      expect(readdirSync(join(dir, 'sync'))).toEqual(['u1.json']);
      expect(store.load('u1')?.blob).toBe('b2');
    } finally {
      cleanup();
    }
  });

  it('exposes the 5 MiB cap constant', () => {
    expect(MAX_SYNC_BLOB_BYTES).toBe(5 * 1024 * 1024);
  });
});
