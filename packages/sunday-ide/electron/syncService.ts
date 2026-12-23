/**
 * Session sync, desktop IDE side: the account menu's "Sync…" dialog runs
 * one sync through here (main process).
 *
 * The work is packages/context/src/session-sync.ts: download the account's
 * encrypted copy, merge it into ~/.sunday (memories by id, rules by line,
 * sessions this computer lacks), then upload what this computer now has.
 * The passphrase arrives with each request, is used for the key and dropped;
 * it is never stored, logged or sent. The gateway sees ciphertext only.
 *
 * Gateway calls go through accountManager's gatewayCall, so the stored
 * Sunday session is refreshed first and a 401 signs this computer out.
 */

import * as os from 'node:os';
import {
  SYNC_MIN_PASSPHRASE,
  SyncCryptoError,
  SyncHttpError,
  SyncTooLargeError,
  WrongPassphraseError,
  syncNow,
  syncPaths,
  type SyncApplyReport,
  type SyncNowReport,
  type SyncTransport,
} from '@sunday/context/dist/session-sync.js';
import type { GatewayCallResult } from './accountManager.js';

export type SyncCall = (
  method: 'GET' | 'POST',
  route: string,
  body?: Record<string, unknown>,
) => Promise<GatewayCallResult>;

/** What the dialog shows before it asks for the passphrase. */
export type SyncStatus =
  | { state: 'signed-out' }
  | { state: 'no-copy' }
  | { state: 'copy'; updatedAt: string }
  | { state: 'unavailable'; error: string };

export type SyncRunResult =
  | { ok: true; summary: string; downloaded: SyncApplyReport | null; uploaded: SyncNowReport['uploaded']; updatedAt: string }
  | { ok: false; error: string; signedOut?: boolean };

/** Passphrases shorter than this are refused (the rule lives in session-sync). */
export const MIN_PASSPHRASE = SYNC_MIN_PASSPHRASE;
const MAX_PASSPHRASE = 1024;

const ROUTE = '/sync/sessions';

/** Status codes for SyncTransport from gatewayCall's never-throwing result. */
function statusOf(r: Extract<GatewayCallResult, { ok: false }>): number {
  if (r.signedOut) return 401;
  if (r.code === 'sync_not_found') return 404;
  if (r.code === 'sync_conflict') return 409;
  if (r.code === 'sync_blob_too_large') return 413;
  return 502;
}

/** A SyncTransport over the signed-in gateway call. */
export function gatewaySyncTransport(call: SyncCall): SyncTransport {
  return {
    async get() {
      const r = await call('GET', ROUTE);
      if (!r.ok) return { status: statusOf(r) };
      const b = r.body as { blob?: unknown; updated_at?: unknown } | null;
      if (typeof b?.blob !== 'string' || typeof b?.updated_at !== 'string') return { status: 502 };
      return { status: 200, blob: b.blob, updatedAt: b.updated_at };
    },
    async put(blob, updatedAt, baseUpdatedAt) {
      const r = await call('POST', ROUTE, { blob, updated_at: updatedAt, base_updated_at: baseUpdatedAt });
      return { status: r.ok ? 200 : statusOf(r) };
    },
  };
}

/** Is there a copy on the account, and from when? (No passphrase needed.) */
export async function syncStatus(call: SyncCall): Promise<SyncStatus> {
  const r = await call('GET', ROUTE);
  if (r.ok) {
    const b = r.body as { updated_at?: unknown } | null;
    return typeof b?.updated_at === 'string'
      ? { state: 'copy', updatedAt: b.updated_at.slice(0, 64) }
      : { state: 'unavailable', error: 'Sunday answered in an unexpected way.' };
  }
  if (r.signedOut) return { state: 'signed-out' };
  if (r.code === 'sync_not_found') return { state: 'no-copy' };
  return { state: 'unavailable', error: r.error };
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** One line for each direction, for the dialog. */
export function describeSync(downloaded: SyncApplyReport | null, uploaded: SyncNowReport['uploaded']): string {
  const parts: string[] = [];
  if (downloaded) {
    const got = [
      downloaded.memoriesAdded ? plural(downloaded.memoriesAdded, 'memory', 'memories') : '',
      downloaded.rulesAdded ? plural(downloaded.rulesAdded, 'rule') : '',
      downloaded.sessionsAdded ? plural(downloaded.sessionsAdded, 'session') : '',
    ].filter(Boolean);
    parts.push(got.length ? `Added here: ${got.join(', ')}.` : 'Nothing new from your other computers.');
    if (downloaded.sessionsAdded) parts.push('New sessions appear in History after Sunday restarts.');
  }
  const sent = [plural(uploaded.memories, 'memory', 'memories')];
  if (uploaded.rules) sent.push('your rules');
  if (uploaded.sessions || uploaded.sessionsLeftOut) sent.push(plural(uploaded.sessions, 'session'));
  parts.push(`Uploaded, encrypted: ${sent.join(', ')}.`);
  if (uploaded.sessionsLeftOut) {
    parts.push(`${plural(uploaded.sessionsLeftOut, 'older session')} did not fit in the 5 MiB copy and stayed here.`);
  }
  return parts.join(' ');
}

/** Run one sync. Never throws; the passphrase is not kept. */
export async function runSync(
  input: { passphrase: unknown; includeSessions: unknown },
  deps: { call: SyncCall; home?: string; iterations?: number },
): Promise<SyncRunResult> {
  // Too short is refused by syncNow (SYNC_MIN_PASSPHRASE) before any network call.
  const passphrase = typeof input.passphrase === 'string' ? input.passphrase : '';
  if (passphrase.length > MAX_PASSPHRASE) return { ok: false, error: 'That passphrase is too long.' };
  try {
    const r = await syncNow({
      paths: syncPaths(deps.home ?? os.homedir()),
      passphrase,
      transport: gatewaySyncTransport(deps.call),
      includeSessions: input.includeSessions === true,
      ...(deps.iterations ? { iterations: deps.iterations } : {}),
    });
    return {
      ok: true,
      summary: describeSync(r.downloaded, r.uploaded),
      downloaded: r.downloaded,
      uploaded: r.uploaded,
      updatedAt: r.updatedAt,
    };
  } catch (e) {
    if (e instanceof WrongPassphraseError) {
      return {
        ok: false,
        error: 'This passphrase does not open the copy on your account. Use the one you chose on your first sync. Nothing was changed.',
      };
    }
    if (e instanceof SyncHttpError) return { ok: false, error: e.message, ...(e.status === 401 ? { signedOut: true } : {}) };
    if (e instanceof SyncTooLargeError || e instanceof SyncCryptoError) return { ok: false, error: e.message };
    return { ok: false, error: `Sync failed: ${(e as Error).message}`.slice(0, 300) };
  }
}
