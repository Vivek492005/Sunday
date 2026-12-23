/**
 * End-to-end encrypted session sync, shared by the desktop IDE and the VS Code
 * extension: what is uploaded to the hosted gateway, and how a download is
 * merged into this computer's files.
 *
 * The gateway keeps one opaque blob per account and never decrypts it
 * (packages/hosted-gateway/src/sync.ts). The AES-256-GCM key comes from a
 * passphrase the user types, through PBKDF2-SHA256; the passphrase is never
 * stored or sent.
 *
 * A download MERGES, it never replaces:
 *   - memories (~/.sunday/memory/memories.jsonl) are joined by id;
 *   - learned rules (~/.sunday/rules.md) gain the remote rules they lack
 *     (matched by their `[id]`, else by the whole line);
 *   - a chat session (~/.sunday/sessions/<id>.json) is written only when this
 *     computer has no session with that id; the daemon loads it on its next
 *     start (a `.json` without a `.log` is migrated to a log then).
 * A file that changes is copied to `<name>.<time>.bak` first. Nothing is ever
 * deleted, so a memory or rule removed on one computer comes back from another.
 *
 * Nothing here is imported by index.ts: the IDE's main process and the
 * extension import this file directly (node:fs and WebCrypto only).
 */

import { webcrypto } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** PBKDF2 rounds for new blobs (OWASP's 2023 figure for PBKDF2-HMAC-SHA256). */
export const SYNC_PBKDF2_ITERATIONS = 600_000;
/** Blobs written before 2026-12 used 100,000 rounds; they still open. */
export const SYNC_MIN_ITERATIONS = 100_000;
/** More is refused: a hostile server could otherwise make opening a blob take minutes. */
export const SYNC_MAX_ITERATIONS = 2_000_000;
/** The gateway's cap on one stored blob (base64 JSON envelope). */
export const SYNC_BLOB_MAX_BYTES = 5 * 1024 * 1024;
/** Shortest passphrase a sync accepts: the copy is only as safe as it. */
export const SYNC_MIN_PASSPHRASE = 8;
/**
 * Largest plaintext that still fits the cap once encrypted (16-byte GCM tag),
 * base64-encoded (4 characters per 3 bytes) and wrapped in the envelope
 * (under 512 bytes of field names, salt and IV).
 */
export const SYNC_PLAINTEXT_MAX_BYTES = Math.floor((SYNC_BLOB_MAX_BYTES - 512) / 4) * 3 - 16;

/** Opaque envelope stored on the gateway (format unchanged since v1). */
export interface SyncEnvelope {
  v: 1;
  kdf: 'pbkdf2-sha256';
  iterations: number;
  /** base64, 16 bytes */
  salt: string;
  /** base64, 12 bytes */
  iv: string;
  /** base64 AES-GCM-256 ciphertext */
  data: string;
}

export class SyncCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncCryptoError';
  }
}

/** Decryption failed: wrong passphrase or a tampered blob. */
export class WrongPassphraseError extends SyncCryptoError {
  constructor() {
    super('The synced data could not be decrypted: wrong passphrase, or the data was changed.');
    this.name = 'WrongPassphraseError';
  }
}

/** Memories and rules alone are over the gateway's 5 MiB cap. */
export class SyncTooLargeError extends Error {
  constructor(readonly bytes: number) {
    super(
      `Your memories and rules come to ${(bytes / 1048576).toFixed(1)} MiB, over the ` +
        `${(SYNC_PLAINTEXT_MAX_BYTES / 1048576).toFixed(1)} MiB that fits in one synced copy.`,
    );
    this.name = 'SyncTooLargeError';
  }
}

const b64encode = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');
const b64decode = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'base64'));

async function deriveKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const baseKey = await webcrypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return webcrypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Encrypt any JSON value with the passphrase; returns the envelope string. */
export async function encryptSyncBlob(
  value: unknown,
  passphrase: string,
  iterations: number = SYNC_PBKDF2_ITERATIONS,
): Promise<string> {
  if (!passphrase) throw new SyncCryptoError('a passphrase is required');
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, iterations);
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  const ct = new Uint8Array(
    await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, plaintext as BufferSource),
  );
  const envelope: SyncEnvelope = {
    v: 1,
    kdf: 'pbkdf2-sha256',
    iterations,
    salt: b64encode(salt),
    iv: b64encode(iv),
    data: b64encode(ct),
  };
  return JSON.stringify(envelope);
}

