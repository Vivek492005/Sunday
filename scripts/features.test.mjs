// Tests for scripts/features.mjs. Run: node --test scripts/features.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  declaredSettings,
  evalTaskIds,
  featureCheckNames,
  liveEvalPasses,
  renderReadmeTable,
  spliceReadme,
  validate,
} from './features.mjs';

const files = new Set(['packages/a', 'packages/a/a.test.ts', 'docs/A.md', 'docs/MANUAL.md', 'live/run.json']);
const ctx = {
  taskIds: new Set(['task-1']),
  checkNames: new Set(['app shell renders']),
  settings: new Map([
    ['sunday.x.enabled', false],
    ['sunday.y.enabled', true],
  ]),
  exists: (p) => files.has(p),
  livePasses: (run) => (run === 'live/run.json' ? new Set(['task-1']) : new Set()),
};
const base = { id: 'x', name: 'X', summary: 's', packages: ['packages/a'] };
const T = ['packages/a/a.test.ts'];
const ok = (f) => assert.deepEqual(validate([f], ctx), []);
const bad = (f, re) => {
  const errs = validate([f], ctx);
  assert.ok(errs.some((e) => re.test(e)), `expected ${re} in ${JSON.stringify(errs)}`);
};

test('beta needs tests plus a check or a manual check', () => {
  ok({ ...base, status: 'beta', evidence: { tests: T, checks: ['app shell renders'] } });
  ok({ ...base, status: 'beta', evidence: { tests: T, manualChecks: ['docs/MANUAL.md'] } });
  bad({ ...base, status: 'beta', evidence: { tests: T } }, /beta needs a feature-check/);
  bad({ ...base, status: 'beta', evidence: { checks: ['app shell renders'] } }, /beta needs tests/);
});

test('tested needs tests, and is promoted once an end-to-end check exists', () => {
  ok({ ...base, status: 'tested', evidence: { tests: T } });
  bad({ ...base, status: 'tested', evidence: {} }, /tested needs tests/);
  bad({ ...base, status: 'tested', evidence: { tests: T, checks: ['app shell renders'] } }, /mark it beta/);
});

test('stable needs a task passing in a published live run, and no open gaps', () => {
  const ev = { tests: T, docs: ['docs/A.md'], evalTasks: ['task-1'] };
  ok({ ...base, status: 'stable', evidence: { ...ev, liveEval: ['live/run.json'] } });
  bad({ ...base, status: 'stable', evidence: ev }, /published live-model run/);
  bad({ ...base, status: 'stable', evidence: { ...ev, liveEval: ['live/run.json'] }, gaps: ['g'] }, /open gaps/);
});

test('experimental needs a declared setting that is off by default', () => {
  ok({ ...base, status: 'experimental', flag: { name: 'sunday.x.enabled', default: false } });
  bad({ ...base, status: 'experimental' }, /off by default/);
  bad({ ...base, status: 'experimental', flag: { name: 'sunday.nope', default: false } }, /not declared/);
  bad({ ...base, status: 'experimental', flag: { name: 'sunday.y.enabled', default: false } }, /defaults to true/);
});

test('partial must say what is missing', () => {
  ok({ ...base, status: 'partial', gaps: ['UI only'] });
  bad({ ...base, status: 'partial' }, /needs a list of gaps/);
});

test('every path, eval task and check name must exist', () => {
  bad({ ...base, status: 'tested', evidence: { tests: ['packages/a/missing.test.ts'] } }, /does not exist/);
  ok({ ...base, status: 'tested', evidence: { tests: ['packages/a/a.test.ts#some describe'] } });
  bad({ ...base, status: 'planned', evidence: { evalTasks: ['nope'] } }, /unknown eval task/);
  bad({ ...base, status: 'planned', evidence: { checks: ['nope'] } }, /unknown feature-check/);
});

test('ids are unique kebab-case and status is known', () => {
  assert.ok(validate([{ ...base, status: 'unverified' }], ctx).some((e) => /status must be/.test(e)));
  assert.ok(validate([{ ...base, id: 'Bad Id', status: 'planned' }], ctx).some((e) => /kebab-case/.test(e)));
  const dup = { ...base, status: 'planned' };
  assert.ok(validate([dup, dup], ctx).some((e) => /duplicate/.test(e)));
});

test('README table is inserted once, then replaced in place', () => {
  const readme = '# T\n\n## ✨ Features\n\n### A\n';
  const one = spliceReadme(readme, renderReadmeTable([{ ...base, status: 'beta', evidence: {} }]));
  const two = spliceReadme(one, renderReadmeTable([{ ...base, status: 'partial', gaps: ['a', 'b'] }]));
  assert.equal((two.match(/features:start/g) ?? []).length, 1);
  assert.match(two, /\| X \| Partial \| — \| 2 \|/);
  assert.doesNotMatch(two, /\| X \| Beta \|/);
  assert.match(two, /### A\n$/);
});

test('the real task pack, feature check and settings are parsed', () => {
  assert.ok(evalTaskIds().size >= 31);
  assert.ok(featureCheckNames().has('Ctrl+S saves to disk'));
  assert.ok(featureCheckNames("record(\n    'wrapped name',\n    true)").has('wrapped name'));
  assert.ok(featureCheckNames(`record("VS Code's server", true)`).has("VS Code's server"));
  // Every record('name', …) call is found, including ones split over lines.
  const src = readFileSync(new URL('../packages/sunday-ide/scripts/feature-check.mjs', import.meta.url), 'utf8');
  // Counted independently of the parser: every record( call, whatever quotes
  // its name uses, minus the crashed-run record (not a feature check).
  const calls = src.match(/\brecord\(/g) ?? [];
  calls.length -= (src.match(/\brecord\(\s*'harness'/g) ?? []).length;
  assert.ok(calls.length >= 16);
  assert.equal(featureCheckNames().size, calls.length);
  assert.equal(declaredSettings().get('sunday.nextEdit.enabled'), false);
});

test('a fake-adapter report never counts as live evidence', () => {
  assert.equal(liveEvalPasses('packages/eval/published/2026-10-01-fake-scripted/report.json').size, 0);
});
