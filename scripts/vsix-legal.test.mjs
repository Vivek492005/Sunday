// Tests for scripts/vsix-legal.mjs. Run: node --test scripts/vsix-legal.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LEGAL_FILES, stageLegalFiles } from './vsix-legal.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('stages Sunday licence and the third-party notices, byte for byte', () => {
  const stage = mkdtempSync(join(tmpdir(), 'vsix-legal-'));
  try {
    assert.deepEqual(stageLegalFiles(ROOT, stage), ['LICENSE.txt', 'THIRD-PARTY-NOTICES.md']);
    // Expected sources are named here, not read from LEGAL_FILES, so a wrong source fails.
    const expected = { 'LICENSE.txt': 'LICENSE', 'THIRD-PARTY-NOTICES.md': 'THIRD-PARTY-NOTICES.md' };
    for (const [to, from] of Object.entries(expected)) {
      assert.deepEqual(readFileSync(join(stage, to)), readFileSync(join(ROOT, from)), to);
    }
    assert.equal(LEGAL_FILES.length, 2);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
});

test('package-vsix.mjs stages the licence files before vsce runs', () => {
  const src = readFileSync(join(ROOT, 'scripts/package-vsix.mjs'), 'utf8');
  const staged = src.indexOf('stageLegalFiles(ROOT, STAGE)');
  const packaged = src.indexOf("sh('vsce'");
  assert.ok(staged > 0, 'package-vsix.mjs must call stageLegalFiles(ROOT, STAGE)');
  assert.ok(packaged > staged, 'the licence files must be staged before vsce packages the folder');
});
