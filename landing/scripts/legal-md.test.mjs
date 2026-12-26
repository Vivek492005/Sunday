// Tests for landing/scripts/legal-md.mjs. Run: node --test landing/scripts/legal-md.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SOURCE, TARGET, inline, policyToHtml } from './legal-md.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('inline: bold, italics, code, external and repo links, and HTML is escaped', () => {
  assert.equal(inline('**a** and *b*'), '<strong>a</strong> and <em>b</em>');
  assert.equal(inline('`~/.x` <b> & '), '<code>~/.x</code> &lt;b&gt; &amp; ');
  assert.equal(inline('[GH](https://github.com)'), '<a href="https://github.com" target="_blank" rel="noopener">GH</a>');
  assert.equal(
    inline('[S](SECURITY.md)'),
    '<a href="https://github.com/Vivek492005/Sunday/blob/main/docs/SECURITY.md" target="_blank" rel="noopener">S</a>',
  );
  assert.equal(inline('`a*b*c`'), '<code>a*b*c</code>', 'no italics inside code');
});

test('block structure: date, headings, list, table, rule, paragraphs', () => {
  const md = [
    '# Title', '', '**Last updated: May 1, 2026**', '', 'One', 'two.', '', '## 1. Head', '', '- x', '- y', '',
    '### 1.1 Sub', '', '| A | B |', '|---|---|', '| 1 | 2 |', '', '---', '', '*End.*', '',
  ].join('\n');
  assert.equal(policyToHtml(md), [
    '  <p class="vs-legal-updated">Last updated: May 1, 2026</p>',
    '  <p>One two.</p>',
    '', '  <h2>1. Head</h2>',
    '  <ul>', '    <li>x</li>', '    <li>y</li>', '  </ul>',
    '', '  <h3>1.1 Sub</h3>',
    '  <table class="vs-legal-table">', '    <tr><th>A</th><th>B</th></tr>', '    <tr><td>1</td><td>2</td></tr>', '  </table>',
    '', '  <hr />',
    '  <p><em>End.</em></p>', '',
  ].join('\n'));
});

test('the website privacy body is generated from the current policy', () => {
  const md = readFileSync(join(ROOT, SOURCE), 'utf8');
  // Windows checkouts may have CRLF line endings (core.autocrlf).
  const body = readFileSync(join(ROOT, TARGET), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(body, policyToHtml(md), 'run: node landing/scripts/legal-md.mjs');
  const date = /\*\*Last updated: ([^*]+)\*\*/.exec(md)[1];
  assert.match(body, new RegExp(`Last updated: ${date}`));
});