/** Parse and check an envelope before any key is derived from it. */
export function parseSyncEnvelope(blob: string): SyncEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(blob);
  } catch {
    throw new SyncCryptoError('the synced data is not valid JSON');
  }
  const e = parsed as Partial<SyncEnvelope> | null;
  const ok =
    !!e &&
    e.v === 1 &&
    e.kdf === 'pbkdf2-sha256' &&
    Number.isInteger(e.iterations) &&
    (e.iterations as number) >= SYNC_MIN_ITERATIONS &&
    (e.iterations as number) <= SYNC_MAX_ITERATIONS &&
    typeof e.salt === 'string' &&
    b64decode(e.salt).length === 16 &&
    typeof e.iv === 'string' &&
    b64decode(e.iv).length === 12 &&
    typeof e.data === 'string' &&
    e.data.length > 0;
  if (!ok) throw new SyncCryptoError('the synced data has an unrecognized envelope');
  return e as SyncEnvelope;
}

/** Decrypt an envelope string; WrongPassphraseError when GCM rejects it. */
export async function decryptSyncBlob(blob: string, passphrase: string): Promise<unknown> {
  if (!passphrase) throw new SyncCryptoError('a passphrase is required');
  const env = parseSyncEnvelope(blob);
  const key = await deriveKey(passphrase, b64decode(env.salt), env.iterations);
  let plaintext: ArrayBuffer;
  try {
    plaintext = await webcrypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64decode(env.iv) as BufferSource },
      key,
      b64decode(env.data) as BufferSource,
    );
  } catch {
    throw new WrongPassphraseError();
  }
  try {
    return JSON.parse(new TextDecoder().decode(plaintext)) as unknown;
  } catch {
    throw new SyncCryptoError('the decrypted data is not valid JSON');
  }
}

// -- what is synced ------------------------------------------------------------

/** One long-term memory, as packages/skills/src/second-brain.ts stores it. */
export interface SyncMemory {
  id: string;
  text: string;
  timestamp: string;
  project: string;
  tags: string[];
  source: 'auto' | 'manual';
}

/** One chat session file (~/.sunday/sessions/<id>.json), kept as written. */
export interface SyncSessionFile {
  id: string;
  updatedAt: string;
  json: string;
}

/** The plaintext inside the envelope. */
export interface SyncPayload {
  version: 2;
  exportedAt: string;
  memories: SyncMemory[];
  /** Whole text of ~/.sunday/rules.md, or null when there is none. */
  rules: string | null;
  sessions: SyncSessionFile[];
  /** Sessions that did not fit under the size cap (the oldest ones). */
  sessionsLeftOut: number;
}

/** What a download brings, whatever version wrote it. */
export interface SyncContent {
  memories: SyncMemory[];
  rules: string | null;
  sessions: SyncSessionFile[];
}

/** Session ids are UUIDs; anything else could name a path outside the folder. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function isMemory(v: unknown): v is SyncMemory {
  const m = v as Partial<SyncMemory> | null;
  return (
    !!m &&
    typeof m.id === 'string' &&
    m.id.length > 0 &&
    m.id.length <= 128 &&
    typeof m.text === 'string' &&
    typeof m.timestamp === 'string' &&
    typeof m.project === 'string' &&
    Array.isArray(m.tags) &&
    m.tags.every((t) => typeof t === 'string') &&
    (m.source === 'auto' || m.source === 'manual')
  );
}

function isSessionFile(v: unknown): v is SyncSessionFile {
  const s = v as Partial<SyncSessionFile> | null;
  if (!s || typeof s.id !== 'string' || !SESSION_ID.test(s.id)) return false;
  if (typeof s.updatedAt !== 'string' || typeof s.json !== 'string') return false;
  try {
    const parsed = JSON.parse(s.json) as { id?: unknown; messages?: unknown } | null;
    return !!parsed && parsed.id === s.id && Array.isArray(parsed.messages);
  } catch {
    return false;
  }
}

/**
 * Read a decrypted payload. Version 1 (before 2026-12) carried memory
 * metadata without the text, so its memories cannot be restored and are
 * skipped; its rules were the `- ` lines of rules.md.
 */
