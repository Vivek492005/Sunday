#!/usr/bin/env node
/*
 * Builds the Sunday site: every landing/src/<page>.html fragment is wrapped
 * in the shared shell (head, nav, menu, footer) and written to
 * landing/<page>.html, which GitHub Pages serves as-is.
 *
 *   node landing/scripts/build.mjs
 *
 * A fragment starts with a metadata comment:
 *   <!--meta {"title": "...", "description": "...", "nav": "features.html"} -->
 * Optional keys: "sun": true loads the hero shader, "legal": "_privacy.body"
 * wraps a legal text body (kept verbatim) in the legal-page layout.
 * Edit the fragment or the shell below, re-run, commit the output.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const REPO = 'https://github.com/Vivek492005/Sunday';
const SITE = 'https://vivek492005.github.io/Sunday/';

const NAV = [
  ['features.html', 'Features'],
  ['models.html', 'Models'],
  ['docs.html', 'Docs'],
  ['changelog.html', 'Changelog'],
  ['community.html', 'Community'],
];

// Old URLs keep working: each becomes a stub that forwards to its new home.
const REDIRECTS = {
  'blog.html': 'changelog.html',
  'release-notes.html': 'changelog.html',
  'learn.html': 'docs.html',
  'events.html': 'community.html',
  'resources.html': 'community.html',
};

// Cache-bust assets by content, so a deploy never serves stale CSS/JS.
const ver = (f) => createHash('sha1').update(readFileSync(join(ROOT, 'assets', f))).digest('hex').slice(0, 8);
const V = { css: ver('site.css'), js: ver('site.js'), sun: ver('sun.js') };

const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

const head = (m, file) => `<!DOCTYPE html>
<html lang="en" class="no-js">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(m.title)}</title>
<meta name="description" content="${esc(m.description)}" />
<meta name="theme-color" content="#070b2b" />
<script>addEventListener('pagereveal', function (e) { if (e.viewTransition) document.documentElement.classList.add('vt'); });</script>
<link rel="canonical" href="${SITE}${file === 'index.html' ? '' : file}" />
<meta property="og:type" content="website" />
<meta property="og:title" content="${esc(m.title)}" />
<meta property="og:description" content="${esc(m.description)}" />
<meta property="og:image" content="${SITE}sunday-logo.jpg" />
<meta name="twitter:card" content="summary" />
<link rel="icon" href="sunday-logo.webp" type="image/webp" />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@400;500;600;700&family=Instrument+Serif:ital@1&family=JetBrains+Mono:wght@400;500&display=swap" />
<link rel="stylesheet" href="assets/site.css?v=${V.css}" />
</head>`;

const shellTop = (file, inner) => `<body>
<a class="skip" href="#main">Skip to content</a>
<div class="curtain" aria-hidden="true">${[0, 1, 2, 3, 4].map((k) => `<i style="--k:${k}"></i>`).join('')}</div>
<div class="grain" aria-hidden="true"></div>
<div class="cursor" aria-hidden="true"><div class="cursor-ring"></div><div class="cursor-dot"></div><span class="cursor-label"></span></div>
${inner ? '<div class="read-bar" aria-hidden="true"></div>\n' : ''}<header class="nav">
  <div class="nav-in">
    <a class="brand" href="index.html" aria-label="Sunday home"><span class="brand-mark"></span>Sunday</a>
    <nav class="nav-links" aria-label="Primary">
${NAV.map(([h, l]) => `      <a href="${h}"${h === file ? ' aria-current="page"' : ''}>${l}</a>`).join('\n')}
    </nav>
    <div class="nav-end">
      <a class="btn btn-line" href="${REPO}" target="_blank" rel="noopener">GitHub ↗</a>
      <a class="btn btn-sun" href="index.html#download" data-magnetic>Download</a>
      <button class="nav-toggle" type="button" aria-label="Open menu" aria-expanded="false" aria-controls="menu"><span></span><span></span></button>
    </div>
  </div>
</header>
<div class="menu" id="menu" inert>
  <ol>
    <li><a href="index.html">Home</a></li>
${NAV.map(([h, l]) => `    <li><a href="${h}">${l}</a></li>`).join('\n')}
  </ol>
  <p class="label">Open source · Apache-2.0 · <a class="link" href="${REPO}" target="_blank" rel="noopener">GitHub ↗</a></p>
</div>`;

const footer = (m) => `<footer class="foot">
  <div class="wrap">
    <div class="foot-top">
      <div class="foot-cta">
        <h2 class="split">Let the agents work.<br /><span class="serif grad">Take Sunday off.</span></h2>
        <a class="btn btn-sun btn-lg" href="index.html#download" data-magnetic>Download Sunday <span class="ar">→</span></a>
      </div>
      <div><h4 class="label">Product</h4><ul>
        <li><a href="features.html">Features</a></li>
        <li><a href="models.html">Models</a></li>
        <li><a href="index.html#download">Download</a></li>
        <li><a href="changelog.html">Changelog</a></li>
      </ul></div>
      <div><h4 class="label">Docs</h4><ul>
        <li><a href="docs.html#install">Install</a></li>
        <li><a href="docs.html#providers">Providers &amp; keys</a></li>
        <li><a href="docs.html#settings">Settings</a></li>
        <li><a href="docs.html#safety">Safety model</a></li>
      </ul></div>
      <div><h4 class="label">Project</h4><ul>
        <li><a href="${REPO}" target="_blank" rel="noopener">GitHub ↗</a></li>
        <li><a href="community.html">Community</a></li>
        <li><a href="${REPO}/blob/main/CONTRIBUTING.md" target="_blank" rel="noopener">Contributing ↗</a></li>
        <li><a href="${REPO}/blob/main/SECURITY.md" target="_blank" rel="noopener">Security policy ↗</a></li>
      </ul></div>
    </div>
    <div class="foot-word" data-fw aria-hidden="true"><span class="fw-sun"></span><span class="fw-glow"></span><span class="fw-row"><span class="fw-l" style="--i:0">S</span><span class="fw-l" style="--i:1">u</span><span class="fw-l" style="--i:2">n</span><span class="fw-l" style="--i:3">d</span><span class="fw-l" style="--i:4">a</span><span class="fw-l" style="--i:5">y</span></span></div>
  </div>
  <div class="foot-base wrap">
    <span class="label">© <span data-year>2026</span> Sunday contributors · Apache-2.0</span>
    <span class="label"><a href="privacy.html">Privacy</a> · <a href="terms.html">Terms</a></span>
  </div>
</footer>
${m.sun ? `<script src="assets/sun.js?v=${V.sun}" defer></script>\n` : ''}<script src="assets/site.js?v=${V.js}" defer></script>
</body>
</html>
`;

// Legal pages: verbatim text, old classes mapped to the new system, h2 ids
// added so the sidebar can link to each section.
function legal(m, bodyFile) {
  let body = readFileSync(join(SRC, bodyFile), 'utf8');
  const updated = (body.match(/<p class="vs-legal-updated">([\s\S]*?)<\/p>/) || [])[1] || '';
  body = body.replace(/\s*<p class="vs-legal-updated">[\s\S]*?<\/p>/, '');
  body = body.replace(/<(p|div) class="vs-legal-note">([\s\S]*?)<\/\1>/g, (_, _tag, t) => `<div class="callout"><p>${t}</p></div>`);
  body = body.replace(/ class="vs-legal-table"/g, '');
  const toc = [];
  body = body.replace(/<h2>([\s\S]*?)<\/h2>/g, (_, t) => {
    const id = t.replace(/<[^>]+>/g, '').replace(/^\d+\.\s*/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    toc.push([id, t.replace(/<[^>]+>/g, '')]);
    return `<h2 id="${id}">${t}</h2>`;
  });
  return `<section class="phead">
  <div class="wrap phead-grid">
    <div>
      <p class="label reveal"><b>●</b> Legal</p>
      <h1 class="split">${m.heading}</h1>
    </div>
    <div class="phead-meta reveal" style="--d:.2s">
      <div><span class="label">Updated</span><span>${updated.replace(/^Last updated:\s*/, '')}</span></div>
      <div><span class="label">Applies to</span><span>${m.applies}</span></div>
    </div>
  </div>
</section>
<div class="wrap layout">
  <nav class="side" aria-label="On this page">
    <p class="label">On this page</p>
${toc.map(([id, t]) => `    <a href="#${id}">${t}</a>`).join('\n')}
  </nav>
  <article class="legal">
${body.trim()}
  </article>
</div>`;
}

