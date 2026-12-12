#!/usr/bin/env node
/*
 * Stamps the shared <head> assets, nav, mobile menu and footer into every
 * landing page, between <!-- shell:x --> ... <!-- /shell:x --> markers.
 *
 *   node landing/scripts/shell.mjs          # update all pages
 *
 * First run on an old page also migrates it: drops the page's inline
 * <style>, the old .vs-nav header and .vs-footer, and wraps the hero.
 * Edit NAV / FOOTER below, re-run, commit.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = '3.0.0';           // bump to bust caches of assets/*
const REPO = 'https://github.com/Vivek492005/Sunday';

const NAV = [
  ['features.html', 'Features'],
  ['docs.html', 'Docs'],
  ['learn.html', 'Learn'],
  ['blog.html', 'Blog'],
  ['release-notes.html', 'Changelog'],
  ['events.html', 'Events'],
  ['resources.html', 'Resources'],
];

const PAGES = {
  'index.html': { inner: false },
  'features.html': { eyebrow: 'Features' },
  'docs.html': { eyebrow: 'Documentation' },
  'learn.html': { eyebrow: 'Learn' },
  'blog.html': { eyebrow: 'Blog' },
  'release-notes.html': { eyebrow: 'Changelog' },
  'events.html': { eyebrow: 'Events' },
  'resources.html': { eyebrow: 'Resources' },
  'privacy.html': { eyebrow: 'Legal', legal: true },
  'terms.html': { eyebrow: 'Legal', legal: true },
};

const head = () => `<!-- shell:head -->
<meta name="theme-color" content="#07070b" />
<link rel="icon" href="sunday-logo.webp" type="image/webp" />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@400;500;600;700&family=Instrument+Serif:ital@1&family=JetBrains+Mono:wght@400;500&display=swap" />
<link rel="stylesheet" href="assets/site.css?v=${VERSION}" />
<!-- /shell:head -->`;

const nav = (page) => `<!-- shell:nav -->
<a class="skip" href="#main">Skip to content</a>
<div class="curtain" aria-hidden="true"></div>
<div class="grain" aria-hidden="true"></div>
<div class="cursor" aria-hidden="true"><div class="cursor-ring"></div><div class="cursor-dot"></div><span class="cursor-label"></span></div>
<header class="nav">
  <div class="nav-bar">
    <a class="brand" href="index.html" aria-label="Sunday home"><span class="brand-sun"></span>Sunday</a>
    <nav class="nav-links" aria-label="Primary">
${NAV.map(([href, label]) => `      <a href="${href}"${href === page ? ' aria-current="page"' : ''}>${label}</a>`).join('\n')}
    </nav>
    <div class="nav-cta">
      <a class="btn btn-ghost" href="${REPO}" target="_blank" rel="noopener">GitHub ↗</a>
      <a class="btn btn-sun" href="index.html#download" data-magnetic>Download</a>
    </div>
    <button class="nav-toggle" type="button" aria-label="Menu" aria-expanded="false" aria-controls="menu"><span></span><span></span></button>
  </div>
</header>
<div class="menu" id="menu" inert>
  <ul>
    <li><a href="index.html"><span>Home</span></a></li>
${NAV.map(([href, label]) => `    <li><a href="${href}"><span>${label}</span></a></li>`).join('\n')}
  </ul>
  <p class="menu-foot">Open source · Apache-2.0 · <a href="${REPO}" target="_blank" rel="noopener">GitHub ↗</a></p>
</div>
<!-- /shell:nav -->`;

const footer = () => `<!-- shell:footer -->
<footer class="foot">
  <div class="wrap">
    <div class="foot-grid">
      <div>
        <a class="brand" href="index.html"><span class="brand-sun"></span>Sunday</a>
        <p class="lead" style="font-size:15px;margin-top:16px;max-width:34ch">The open-source, agent-first code editor. Let the agents work — you take Sunday off.</p>
      </div>
      <div><h4>Product</h4><ul>
        <li><a href="features.html">Features</a></li>
        <li><a href="index.html#models">Models</a></li>
        <li><a href="index.html#download">Download</a></li>
        <li><a href="release-notes.html">Changelog</a></li>
      </ul></div>
      <div><h4>Learn</h4><ul>
        <li><a href="docs.html">Docs</a></li>
        <li><a href="learn.html">Tutorials</a></li>
        <li><a href="blog.html">Blog</a></li>
        <li><a href="events.html">Events</a></li>
      </ul></div>
      <div><h4>Community</h4><ul>
        <li><a href="${REPO}" target="_blank" rel="noopener">GitHub ↗</a></li>
        <li><a href="${REPO}/releases" target="_blank" rel="noopener">Releases ↗</a></li>
        <li><a href="${REPO}/blob/main/CONTRIBUTING.md" target="_blank" rel="noopener">Contributing ↗</a></li>
        <li><a href="resources.html">Resources</a></li>
      </ul></div>
    </div>
    <div class="foot-word" aria-hidden="true">Sunday</div>
    <div class="foot-base">
      <span>© <span data-year>2026</span> Sunday · Apache-2.0</span>
      <span><a href="terms.html">Terms</a> · <a href="privacy.html">Privacy</a> · <a href="${REPO}/blob/main/SECURITY.md" target="_blank" rel="noopener">Security</a></span>
    </div>
  </div>
</footer>
<script src="assets/site.js?v=${VERSION}" defer></script>
<!-- /shell:footer -->`;

function replaceBlock(html, name, block) {
  const re = new RegExp(`<!-- shell:${name} -->[\\s\\S]*?<!-- /shell:${name} -->`);
  if (!re.test(html)) throw new Error(`missing shell:${name} marker`);
  return html.replace(re, () => block);
}

function migrate(html, page, cfg) {
  if (html.includes('<!-- shell:nav -->')) return html;
  html = html.replace(/<html lang="en"[^>]*>/, '<html lang="en" class="no-js">');
  html = html.replace(/<style>[\s\S]*?<\/style>\s*/g, '');
  html = html.replace(/<link rel="stylesheet" href="styles\.css[^"]*"\s*\/?>\s*/g, '');
  html = html.replace(/<link rel="icon"[^>]*>\s*/g, '');
  html = html.replace(/<\/head>/, '<!-- shell:head --><!-- /shell:head -->\n</head>');
  html = html.replace(/<header class="vs-nav">[\s\S]*?<\/header>/, '<!-- shell:nav --><!-- /shell:nav -->\n<div class="read-bar" aria-hidden="true"></div>');
  html = html.replace(/<footer class="vs-footer">[\s\S]*?<\/footer>/, '<!-- shell:footer --><!-- /shell:footer -->');
  html = html.replace(/<script src="script\.js[^"]*"><\/script>\s*/g, '');

  if (cfg.legal) {
    // legal pages: synthesise a hero from the first <h1>, keep the rest.
    html = html.replace(/<main class="vs-legal">\s*<h1>([\s\S]*?)<\/h1>/, (_, h1) =>
      `<section class="page-hero"><div class="page-hero-inner"><span class="eyebrow reveal">${cfg.eyebrow}</span><h1 class="split">${h1}</h1></div></section>\n<main class="vs-legal" id="main">`);
  } else {
    html = html.replace(/<div class="page-hero">\s*<h1>([\s\S]*?)<\/h1>\s*<p>([\s\S]*?)<\/p>\s*<\/div>/, (_, h1, p) =>
      `<section class="page-hero"><div class="page-hero-inner"><span class="eyebrow reveal">${cfg.eyebrow}</span><h1 class="split">${h1}</h1><p class="reveal" style="--d:.25s">${p}</p></div></section>`);
    html = html.replace(/<div class="content">/, '<main class="content" id="main">');
    // the content wrapper is the last </div> before the footer marker
    const i = html.lastIndexOf('</div>', html.indexOf('<!-- shell:footer -->'));
    if (i > -1) html = html.slice(0, i) + '</main>' + html.slice(i + 6);
  }
  return html;
}

let changed = 0;
for (const [page, cfg] of Object.entries(PAGES)) {
  const file = join(ROOT, page);
  const before = readFileSync(file, 'utf8');
  let html = cfg.inner === false ? before : migrate(before, page, cfg);
  html = replaceBlock(html, 'head', head());
  html = replaceBlock(html, 'nav', nav(page));
  html = replaceBlock(html, 'footer', footer());
  if (html !== before) { writeFileSync(file, html); changed++; console.log('updated', page); }
}
console.log(`${changed} page(s) updated`);