export function readSyncPayload(raw: unknown): SyncContent {
  const p = raw as Record<string, unknown> | null;
  if (p && p.version === 2) {
    const memories = Array.isArray(p.memories) ? p.memories.filter(isMemory) : [];
    const rules = typeof p.rules === 'string' ? p.rules : null;
    const sessions = Array.isArray(p.sessions) ? p.sessions.filter(isSessionFile) : [];
    return { memories, rules, sessions };
  }
  if (p && p.version === 1 && Array.isArray(p.rules)) {
    const lines = p.rules.filter((r): r is string => typeof r === 'string').map((r) => `- ${r}`);
    return { memories: [], rules: lines.length ? `${lines.join('\n')}\n` : null, sessions: [] };
  }
  throw new SyncCryptoError('the synced data has an unrecognized shape');
}

// -- merging -------------------------------------------------------------------

/** Join by id: this computer's records first, then the remote ones it lacks. */
export function mergeMemories(
  local: SyncMemory[],
  remote: SyncMemory[],
): { memories: SyncMemory[]; added: number } {
  const have = new Set(local.map((m) => m.id));
  const extra: SyncMemory[] = [];
  for (const m of remote) {
    if (have.has(m.id)) continue;
    have.add(m.id);
    extra.push(m);
  }
  return { memories: [...local, ...extra], added: extra.length };
}

/** A rules.md line's identity: its `[id]` when it has one, else the trimmed line. */
function ruleKey(line: string): string {
  const id = /^\s*-\s*\[([^\]]+)\]/.exec(line);
  return id ? `id:${id[1]}` : `line:${line.trim()}`;
}

/** Append the remote rule lines this computer's rules.md lacks. */
export function mergeRules(
  local: string | null,
  remote: string | null,
): { text: string | null; added: number } {
  const remoteLines = (remote ?? '').split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (remoteLines.length === 0) return { text: local, added: 0 };
  if (local === null || local.trim().length === 0) {
    return { text: `${remoteLines.join('\n')}\n`, added: remoteLines.filter((l) => /^\s*-\s/.test(l)).length };
  }
  const have = new Set(local.split(/\r?\n/).filter((l) => l.trim()).map(ruleKey));
  const extra: string[] = [];
  for (const line of remoteLines) {
    const k = ruleKey(line);
    if (have.has(k)) continue;
    have.add(k);
    extra.push(line);
  }
  if (extra.length === 0) return { text: local, added: 0 };
  return { text: `${local.replace(/\s+$/, '')}\n${extra.join('\n')}\n`, added: extra.filter((l) => /^\s*-\s/.test(l)).length };
}

// -- files ---------------------------------------------------------------------

export interface SyncPaths {
  memories: string;
  rules: string;
  sessionsDir: string;
}

/** Where Sunday keeps what sync covers, under a home folder. */
export function syncPaths(home: string): SyncPaths {
  return {
    memories: join(home, '.sunday', 'memory', 'memories.jsonl'),
    rules: join(home, '.sunday', 'rules.md'),
    sessionsDir: join(home, '.sunday', 'sessions'),
  };
}

async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/** Memories as the store keeps them; unreadable lines are skipped, as the store does. */
export async function readLocalMemories(file: string): Promise<SyncMemory[]> {
  return parseMemories(await readText(file));
}

function parseMemories(raw: string | null): SyncMemory[] {
  if (raw === null) return [];
  const out: SyncMemory[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const m = JSON.parse(line) as unknown;
      if (isMemory(m)) out.push(m);
    } catch {
      /* corrupt line: skip */
    }
  }
  return out;
}

async function readLocalSessions(dir: string): Promise<SyncSessionFile[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: SyncSessionFile[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -'.json'.length);
    if (!SESSION_ID.test(id)) continue;
    const json = await readText(join(dir, name)).catch(() => null);
    if (json === null) continue;
    try {
      const s = JSON.parse(json) as { updatedAt?: unknown };
      const file = { id, updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : '', json };
      if (isSessionFile(file)) out.push(file);
    } catch {
      /* unreadable session file: not synced */
    }
  }
  return out;
}

const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v), 'utf8');

/**
 * Build the payload from this computer's files. Sessions go newest first while
 * they fit under the cap; the rest are counted in `sessionsLeftOut`.
 */
