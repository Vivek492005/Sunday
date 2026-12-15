#!/usr/bin/env node
// Fails when a tracked file is larger than the limit, so big media and build
// output stay out of git. Put large files on a GitHub Release instead (see the
// 'media-assets' release). The vendored VS Code tree is exempt: it mirrors
// upstream as-is.
//
// Usage: node scripts/check-file-sizes.mjs [--limit-kb 1024]
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';

const i = process.argv.indexOf('--limit-kb');
const limitKb = i > -1 ? Number(process.argv[i + 1]) : 1024;
const EXEMPT = []; // the vendored vscode/ fork was exempt until it was removed (2026-12)

const files = execFileSync('git', ['ls-files', '-z'], { maxBuffer: 64 * 1024 * 1024 })
  .toString()
  .split('\0')
  .filter(Boolean);

const tooBig = [];
for (const f of files) {
  if (EXEMPT.some((re) => re.test(f))) continue;
  let size;
  try {
    size = statSync(f).size;
  } catch {
    continue; // deleted in the working tree
  }
  if (size > limitKb * 1024) tooBig.push([f, size]);
}

if (tooBig.length) {
  console.error(`Files over ${limitKb} KB (move them to a GitHub Release or Git LFS):`);
  for (const [f, s] of tooBig.sort((a, b) => b[1] - a[1])) console.error(`  ${(s / 1024).toFixed(0).padStart(7)} KB  ${f}`);
  process.exit(1);
}
console.log(`OK: no tracked file is over ${limitKb} KB (${files.length} files checked).`);
