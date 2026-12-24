import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAbout, checkRepo, checkSizes } from './check-release.mjs';

const V = '2.6.0';
function good() {
  const page = (extra = '') => `<p>v${V} is out</p><span>Sunday IDE v${V}</span>${extra}`;
  const changelog = `<meta content="Every Sunday release, from the first developer preview to Sunday IDE v${V}." />
<div><span class="label">Latest</span><span>v${V} · 18 Dec 2026</span></div>
<a href="#v2-6-0">v2.6.0</a><a href="#v2-5-1">v2.5.1</a>
<div class="rel-h"><h2>v${V}</h2><span class="st stable">Latest</span></div>
<div class="rel-h"><h2>v2.5.1</h2><span class="st">Stable</span></div>`;
  const files = {
    [`docs/releases/${V}.md`]: '# Sunday 2.6.0',
    'CHANGELOG.md': `# Changelog\n\nFull release notes: [${V}](docs/releases/${V}.md) · [2.5.1](docs/releases/2.5.1.md)\n\n## ${V} — 2026-12-18\n\n## 2.5.1 — 2026-12-17\n`,
  };
  for (const d of ['landing/src', 'landing']) {
    files[`${d}/index.html`] = page();
    files[`${d}/docs.html`] = page();
    files[`${d}/features.html`] = page('<span class="where">since v2.1.0</span>');
    files[`${d}/changelog.html`] = changelog;
  }
  return files;
}

test('a consistent release has no problems', () => {
  assert.deepEqual(checkRepo({ version: V, files: good() }), []);
});

test('a page still naming the previous version is caught, in source and built copies', () => {
  const files = good();
  files['landing/src/index.html'] = files['landing/src/index.html'].replace(`v${V} is out`, 'v2.5.1 is out');
  files['landing/docs.html'] = files['landing/docs.html'].replace(`Sunday IDE v${V}`, 'Sunday IDE v2.5.1');
  const problems = checkRepo({ version: V, files });
  assert.ok(problems.includes('landing/src/index.html names v2.5.1, not v2.6.0'), problems.join('\n'));
  assert.ok(problems.includes('landing/docs.html names v2.5.1, not v2.6.0'), problems.join('\n'));
});

test('a page that never names the version is caught', () => {
  const files = good();
  files['landing/features.html'] = '<p>no version here</p>';
  assert.ok(checkRepo({ version: V, files }).includes('landing/features.html never names v2.6.0'));
});

test('missing release notes or changelog section is caught', () => {
  const files = good();
  delete files[`docs/releases/${V}.md`];
  files['CHANGELOG.md'] = files['CHANGELOG.md'].replace(`## ${V} — 2026-12-18`, '## Unreleased');
  const problems = checkRepo({ version: V, files });
  assert.ok(problems.includes(`docs/releases/${V}.md is missing`));
  assert.ok(problems.includes(`CHANGELOG.md has no "## ${V} — YYYY-MM-DD" section`));
});

test('the changelog page must mark only the new release as Latest', () => {
  const files = good();
  files['landing/src/changelog.html'] = files['landing/src/changelog.html'].replace('<h2>v2.5.1</h2><span class="st">Stable</span>', '<h2>v2.5.1</h2><span class="st stable">Latest</span>');
  const problems = checkRepo({ version: V, files });
  assert.ok(problems.some((p) => p.startsWith('landing/src/changelog.html marks v2.6.0, v2.5.1 as Latest')), problems.join('\n'));
});

test('the GitHub About text may not name another version', () => {
  assert.deepEqual(checkAbout('Sunday: an AI coding IDE', V), []);
  assert.deepEqual(checkAbout('Sunday v1.0.0-beta.1: an AI coding IDE', V), ['GitHub About text names 1.0.0-beta.1, not 2.6.0']);
  assert.deepEqual(checkAbout(`Sunday v${V}`, V), []);
  assert.deepEqual(checkAbout(null, V), []);
});

test('the installer sizes the site shows must match the release files', () => {
  const MiB = 1048576;
  const assets = [{ name: 'Sunday-Setup.exe', size: 243.2 * MiB }, { name: 'Sunday-mac.dmg', size: 250.6 * MiB }];
  const home = (exe, dmg) => `<a class="dl-item" href="https://github.com/Vivek492005/Sunday/releases/latest/download/Sunday-Setup.exe" data-cursor="Get it">
        <span class="label">x64 · ${exe} MB</span><span class="go">↓</span></a>
      <a class="dl-item" href="https://github.com/Vivek492005/Sunday/releases/latest/download/Sunday-mac.dmg">
        <span class="label">Apple silicon · ${dmg} MB</span></a>`;
  const docs = (exe) => `<p>Download <a href="https://github.com/Vivek492005/Sunday/releases/latest/download/Sunday-Setup.exe">Sunday-Setup.exe</a> (${exe} MB) and run it.</p>`;
  assert.deepEqual(checkSizes({ files: { 'landing/index.html': home(243, 251), 'landing/docs.html': docs(243) }, assets }), []);
  assert.deepEqual(checkSizes({ files: { 'landing/index.html': home(142, 251), 'landing/docs.html': docs(156) }, assets }), [
    'landing/index.html says Sunday-Setup.exe is 142 MB; in the release it is 243 MB',
    'landing/docs.html says Sunday-Setup.exe is 156 MB; in the release it is 243 MB',
  ]);
  // A size belongs to the link it follows, not to the next one.
  assert.deepEqual(checkSizes({ files: { 'landing/index.html': home(243, 149) }, assets }),
    ['landing/index.html says Sunday-mac.dmg is 149 MB; in the release it is 251 MB']);
  // A link with no size of its own does not take the next link's.
  const twoLinks = `<a href="https://github.com/Vivek492005/Sunday/releases/latest/download/Sunday-linux.tar.gz">tar.gz</a> or <a href="https://github.com/Vivek492005/Sunday/releases/latest/download/Sunday-mac.dmg">the dmg</a> (251 MB)`;
  assert.deepEqual(checkSizes({ files: { 'landing/docs.html': twoLinks }, assets }), []);
  assert.deepEqual(checkSizes({ files: { 'landing/docs.html': docs(243).replace(/Sunday-Setup\.exe/g, 'Sunday-old.exe') }, assets }),
    ['landing/docs.html shows a size for Sunday-old.exe, which the release does not have']);
});