export async function collectSyncPayload(
  paths: SyncPaths,
  opts: { includeSessions: boolean; now?: Date; maxBytes?: number },
): Promise<SyncPayload> {
  const max = opts.maxBytes ?? SYNC_PLAINTEXT_MAX_BYTES;
  const payload: SyncPayload = {
    version: 2,
    exportedAt: (opts.now ?? new Date()).toISOString(),
    memories: await readLocalMemories(paths.memories),
    rules: await readText(paths.rules),
    sessions: [],
    sessionsLeftOut: 0,
  };
  let size = bytes(payload);
  if (size > max) throw new SyncTooLargeError(size);
  if (!opts.includeSessions) return payload;
  const sessions = (await readLocalSessions(paths.sessionsDir)).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
  // Room for the count of left-out sessions to grow by a few digits.
  size += 16;
  for (const s of sessions) {
    const add = bytes(s) + 1;
    if (size + add > max) {
      payload.sessionsLeftOut++;
      continue;
    }
    payload.sessions.push(s);
    size += add;
  }
  return payload;
}

function stamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
}

/** Write through a temp file and a rename, so a crash never leaves half a file. */
async function writeAtomic(file: string, text: string, mode?: number): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmp, text, mode === undefined ? 'utf8' : { encoding: 'utf8', mode });
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
}

