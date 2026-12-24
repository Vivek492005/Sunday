#!/usr/bin/env node
/**
 * Release consistency check: every place that names the desktop app's version
 * must agree with packages/sunday-ide/package.json.
 *
 *   node scripts/check-release.mjs              repo only (CI runs this before a tag builds)
 *   node scripts/check-release.mjs --remote     also the GitHub About text
 *   node scripts/check-release.mjs --published  also: the latest GitHub release, the installer
 *                                               sizes the site shows, and the live site
 *
 * Exits 1 and lists every mismatch. Network checks use public, unauthenticated
 * endpoints only.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'Vivek492005/Sunday';
const SITE = 'https://vivek492005.github.io/Sunday/';
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

/** Pure checks over file contents, so they can be tested without a repo. */
export function checkRepo({ version, files }) {
  const v = `v${version}`;
  const problems = [];
  const need = (ok, msg) => { if (!ok) problems.push(msg); };

  need(files[`docs/releases/${version}.md`] !== undefined, `docs/releases/${version}.md is missing`);

  const changelog = files['CHANGELOG.md'] ?? '';
  need(new RegExp(`^## ${version.replace(/\./g, '\\.')} — \\d{4}-\\d{2}-\\d{2}$`, 'm').test(changelog),
    `CHANGELOG.md has no "## ${version} — YYYY-MM-DD" section`);
  const notesLine = changelog.split('\n').find((l) => l.startsWith('Full release notes:')) ?? '';
  need(notesLine.startsWith(`Full release notes: [${version}](docs/releases/${version}.md)`),
    `CHANGELOG.md "Full release notes" line does not start with ${version}`);

  for (const dir of ['landing/src', 'landing']) {
    // Pages that name only the current version.
    for (const page of ['index.html', 'docs.html', 'features.html']) {
      const text = files[`${dir}/${page}`];
      if (text === undefined) { problems.push(`${dir}/${page} is missing`); continue; }
      // "since v2.1.0" is history, not a stale version.
      const found = [...new Set([...text.matchAll(/(?<!since )\bv(\d+\.\d+\.\d+)\b/g)].map((m) => m[1]))];
      need(found.includes(version), `${dir}/${page} never names ${v}`);
      for (const other of found.filter((x) => x !== version)) problems.push(`${dir}/${page} names v${other}, not ${v}`);
    }
    // The changelog page lists every release; only the "Latest" markers must move.
    const cl = files[`${dir}/changelog.html`];
    if (cl === undefined) { problems.push(`${dir}/changelog.html is missing`); continue; }
    need(cl.includes(`<span class="label">Latest</span><span>${v} `), `${dir}/changelog.html header does not say Latest ${v}`);
    const latestBadges = [...cl.matchAll(/<h2>(v[\d.]+)<\/h2><span class="st stable">Latest<\/span>/g)].map((m) => m[1]);
    need(latestBadges.length === 1 && latestBadges[0] === v,
      `${dir}/changelog.html marks ${latestBadges.join(', ') || 'no release'} as Latest, expected only ${v}`);
    need(cl.includes(`to Sunday IDE ${v}.`), `${dir}/changelog.html description does not end at ${v}`);
    need(cl.includes(`href="#${v.replace(/\./g, '-')}"`), `${dir}/changelog.html has no link to #${v.replace(/\./g, '-')}`);
  }
  return problems;
}

/**
 * The size the site shows next to a download link ("x64 · 243 MB", "Sunday-Setup.exe (243 MB)")
 * must match that file in the release. MB here is what Windows Explorer and the GitHub release
 * page show: 1,048,576 bytes. The sizes went stale for six releases (v2.2.0 to v2.8.0) because
 * nothing compared them.
 */
export function checkSizes({ files, assets }) {
  const bytes = new Map((assets ?? []).map((a) => [a.name, a.size]));
  const problems = [];
  for (const [path, text] of Object.entries(files)) {
    // The first "NNN MB" after a download link, before the next download link.
    const re = /releases\/latest\/download\/([\w.-]+)"((?:(?!releases\/latest\/download\/)[\s\S]){0,240}?)\b(\d+) MB\b/g;
    for (const m of text.matchAll(re)) {
      const [, name, , shown] = m;
      if (!bytes.has(name)) { problems.push(`${path} shows a size for ${name}, which the release does not have`); continue; }
      const actual = Math.round(bytes.get(name) / 1048576);
      if (Math.abs(Number(shown) - actual) > Math.max(2, actual * 0.02)) {
        problems.push(`${path} says ${name} is ${shown} MB; in the release it is ${actual} MB`);
      }
    }
  }
  return problems;
}

/** The GitHub About text must not name any other version (it said v1.0.0-beta.1 until 17 Dec 2026). */
export function checkAbout(description, version) {
  const found = [...(description ?? '').matchAll(/\bv?(\d+\.\d+\.\d+(?:-[\w.]+)?)\b/g)].map((m) => m[1]);
  return found.filter((x) => x !== version).map((x) => `GitHub About text names ${x}, not ${version}`);
}

async function getJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'sunday-release-check' } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const version = JSON.parse(read('packages/sunday-ide/package.json')).version;
  const paths = [
    `docs/releases/${version}.md`, 'CHANGELOG.md',
    ...['landing/src', 'landing'].flatMap((d) => ['index.html', 'docs.html', 'features.html', 'changelog.html'].map((p) => `${d}/${p}`)),
  ];
  const files = Object.fromEntries(paths.filter((p) => existsSync(join(ROOT, p))).map((p) => [p, read(p)]));
  const problems = checkRepo({ version, files });

  if (args.has('--remote') || args.has('--published')) {
    const repo = await getJson(`https://api.github.com/repos/${REPO}`);
    problems.push(...checkAbout(repo.description, version));
  }
  if (args.has('--published')) {
    const latest = await getJson(`https://api.github.com/repos/${REPO}/releases/latest`);
    if (latest.tag_name !== `v${version}`) problems.push(`latest GitHub release is ${latest.tag_name}, not v${version}`);
    const names = new Set((latest.assets ?? []).map((a) => a.name));
    const pages = Object.fromEntries(['landing/src', 'landing'].flatMap((d) => ['index.html', 'docs.html'].map((p) => [`${d}/${p}`, files[`${d}/${p}`] ?? ''])));
    problems.push(...checkSizes({ files: pages, assets: latest.assets }));
    for (const f of ['Sunday-Setup.exe', 'Sunday-mac.dmg', 'Sunday-linux.AppImage', 'Sunday-linux.tar.gz', 'SHA256SUMS-desktop.txt']) {
      if (!names.has(f)) problems.push(`latest GitHub release has no ${f}`);
    }
    const page = await (await fetch(SITE, { headers: { 'cache-control': 'no-cache' } })).text();
    if (!page.includes(`v${version} is out`)) problems.push(`the live site (${SITE}) does not say v${version} is out yet`);
  }

  if (problems.length) {
    console.error(`Release check for ${version}: ${problems.length} problem(s)`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`Release check for ${version}: everything names v${version}${args.has('--published') ? ', and it is published and live' : ''}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(String(e?.message ?? e)); process.exit(1); });
}
