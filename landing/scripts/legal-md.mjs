// Turns docs/PRIVACY_POLICY.md into the website's privacy page body
// (landing/src/_privacy.body), so the two can never say different things.
//   node landing/scripts/legal-md.mjs           rewrite the body
//   node landing/scripts/legal-md.mjs --check   fail if the body is out of date
// It handles the Markdown the policy uses: headings, paragraphs, "- " lists,
// tables, "---", and inline **bold**, *italics*, `code` and [links](url).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SOURCE = 'docs/PRIVACY_POLICY.md';
export const TARGET = 'landing/src/_privacy.body';
const REPO_BLOB = 'https://github.com/Vivek492005/Sunday/blob/main/docs/';

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Inline Markdown to HTML. Relative links point at the file on GitHub. */
export function inline(text) {
  const codes = [];
  let s = escapeHtml(text).replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    if (/^https?:\/\//.test(url)) return `<a href="${url}" target="_blank" rel="noopener">${label}</a>`;
    return `<a href="${REPO_BLOB}${url}" target="_blank" rel="noopener">${label}</a>`;
  });
  s = s.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?![*\w])/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
}

const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

/** The policy's Markdown as the page body (the page supplies its own title). */
export function policyToHtml(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '' || /^# /.test(line)) { i++; continue; }
    const updated = /^\*\*(Last updated: [^*]+)\*\*$/.exec(line.trim());
    if (updated) { out.push(`  <p class="vs-legal-updated">${escapeHtml(updated[1])}</p>`); i++; continue; }
    const h = /^(#{2,3}) (.+)$/.exec(line);
    if (h) { const tag = h[1].length === 2 ? 'h2' : 'h3'; out.push('', `  <${tag}>${inline(h[2])}</${tag}>`); i++; continue; }
    if (line.trim() === '---') { out.push('', '  <hr />'); i++; continue; }
    if (line.startsWith('|')) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith('|')) rows.push(lines[i++]);
      const [head, , ...body] = rows;
      out.push('  <table class="vs-legal-table">');
      out.push(`    <tr>${cells(head).map((c) => `<th>${inline(c)}</th>`).join('')}</tr>`);
      for (const r of body) out.push(`    <tr>${cells(r).map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`);
      out.push('  </table>');
      continue;
    }
    if (line.startsWith('- ')) {
      out.push('  <ul>');
      while (i < lines.length && lines[i].startsWith('- ')) out.push(`    <li>${inline(lines[i++].slice(2))}</li>`);
      out.push('  </ul>');
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() !== '' && !/^(#{1,3} |\||- |---$)/.test(lines[i])) para.push(lines[i++].trim());
    out.push(`  <p>${inline(para.join(' '))}</p>`);
  }
  return out.join('\n').replace(/^\n+/, '') + '\n';
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === join(process.argv[1]);
if (isMain) {
  const html = policyToHtml(readFileSync(join(ROOT, SOURCE), 'utf8'));
  if (process.argv.includes('--check')) {
    const current = readFileSync(join(ROOT, TARGET), 'utf8').replace(/\r\n/g, '\n'); // CRLF checkouts
    if (current !== html) {
      console.error(`${TARGET} is out of date with ${SOURCE}: run node landing/scripts/legal-md.mjs`);
      process.exit(1);
    }
    console.log(`OK: ${TARGET} matches ${SOURCE}.`);
  } else {
    writeFileSync(join(ROOT, TARGET), html);
    console.log(`wrote ${TARGET}`);
  }
}