let n = 0;
for (const f of readdirSync(SRC).filter((x) => x.endsWith('.html'))) {
  const raw = readFileSync(join(SRC, f), 'utf8');
  const mm = raw.match(/^<!--meta\s+([\s\S]*?)\s*-->\s*/);
  if (!mm) throw new Error(`${f}: missing <!--meta {...} --> header`);
  const m = JSON.parse(mm[1]);
  const body = m.legal ? legal(m, m.legal) : raw.slice(mm[0].length).trim();
  const html = `${head(m, f)}\n${shellTop(m.nav ?? f, f !== 'index.html')}\n<main id="main">\n${body}\n</main>\n${footer(m)}`;
  writeFileSync(join(ROOT, f), html);
  n++;
}
for (const [from, to] of Object.entries(REDIRECTS)) {
  writeFileSync(join(ROOT, from), `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>Moved — Sunday</title>
<meta name="robots" content="noindex" />
<link rel="canonical" href="${SITE}${to}" />
<meta http-equiv="refresh" content="0; url=${to}" />
</head>
<body style="background:#070b2b;color:#f2ead8;font-family:system-ui,sans-serif">
<p>This page moved to <a style="color:#e4c580" href="${to}">${to}</a>.</p>
</body>
</html>
`);
  n++;
}
console.log(`built ${n} file(s)`);