async function backup(file: string, now: Date): Promise<string | null> {
  const target = `${file}.${stamp(now)}.bak`;
  try {
    await copyFile(file, target);
    return target;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

export interface SyncApplyReport {
  memoriesAdded: number;
  rulesAdded: number;
  sessionsAdded: number;
  /** Remote sessions this computer already had (left as they are). */
  sessionsAlreadyHere: number;
  /** Backup copies made before a file changed. */
  backups: string[];
}

/** Merge downloaded content into this computer's files (see the file header). */
export async function applySyncContent(
  paths: SyncPaths,
  remote: SyncContent,
  now: Date = new Date(),
): Promise<SyncApplyReport> {
  const report: SyncApplyReport = {
    memoriesAdded: 0,
    rulesAdded: 0,
    sessionsAdded: 0,
    sessionsAlreadyHere: 0,
    backups: [],
  };

  // The remote memories this computer lacks are appended; every line already
  // in the file stays exactly as it was, also one this module cannot read.
  const rawMemories = await readText(paths.memories);
  const local = parseMemories(rawMemories);
  const mem = mergeMemories(local, remote.memories);
  if (mem.added > 0) {
    const b = await backup(paths.memories, now);
    if (b) report.backups.push(b);
    const base = rawMemories ?? '';
    const sep = base.length > 0 && !base.endsWith('\n') ? '\n' : '';
    const added = mem.memories.slice(local.length).map((m) => JSON.stringify(m));
    await writeAtomic(paths.memories, `${base}${sep}${added.join('\n')}\n`);
    report.memoriesAdded = mem.added;
  }

  const localRules = await readText(paths.rules);
  const rules = mergeRules(localRules, remote.rules);
  if (rules.text !== null && rules.text !== localRules) {
    const b = await backup(paths.rules, now);
    if (b) report.backups.push(b);
    await writeAtomic(paths.rules, rules.text);
    report.rulesAdded = rules.added;
  }

  if (remote.sessions.length > 0) {
    let names: Set<string>;
    try {
      names = new Set(await readdir(paths.sessionsDir));
    } catch {
      names = new Set();
    }
    for (const s of remote.sessions) {
      if (names.has(`${s.id}.json`) || names.has(`${s.id}.log`)) {
        report.sessionsAlreadyHere++;
        continue;
      }
      // Session files hold whole conversations: owner-only, as the daemon writes them.
      await mkdir(paths.sessionsDir, { recursive: true, mode: 0o700 });
      await writeAtomic(join(paths.sessionsDir, `${s.id}.json`), s.json, 0o600);
      names.add(`${s.id}.json`);
      report.sessionsAdded++;
    }
  }
  return report;
}

// -- one sync, both ways --------------------------------------------------------

/** The gateway calls sync needs (session-authenticated by the caller). */
export interface SyncTransport {
  /** GET /sync/sessions: 404 when the account has never synced. */
  get(): Promise<{ status: number; blob?: string; updatedAt?: string }>;
  /** POST /sync/sessions; 409 when someone else synced after `baseUpdatedAt`. */
  put(blob: string, updatedAt: string, baseUpdatedAt: string | null): Promise<{ status: number }>;
}

export class SyncHttpError extends Error {
  constructor(
    readonly step: 'download' | 'upload',
    readonly status: number,
  ) {
    super(
      status === 401
        ? 'Your Sunday sign-in has expired. Sign in again, then sync.'
        : status === 409
          ? 'Another computer synced at the same moment. Sync again.'
          : `Sync ${step} failed (HTTP ${status}).`,
    );
    this.name = 'SyncHttpError';
  }
}

export interface SyncNowReport {
  downloaded: SyncApplyReport | null;
  uploaded: { memories: number; rules: boolean; sessions: number; sessionsLeftOut: number; bytes: number };
  updatedAt: string;
}

/**
 * Download and merge, then upload what this computer now has. When another
 * computer uploads in between, the gateway answers 409 and the whole round
 * runs once more on top of its copy. A blob this passphrase cannot open stops
 * everything before anything is written or uploaded, so a mistyped
 * passphrase never replaces the account's copy.
 */
export async function syncNow(opts: {
  paths: SyncPaths;
  passphrase: string;
  transport: SyncTransport;
  includeSessions: boolean;
  /** Only pull and merge; upload nothing. */
  downloadOnly?: boolean;
  /** PBKDF2 rounds for the uploaded blob (tests use fewer). */
  iterations?: number;
  now?: () => Date;
}): Promise<SyncNowReport> {
  if (opts.passphrase.length < SYNC_MIN_PASSPHRASE) {
    throw new SyncCryptoError(`Use a passphrase of at least ${SYNC_MIN_PASSPHRASE} characters.`);
  }
  const now = opts.now ?? (() => new Date());
  for (let attempt = 0; ; attempt++) {
    const got = await opts.transport.get();
    let downloaded: SyncApplyReport | null = null;
    let base: string | null = null;
    if (got.status === 200 && typeof got.blob === 'string' && typeof got.updatedAt === 'string') {
      const content = readSyncPayload(await decryptSyncBlob(got.blob, opts.passphrase));
      downloaded = await applySyncContent(opts.paths, content, now());
      base = got.updatedAt;
    } else if (got.status !== 404) {
      throw new SyncHttpError('download', got.status);
    }
    if (opts.downloadOnly) {
      return {
        downloaded,
        uploaded: { memories: 0, rules: false, sessions: 0, sessionsLeftOut: 0, bytes: 0 },
        updatedAt: base ?? '',
      };
    }
    const payload = await collectSyncPayload(opts.paths, { includeSessions: opts.includeSessions, now: now() });
    const blob = await encryptSyncBlob(payload, opts.passphrase, opts.iterations);
    const put = await opts.transport.put(blob, payload.exportedAt, base);
    if (put.status === 409 && attempt === 0) continue;
    if (put.status < 200 || put.status >= 300) throw new SyncHttpError('upload', put.status);
    return {
      downloaded,
      uploaded: {
        memories: payload.memories.length,
        rules: payload.rules !== null,
        sessions: payload.sessions.length,
        sessionsLeftOut: payload.sessionsLeftOut,
        bytes: Buffer.byteLength(blob, 'utf8'),
      },
      updatedAt: payload.exportedAt,
    };
  }
}

/** A SyncTransport over fetch, for a gateway URL and a session token. */
export function httpSyncTransport(
  gatewayUrl: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): SyncTransport {
  const url = `${gatewayUrl.replace(/\/+$/, '')}/sync/sessions`;
  const auth = { authorization: `Bearer ${token}` };
  return {
    async get() {
      const r = await fetchImpl(url, { headers: auth });
      if (r.status !== 200) return { status: r.status };
      const body = (await r.json()) as { blob?: unknown; updated_at?: unknown };
      return {
        status: 200,
        blob: typeof body.blob === 'string' ? body.blob : undefined,
        updatedAt: typeof body.updated_at === 'string' ? body.updated_at : undefined,
      };
    },
    async put(blob, updatedAt, baseUpdatedAt) {
      const r = await fetchImpl(url, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ blob, updated_at: updatedAt, base_updated_at: baseUpdatedAt }),
      });
      return { status: r.status };
    },
  };
}
