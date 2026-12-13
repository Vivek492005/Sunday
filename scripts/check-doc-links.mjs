#!/usr/bin/env node
// Checks that relative links in the repo's Markdown files point at files that
// exist. External (http/https/mailto) links and pure #anchors are skipped: they
// change outside this repo and would make CI flaky. The vendored VS Code tree
// is skipped too.
//
// Usage: node scripts/check-doc-links.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';

const files = execFileSync('git', ['ls-files', '-z', '*.md'], { maxBuffer: 64 * 1024 * 1024 })
  .toString()
  .split('\0')
  .filter((f) => f && !f.startsWith('vscode/') && !f.includes('node_modules/'));

// [text](target) and [text](target "title"); skip images' data URIs.
const LINK = /\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const broken = [];

for (const file of files) {
  const text = readFileSync(file, 'utf8');
  // Ignore fenced code blocks: links inside them are examples, not links.
  const prose = text.replace(/```[\s\S]*?```/g, (m) => '\n'.repeat(m.split('\n').length - 1));
  const lines = prose.split('\n');
  lines.forEach((line, i) => {
    for (const m of line.matchAll(LINK)) {
      const target = m[1];
      if (/^(https?:|mailto:|#|data:)/i.test(target)) continue;
      const path = decodeURIComponent(target.split('#')[0].split('?')[0]);
      if (!path) continue;
      const resolved = path.startsWith('/') ? normalize(join('.', path)) : normalize(join(dirname(file), path));
      if (!existsSync(resolved)) broken.push(`${file}:${i + 1}  ${target}`);
    }
  });
}

if (broken.length) {
  console.error(`${broken.length} broken relative link(s):`);
  for (const b of broken) console.error('  ' + b);
  process.exit(1);
}
console.log(`OK: relative links resolve in ${files.length} Markdown files.`);
