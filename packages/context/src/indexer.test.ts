import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  buildIndex,
  loadIndex,
  indexFilePath,
  chunkText,
  formatIndexCapMessage,
  DEFAULT_INDEX_MAX_BYTES,
  CHUNK_LINES,
  CHUNK_OVERLAP,
} from './indexer.js';

let root: string;
let home: string;

function write(rel: string, content: string): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

function lines(n: number, prefix: string): string {
  return Array.from({ length: n }, (_, i) => `${prefix} line ${i + 1}`).join('\n') + '\n';
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sunday-idx-'));
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sunday-home-'));
  process.env.SUNDAY_HOME = home;
  write('a.ts', lines(250, 'alpha'));
  write('b.py', lines(30, 'beta'));
});

afterEach(() => {
  delete process.env.SUNDAY_HOME;
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

describe('chunkText', () => {
  it('chunks ~120 lines with 20-line overlap and 1-based line numbers', () => {
    const chunks = chunkText(lines(250, 'x'), 'f.ts');
    // 250 lines → [1,120], [101,220], [201,250]
    expect(chunks).toHaveLength(3);
    expect(chunks[0]).toMatchObject({ startLine: 1, endLine: 120 });
    expect(chunks[1]).toMatchObject({ startLine: 101, endLine: 220 });
    expect(chunks[2]).toMatchObject({ startLine: 201, endLine: 250 });
    // overlap: last 20 lines of chunk 0 == first 20 of chunk 1
    const c0 = chunks[0]!.text.split('\n').slice(-CHUNK_OVERLAP).join('\n');
    const c1 = chunks[1]!.text.split('\n').slice(0, CHUNK_OVERLAP).join('\n');
    expect(c0).toBe(c1);
    expect(CHUNK_LINES).toBe(120);
  });

  it('is deterministic: same input → same ids and hashes', () => {
    const a = chunkText(lines(300, 'det'), 'f.ts');
    const b = chunkText(lines(300, 'det'), 'f.ts');
    expect(a).toEqual(b);
    expect(new Set(a.map((c) => c.id)).size).toBe(a.length);
  });
});

describe('buildIndex', () => {
  it('indexes text files and persists the index under ~/.sunday/index', () => {
    const stats = buildIndex(root);
    expect(stats.files).toBe(2);
    expect(stats.chunks).toBe(3 + 1); // 250-line file → 3 chunks, 30-line → 1
    expect(stats.skipped).toBe(0);
    expect(stats.reused).toBe(0);
    expect(fs.existsSync(indexFilePath(root))).toBe(true);
    const loaded = loadIndex(root);
    expect(loaded?.files.map((f) => f.path).sort()).toEqual(['a.ts', 'b.py']);
  });

  // Audit item 8: credential files never reach the on-disk index, but code
  // whose name merely contains "credentials" is indexed (the old rule
  // matched any such name and left it out).
  it('keeps credential files out of the index, not code named after them', () => {
    write('.env.local', 'TOKEN=sk-1\n');
    write('cfg/.npmrc', '//r/:_authToken=x\n');
    write('certs/server.pem', '-----BEGIN-----\n');
    write('src/useCredentials.ts', 'export const x = 1;\n');
    buildIndex(root);
    const paths = loadIndex(root)?.files.map((f) => f.path.replace(/\\/g, '/')) ?? [];
    expect(paths).toContain('src/useCredentials.ts');
    for (const p of ['.env.local', 'cfg/.npmrc', 'certs/server.pem']) expect(paths).not.toContain(p);
  });

  it('is deterministic across runs and reuses unchanged files', () => {
    buildIndex(root);
    const before = JSON.stringify(loadIndex(root));
    const stats2 = buildIndex(root);
    const after = JSON.stringify(loadIndex(root));
    // Same chunks/hashes; only createdAt may differ — compare file entries.
    const norm = (s: string) => JSON.stringify({ ...JSON.parse(s), createdAt: '' });
    expect(norm(after)).toBe(norm(before));
    expect(stats2.reused).toBe(stats2.chunks);
    expect(stats2.skipped).toBe(0);
  });

  it('re-chunks only changed files; force rebuilds everything', () => {
    const first = buildIndex(root);
    write('b.py', lines(30, 'beta-changed')); // size change → re-chunk
    const second = buildIndex(root);
    expect(second.reused).toBe(first.chunks - 1); // a.ts chunks reused
    expect(second.chunks).toBe(first.chunks);
    const forced = buildIndex(root, { force: true });
    expect(forced.reused).toBe(0);
    expect(forced.chunks).toBe(first.chunks);
  });

  it('skips binary files and files over 1MB', () => {
    write('bin.dat', 'x'); // then make it binary + large
    const abs = path.join(root, 'bin.dat');
    fs.writeFileSync(abs, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    write('huge.txt', 'y');
    fs.truncateSync(path.join(root, 'huge.txt'), 2 * 1024 * 1024);
    const stats = buildIndex(root);
    expect(stats.skipped).toBe(2);
    expect(stats.files).toBe(2);
  });

  it('prunes deleted files from the index', () => {
    buildIndex(root);
    fs.rmSync(path.join(root, 'b.py'));
    const stats = buildIndex(root);
    expect(stats.files).toBe(1);
    expect(loadIndex(root)?.files.map((f) => f.path)).toEqual(['a.ts']);
  });

  it('throws for a missing root', () => {
    expect(() => buildIndex(path.join(root, 'nope'))).toThrow();
  });
});

describe('buildIndex byte cap (Task 7)', () => {
  it('stops at maxBytes with capped=true and saves a valid partial index', () => {
    // a.ts (~3.4KB) is accepted; b.py would push past the tiny cap.
    const aSize = fs.statSync(path.join(root, 'a.ts')).size;
    const stats = buildIndex(root, { maxBytes: aSize + 10 });
    expect(stats.capped).toBe(true);
    expect(stats.maxBytes).toBe(aSize + 10);
    expect(stats.files).toBe(1);
    const loaded = loadIndex(root);
    expect(loaded?.files.map((f) => f.path)).toEqual(['a.ts']);
  });

  it('does not cap when the repo fits in maxBytes', () => {
    const stats = buildIndex(root, { maxBytes: 50 * 1024 * 1024 });
    expect(stats.capped).toBe(false);
    expect(stats.files).toBe(2);
    expect(stats.maxBytes).toBe(50 * 1024 * 1024);
  });

  it('defaults to a 100 MB cap when maxBytes is absent', () => {
    expect(DEFAULT_INDEX_MAX_BYTES).toBe(100 * 1024 * 1024);
    const stats = buildIndex(root);
    expect(stats.maxBytes).toBe(DEFAULT_INDEX_MAX_BYTES);
    expect(stats.capped).toBe(false);
  });

  it('formats the plan-limit message', () => {
    expect(formatIndexCapMessage(500 * 1024 * 1024)).toBe(
      'Indexing stopped at 500 MB — your plan\'s limit',
    );
    expect(formatIndexCapMessage(100 * 1024 * 1024)).toBe(
      'Indexing stopped at 100 MB — your plan\'s limit',
    );
  });

  it('counts reused bytes toward the cap on incremental builds', () => {
    const full = buildIndex(root);
    expect(full.capped).toBe(false);
    // Shrink the cap below the already-indexed total: the refresh stops
    // immediately instead of silently keeping a stale over-cap index.
    const total = full.files === 2 ? fs.statSync(path.join(root, 'a.ts')).size : 0;
    const again = buildIndex(root, { maxBytes: total });
    expect(again.capped).toBe(true);
  });
});
