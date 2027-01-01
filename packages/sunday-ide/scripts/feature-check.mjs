#!/usr/bin/env node
// End-to-end feature check for the Sunday IDE.
//
// Launches the real Electron app against a throwaway git workspace and an
// isolated home folder, then drives it the way a user would: real mouse and
// keyboard input over the Chrome DevTools Protocol, with every result checked
// against the files on disk. Nothing touches your own profile or settings.
//
//   pnpm --filter sunday-ide build        # the check runs the built app
//   node packages/sunday-ide/scripts/feature-check.mjs [--keep]
//   node packages/sunday-ide/scripts/feature-check.mjs --packaged <path to Sunday.exe / Sunday binary>
//
// --packaged runs the same checks against a packaged app (for example
// dist-installer/win-unpacked/Sunday.exe, or the installed copy), which is
// how a release build is verified before it is published.
//
// Exit code 0 when every check passes. --keep leaves the temp folders for
// inspection. The only test seam is in the main process: the native "Open
// Folder" dialog is replaced so it returns the temp workspace, because a
// native dialog cannot be clicked by automation.

import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHmac, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';

const IDE = join(dirname(fileURLToPath(import.meta.url)), '..');
const KEEP = process.argv.includes('--keep');
// Launch the app with no `node` on PATH (a machine without Node.js): Debug
// must say Node.js is needed, and Run must fall back to Sunday's own Node.
const NO_NODE = process.argv.includes('--no-node-on-path');
// --smoke: the release gate. Launch, open a folder, one window, the agent
// answers through the daemon, no renderer errors. Nothing that depends on
// compilers, screen size or other tools on the machine.
const SMOKE = process.argv.includes('--smoke');
const TOKEN = 'FEATURECHECK_TOKEN_93a1';
const EDIT = 'edited-by-feature-check';
// Free ports from the OS for each run: fixed ones collide when a run starts
// while the previous run's app is still closing.
const freePort = () => new Promise((done, fail) => {
  const server = createServer();
  server.on('error', fail);
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => done(port)); });
});
const RENDERER_PORT = await freePort();
let MAIN_PORT = await freePort();
while (MAIN_PORT === RENDERER_PORT) MAIN_PORT = await freePort();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const record = (name, pass, detail = '') => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  // SUNDAY_FC_SHOTS=<folder>: a screenshot of the window at each failure.
  let live = null;
  try {
    live = page; // `page` is declared below; a check before it connects has no window to show
  } catch {
    /* not connected yet */
  }
  if (!pass && process.env.SUNDAY_FC_SHOTS && live) {
    const file = join(process.env.SUNDAY_FC_SHOTS, `${results.length}-${name.replace(/[^a-z0-9]+/gi, '-').slice(0, 50)}.png`);
    shots.push(
      live
        .send('Page.captureScreenshot', { format: 'png' })
        .then((m) => {
          const data = m?.result?.data;
          if (data) writeFileSync(file, Buffer.from(data, 'base64'));
        })
        .catch(() => undefined),
    );
  }
};
const shots = [];
// SUNDAY_FC_UI_SHOTS=<folder>: named screenshots of the main screens, for a
// by-eye review of the layout (overlaps, repeated or clashing text).
// Awaited at each call, so a popup that the next key closes is still on screen.
const snap = async (name) => {
  if (!process.env.SUNDAY_FC_UI_SHOTS) return;
  const file = join(process.env.SUNDAY_FC_UI_SHOTS, `${name}.png`);
  // A screenshot waits for a drawn frame; never let one stall the run.
  const shot = page.send('Page.captureScreenshot', { format: 'png' }).then((m) => {
    const data = m?.result?.data;
    if (data) writeFileSync(file, Buffer.from(data, 'base64'));
    return true;
  });
  const ok = await Promise.race([shot.catch(() => false), sleep(10000).then(() => false)]);
  if (!ok) console.log(`(screenshot ${name} skipped: no frame within 10 s)`);
};

// ---------------------------------------------------------------- fixtures
const ws = mkdtempSync(join(tmpdir(), 'sunday-fc-ws-'));
const home = mkdtempSync(join(tmpdir(), 'sunday-fc-home-'));
// A real Windows profile always has these; Chrome hangs at launch without AppData\Local.
mkdirSync(join(home, 'AppData', 'Local'), { recursive: true });
mkdirSync(join(home, 'AppData', 'Roaming'), { recursive: true });
// Error Lens writes problems after their line, and most checks read the editor's
// text: it starts off here, and its own checks (5h) turn it on. Spell check too (5i),
// and next-edit suggestions (5h2), which would take Tab in checks that type over a word.
mkdirSync(join(home, '.sunday-ide'), { recursive: true });
writeFileSync(join(home, '.sunday-ide', 'settings.json'), JSON.stringify({ errorLens: false, spellCheck: false, nextEditSuggestions: false }, null, 2));
const fakeLsLog = join(home, 'fake-ls.log');
// More temporary folders made by single checks; removed with the others.
const extraTemp = [];
mkdirSync(join(ws, 'src'));
writeFileSync(join(ws, 'src', 'app.ts'), `export const greeting = 'hello';\n// ${TOKEN}\n`);
writeFileSync(join(ws, 'README.md'), '# Feature check workspace\n');
// Extensions without running their code (section 12f): an installed
// extension in the isolated home that adds a language, a TextMate grammar,
// snippets and a colour theme, and names one file outside its own folder.
{
  const installDir = join(home, '.sunday-ide', 'extensions', 'fc.fixture-lang');
  const extDir = join(installDir, 'extension');
  for (const d of ['syntaxes', 'snippets', 'themes']) mkdirSync(join(extDir, d), { recursive: true });
  writeFileSync(join(installDir, 'sunday-ext.json'), JSON.stringify({
    id: 'fc.fixture-lang', namespace: 'fc', name: 'fixture-lang', displayName: 'Fixture Lang', description: '', version: '1.0.0',
    downloadUrl: '', iconUrl: null, enabled: true, installedAt: '2026-12-21T00:00:00.000Z',
  }));
  writeFileSync(join(extDir, 'package.json'), JSON.stringify({
    name: 'fixture-lang', publisher: 'fc', version: '1.0.0', displayName: 'Fixture Lang', main: './out/extension.js', icon: 'icon.png',
    contributes: {
      languages: [{ id: 'fcnim', aliases: ['Fixture Nim', 'fcnim'], extensions: ['.fcn'], configuration: './language-configuration.json' }],
      grammars: [{ language: 'fcnim', scopeName: 'source.fcnim', path: './syntaxes/fcnim.tmLanguage.json' }],
      snippets: [{ language: 'fcnim', path: './snippets/fcnim.json' }, { language: 'fcnim', path: '../../outside.json' }],
      themes: [{ label: 'Fixture Night', uiTheme: 'vs-dark', path: './themes/night.json' }],
    },
  }));
  // Its icon (a 1x1 PNG), shown in the Extensions view from its own folder.
  writeFileSync(join(extDir, 'icon.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64'));
  // Real, but outside the extension's folder: must be refused.
  writeFileSync(join(home, '.sunday-ide', 'extensions', 'outside.json'), JSON.stringify({ Leak: { prefix: 'fcleak', body: 'leaked' } }));
  writeFileSync(join(extDir, 'language-configuration.json'), '{\n  // JSONC, as extensions write it\n  "comments": { "lineComment": "#", "blockComment": ["#[", "]#"] },\n  "brackets": [["(", ")"]],\n  "autoClosingPairs": [["(", ")"], { "open": "\\"", "close": "\\"", "notIn": ["string"] }],\n}\n');
  writeFileSync(join(extDir, 'syntaxes', 'fcnim.tmLanguage.json'), JSON.stringify({
    scopeName: 'source.fcnim',
    patterns: [
      { begin: '#\\[', end: '\\]#', name: 'comment.block.fcnim' },
      { match: '#.*$', name: 'comment.line.number-sign.fcnim' },
      { match: '\\b(proc|if|else|return)\\b', name: 'keyword.control.fcnim' },
      { begin: '"', end: '"', name: 'string.quoted.double.fcnim' },
    ],
  }));
  writeFileSync(join(extDir, 'snippets', 'fcnim.json'), JSON.stringify({
    Procedure: { prefix: 'fcproc', body: ['proc ${1:name}() =', '  ${0:discard}'], description: 'A procedure' },
    Echo: { prefix: 'fcecho', body: 'echo "$1"' },
  }));
  writeFileSync(join(extDir, 'themes', 'night.json'), JSON.stringify({
    name: 'Fixture Night', type: 'dark',
    colors: { 'editor.background': '#123456', 'editor.foreground': '#d0d0d0', 'button.background': '#ff8800' },
    tokenColors: [
      { scope: 'keyword', settings: { foreground: '#ff5f87' } },
      { scope: 'string', settings: { foreground: '#87d75f' } },
      { scope: 'comment', settings: { foreground: '#808080', fontStyle: 'italic' } },
    ],
  }));
  writeFileSync(join(ws, 'hello.fcn'), 'proc greet() = return "hi" # done\nfcvalue = 1\n');
  writeFileSync(join(ws, 'Dockerfile'), 'FROM node:20\nRUN echo hi\n');
}
// Second Brain notes for the Memory search check, in the isolated home.
{
  const { MemoryStore } = await import('@sunday/skills');
  const notes = new MemoryStore({ homeDir: home });
  await notes.save({ text: 'We deploy with Docker Compose on the staging box before every release.', project: 'global', tags: ['decision'], source: 'manual' });
  await notes.save({ text: 'I prefer tabs over spaces.', project: 'global', tags: ['preference'], source: 'manual' });
}
// Built-in language servers: main.ts imports a file that is never opened
// (only tsserver's project view resolves it) and has one real type error.
writeFileSync(join(ws, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: false, noEmit: true }, include: ['src'] }));
writeFileSync(join(ws, 'src', 'util.ts'), "export function greet(name: string): string {\n  return 'hi ' + name;\n}\n");
writeFileSync(join(ws, 'src', 'main.ts'), "import { greet } from './util';\nconst n: number = greet('x');\nexport { n };\n");
// Editing features (rename, references, quick fix, signature help, format):
// other.ts is never opened, so a rename must load it and leave it unsaved.
writeFileSync(join(ws, 'src', 'lib.ts'), "export function shout(word: string, times: number): string {\n  return word.toUpperCase().repeat(times);\n}\n");
writeFileSync(
  join(ws, 'src', 'use.ts'),
  "import { shout } from './lib';\nexport const loud = shout('hey', 2);\nconsol.log(loud);\nconst  spaced={a:1};\nexport { spaced };\n",
);
writeFileSync(join(ws, 'src', 'other.ts'), "import { shout } from './lib';\nexport const quiet = shout('x', 1);\n");
// The project's Prettier settings (Prettier formats src/*.ts): single quotes.
writeFileSync(join(ws, 'src', '.prettierrc'), '{ "singleQuote": true }\n');
writeFileSync(join(ws, 'main.go'), 'package main\n\nfunc main() {}\n');
writeFileSync(join(ws, 'site.css'), 'body {\n  margin: 0;\n}\n.card {\n  color red;\n}\n');
// Vue and Svelte components with a type error in their script (built-in servers, vendor/lang-servers).
writeFileSync(join(ws, 'Widget.vue'), "<script setup lang=\"ts\">\nconst count: number = 'x'\nconst name = 'Sunday'\n</script>\n<template>\n  <div>{{ name }} {{ count }}</div>\n</template>\n");
writeFileSync(join(ws, 'Counter.svelte'), "<script lang=\"ts\">\n  let count: number = 'x';\n  const label = 'Sunday';\n</script>\n<button onclick={() => count++}>{label} {count}</button>\n");
writeFileSync(join(ws, 'calc.py'), 'def add(a: int, b: int) -> int:\n    return a + b\n\nlabel: str = add(1, 2)\n');
writeFileSync(join(ws, 'debug_me.py'), "def add(a, b):\n    total = a + b\n    return total\n\nprint('FC_PY_' + str(add(40, 2)))\n");
writeFileSync(
  join(ws, 'calc.js'),
  "function double(n) {\n  const twice = n * 2;\n  return twice;\n}\nconst total = double(21);\nconsole.log('FC_DEBUG_' + total);\n",
);
// Tasks: the default build task runs the real TypeScript compiler (by
// absolute path, so it works with --no-node-on-path too) with $tsc.
mkdirSync(join(ws, '.vscode'));
// Notebooks: two code cells (the first with a saved output and metadata
// Sunday does not use) and a Markdown cell, as Jupyter writes them.
writeFileSync(
  join(ws, 'analysis.ipynb'),
  JSON.stringify(
    {
      cells: [
        { cell_type: 'markdown', id: 'md000001', metadata: {}, source: ['# Sales analysis\n', 'Totals by **month**.'] },
        {
          cell_type: 'code', execution_count: 3, id: 'code0001', metadata: { tags: ['keep-me'] },
          outputs: [{ name: 'stdout', output_type: 'stream', text: ['saved output line\n'] }],
          source: ['total = 40\n', 'print("saved output line")'],
        },
        { cell_type: 'code', execution_count: null, id: 'code0002', metadata: {}, outputs: [], source: ['total + 2'] },
      ],
      metadata: { fc_custom: 'kept', kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' }, language_info: { name: 'python' } },
      nbformat: 4,
      nbformat_minor: 5,
    },
    null,
    1,
  ) + '\n',
);
// Debugging: a JSONC launch.json (comment + trailing comma, like VS Code's).
writeFileSync(join(ws, 'launch-target.js'), "console.log('FC_LAUNCH_' + process.argv.slice(2).join(','));\n");
writeFileSync(
  join(ws, '.vscode', 'launch.json'),
  `{
  // Sunday reads launch.json like VS Code
  "version": "0.2.0",
  "configurations": [
    { "type": "node", "request": "launch", "name": "Launch target", "program": "\${workspaceFolder}/launch-target.js", "args": ["--fc"], },
  ],
}
`,
);
writeFileSync(
  join(ws, '.vscode', 'tasks.json'),
  `// Sunday reads JSONC, like VS Code
{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "Typecheck",
      "type": "shell",
      "command": ${JSON.stringify(`"${process.execPath}" "${createRequire(import.meta.url).resolve('typescript/bin/tsc')}" -p . --pretty false`)},
      "problemMatcher": "$tsc",
      "group": { "kind": "build", "isDefault": true },
    },
    {
      // A watcher: a round with a problem, then a clean round once go.txt exists.
      "label": "Watch",
      "type": "shell",
      "command": ${JSON.stringify(`"${process.execPath}" fc-watch.js`)},
      "isBackground": true,
      "problemMatcher": {
        "owner": "fc",
        "pattern": { "regexp": "^(\\\\S+):(\\\\d+) (.*)$", "file": 1, "line": 2, "message": 3 },
        "background": { "activeBegins": true, "beginsPattern": "^BEGIN", "endsPattern": "^END" },
      },
    },
    {
      "label": "Serve",
      "type": "shell",
      "command": ${JSON.stringify(`"${process.execPath}" -e "console.log('FC_SERVE_RAN')"`)},
      "dependsOn": ["Watch"],
    },
    {
      // A passing test task: earns the Test pilot badge.
      "label": "Unit tests",
      "type": "shell",
      "command": ${JSON.stringify(`"${process.execPath}" -e "console.log('FC_TESTS_PASS')"`)},
      "group": "test",
    },
  ],
}
`,
);
writeFileSync(join(ws, 'watched.txt'), 'watched by the Watch task\n');
writeFileSync(
  join(ws, 'fc-watch.js'),
  "const fs = require('fs');\nconsole.log('BEGIN');\nsetTimeout(() => { console.log('watched.txt:1 FC_WATCH_PROBLEM'); console.log('END'); }, 300);\n" +
    "const t = setInterval(() => { if (fs.existsSync('go.txt')) { clearInterval(t); console.log('BEGIN'); console.log('END'); } }, 150);\n" +
    'setInterval(() => {}, 1000);\n',
);
// Search: a git-ignored file holds the token too and must not be listed.
// Watcher: notes.md is changed on disk while open.
writeFileSync(join(ws, '.gitignore'), 'secret-notes.txt\n');
writeFileSync(join(ws, 'secret-notes.txt'), `${TOKEN}\n`);
writeFileSync(join(ws, 'notes.md'), 'first version\n');
// Search options and Replace: a word only these files hold.
mkdirSync(join(ws, 'rep'), { recursive: true });
writeFileSync(join(ws, 'rep', 'one.txt'), 'zebrafish Zebrafish zebrafishes\n');
writeFileSync(join(ws, 'rep', 'two.md'), 'zebrafish\n');
writeFileSync(join(ws, 'rep', 'open.txt'), 'a zebrafish is open\n');
writeFileSync(join(ws, 'open-me.txt'), 'opened through File > Open File\n');
// Late reveal: the line is asked for before the file is open.
writeFileSync(join(ws, 'late-reveal.txt'), 'one\ntwo\nthree LATE_LINE\nfour\nfive\n');
// Run File: a C program (compiled), a Python program that reads input.
writeFileSync(join(ws, 'hello_run.c'), '#include <stdio.h>\nint main(void) { printf("HELLO_FROM_C %d\\n", 3 + 4); return 0; }\n');
writeFileSync(join(ws, 'ask.py'), 'n = input("number? ")\nprint("GOT", int(n) * 2)\n');
// Go Live: a page served on 127.0.0.1 and reloaded on save.
const LIVE_PAGE_V1 = '<!doctype html>\n<html><head><title>Live Check</title></head><body><h1>LIVE_V1</h1></body></html>\n';
writeFileSync(join(ws, 'live.html'), LIVE_PAGE_V1);
// Run Dev Server: a web project whose dev script starts a server. A stand-in
// dev server (plain Node) prints a Vite-style URL, so no packages are needed;
// the empty node_modules tells Sunday that nothing needs installing first.
const DEVWEB = join(ws, 'devweb');
mkdirSync(join(DEVWEB, 'node_modules'), { recursive: true });
writeFileSync(join(DEVWEB, 'package.json'), JSON.stringify({ name: 'fc-devweb', private: true, scripts: { dev: 'node dev-server.mjs' }, devDependencies: { vite: '*' } }, null, 2) + '\n');
writeFileSync(join(DEVWEB, 'index.html'), '<!doctype html>\n<html><head><title>Dev Check</title></head><body><div id="root"></div></body></html>\n');
writeFileSync(join(DEVWEB, 'dev-server.mjs'), [
  "import http from 'node:http';",
  "const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><title>Dev Check</title><h1>DEV_SERVER_OK</h1>'); });",
  "server.listen(0, '127.0.0.1', () => { console.log('  ready'); console.log('  Local:   http://127.0.0.1:' + server.address().port + '/'); });",
  '// Never outlive the check.',
  'setTimeout(() => process.exit(0), 120000);',
  '',
].join('\n'));
writeFileSync(join(ws, 'CLAUDE.md'), '# Project rules\n\n- Prefer small functions.\n');
// Committed with the fixture, for the git blame checks (8b).
writeFileSync(join(ws, 'blame_me.txt'), 'blamed line one\nblamed line two\n');
// pytest tests for the Testing view (8e): two pass, one fails.
writeFileSync(join(ws, 'test_shop.py'), [
  'def total(prices):',
  '    return sum(prices)',
  '',
  'def test_total():',
  '    assert total([1, 2]) == 3',
  '',
  'def test_empty():',
  '    assert total([]) == 0',
  '',
  'def test_discount_on_purpose():',
  '    assert total([10]) == 9',
  '',
].join('\n'));
// A file with merge conflict markers, as git leaves them, for the checks in 8d.
writeFileSync(join(ws, 'conflict_me.txt'), 'before\n<<<<<<< HEAD\nours line\n=======\ntheirs line\n>>>>>>> feature\nafter\n');
const git = (...args) =>
  execFileSync('git', ['-c', 'user.name=feature-check', '-c', 'user.email=fc@example.invalid', ...args], {
    cwd: ws,
    stdio: 'pipe',
  }).toString();
git('init', '-q', '-b', 'main');
// The IDE runs with an isolated home (no global git identity), so the
// fixture repo carries its own, like a real user's ~/.gitconfig would.
git('config', 'user.name', 'feature-check');
git('config', 'user.email', 'fc@example.invalid');
git('add', '-A');
git('commit', '-q', '-m', 'fixture');
// A file with its own history for the Timeline checks (8c): added, edited, renamed.
writeFileSync(join(ws, 'tl_old.txt'), 'first version\n');
git('add', 'tl_old.txt');
git('commit', '-q', '-m', 'Start the timeline file');
writeFileSync(join(ws, 'tl_old.txt'), 'second version\n');
git('commit', '-q', '-am', 'Edit the timeline file');
git('mv', 'tl_old.txt', 'timeline_me.txt');
git('commit', '-q', '-m', 'Rename to timeline_me.txt');

// ---------------------------------------------------------------- launch
// The electron package exports its binary path (Electron.app on macOS).
const pkgIdx = process.argv.indexOf('--packaged');
// Absolute, because the app is spawned with a different working directory.
const packaged = pkgIdx > 0 && process.argv[pkgIdx + 1] ? resolve(process.argv[pkgIdx + 1]) : null;
if (pkgIdx > 0 && (!packaged || !existsSync(packaged))) {
  console.error(`--packaged needs the path to an existing app binary, got: ${packaged}`);
  process.exit(2);
}
const exe = packaged ?? createRequire(join(IDE, 'package.json'))('electron');
if (!existsSync(exe)) {
  console.error(`Electron binary missing at ${exe}. Run: node node_modules/electron/install.js (in packages/sunday-ide)`);
  process.exit(2);
}
if (!packaged && (!existsSync(join(IDE, 'dist', 'index.html')) || !existsSync(join(IDE, 'dist-electron', 'main.cjs')))) {
  console.error('Build output missing. Run: pnpm --filter sunday-ide build');
  process.exit(2);
}
// The app runs with its own home folders (below), which would also hide the
// Python packages installed with "pip install --user" (debugpy, for one).
// Keep the machine's real per-user Python folder, as a real user has it.
const pythonUserBase = (() => {
  if (process.env.PYTHONUSERBASE) return process.env.PYTHONUSERBASE;
  for (const exe of process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python']) {
    try {
      return execFileSync(exe, ['-m', 'site', '--user-base'], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch { /* not this one */ }
  }
  return undefined;
})();
const env = {
  ...process.env,
  ...(pythonUserBase ? { PYTHONUSERBASE: pythonUserBase } : {}),
  HOME: home,
  USERPROFILE: home,
  APPDATA: join(home, 'AppData', 'Roaming'),
  LOCALAPPDATA: join(home, 'AppData', 'Local'),
  XDG_CONFIG_HOME: join(home, '.config'),
  // Scripted answers for native dialogs (Open File, Save As, unsaved changes on close).
  SUNDAY_TEST_DIALOGS: JSON.stringify({
    openFiles: [[join(ws, 'open-me.txt')], [join(ws, 'late-reveal.txt')]],
    saveFile: [join(ws, 'saved-as.txt')],
    unsaved: ['cancel', 'save'],
    // Prettier running a project's config script, then ESLint running the
    // project's own ESLint, Stylelint, then Tailwind CSS: each declined once, then allowed (5a-3, 5a-4, 5a-5, 5g).
    // Replace All: cancelled once, then done; saving over a changed file: Compare, then Overwrite.
    ask: [...(SMOKE ? [] : ['Cancel', 'Allow', 'Cancel', 'Allow', 'Cancel', 'Allow', 'Cancel', 'Allow']), 'Cancel', 'Replace', 'Compare', 'Overwrite'],
  }),
};
if (NO_NODE) {
  const sep = process.platform === 'win32' ? ';' : ':';
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const names = process.platform === 'win32' ? ['node.exe', 'node.cmd'] : ['node'];
  env[pathKey] = (env[pathKey] ?? '').split(sep).filter((d) => d && !names.some((n) => existsSync(join(d.replace(/^"|"$/g, ''), n)))).join(sep);
  console.log('Launching with no node on PATH');
}
// A language server on PATH: a stand-in `gopls` (fake-language-server.cjs)
// proves Sunday finds a server on PATH and starts it. On Windows it is a
// .cmd shim, like the ones npm installs, so the cmd.exe route is used too.
{
  const sep = process.platform === 'win32' ? ';' : ':';
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const fakeBin = join(home, 'fake-bin');
  mkdirSync(fakeBin, { recursive: true });
  const fakeLs = join(IDE, 'scripts', 'fake-language-server.cjs');
  if (process.platform === 'win32') {
    writeFileSync(join(fakeBin, 'gopls.cmd'), `@"${process.execPath}" "${fakeLs}" %*\r\n`);
  } else {
    writeFileSync(join(fakeBin, 'gopls'), `#!/bin/sh\nexec "${process.execPath}" "${fakeLs}" "$@"\n`);
    chmodSync(join(fakeBin, 'gopls'), 0o755);
  }
  env[pathKey] = fakeBin + sep + (env[pathKey] ?? '');
  // What the stand-in was told: one JSON line per initialize and opened file.
  env.SUNDAY_FAKE_LS_LOG = fakeLsLog;
}
// The agent talks to a scripted stand-in for the Sunday AI gateway on
// 127.0.0.1 (fake-model-gateway.mjs) with a made-up local token, so a full
// agent turn runs with no real model or account. Real provider keys from the
// shell are removed so nothing leaves this machine.
const gatewayPortFile = join(home, 'fake-gateway.port');
const gatewayLog = join(home, 'fake-gateway.log');
const gateway = spawn(process.execPath, [join(IDE, 'scripts', 'fake-model-gateway.mjs'), gatewayPortFile, gatewayLog], { stdio: 'ignore' });
process.on('exit', () => gateway.kill());
for (let i = 0; i < 100 && !existsSync(gatewayPortFile); i++) await sleep(50);
const gatewayPort = existsSync(gatewayPortFile) ? readFileSync(gatewayPortFile, 'utf8').trim() : '';
for (const k of ['OPENROUTER_API_KEY', 'GEMINI_API_KEY', 'GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OLLAMA_BASE_URL']) delete env[k];
env.SUNDAY_API_URL = `http://127.0.0.1:${gatewayPort}`;
// Keys saved in Settings > AI models reach the scripted gateway, never the real services.
env.OPENROUTER_BASE_URL = `http://127.0.0.1:${gatewayPort}/openrouter`;
env.GEMINI_BASE_URL = `http://127.0.0.1:${gatewayPort}/gemini`;
env.SUNDAY_API_TOKEN = 'fc-local-test-token';
// Weekly leagues (E.4) talk to the real hosted gateway (packages/hosted-gateway),
// started here on 127.0.0.1 with its own data folder and a session secret made
// for this run. The League checks sign in by writing the session it would issue.
const hostedCli = join(IDE, '..', 'hosted-gateway', 'dist', 'cli.js');
const hostedData = join(home, 'hosted-gateway');
const hostedAudit = join(home, 'hosted-audit.log');
const hostedSecret = randomBytes(32).toString('hex');
let hostedUrl = '';
if (!SMOKE && existsSync(hostedCli)) {
  mkdirSync(hostedData, { recursive: true });
  copyFileSync(join(IDE, '..', 'hosted-gateway', 'data', 'plans.json'), join(hostedData, 'plans.json'));
  const hostedPort = await freePort();
  const henv = { ...process.env, SUNDAY_HOSTED_KEYS: 'fc:fc-local-key', SUNDAY_SESSION_SECRET: hostedSecret, SUNDAY_HOSTED_DATA_DIR: hostedData, SUNDAY_HOSTED_AUDIT_LOG: hostedAudit };
  for (const k of ['OPENROUTER_API_KEY', 'GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'SUNDAY_ADMIN_KEY']) delete henv[k];
  const hosted = spawn(process.execPath, [hostedCli, '--port', String(hostedPort), '--host', '127.0.0.1'], { env: henv, stdio: ['ignore', 'pipe', 'pipe'] });
  process.on('exit', () => hosted.kill());
  let hostedOut = '';
  hosted.stdout.on('data', (d) => { hostedOut += d; });
  hosted.stderr.on('data', (d) => { hostedOut += d; });
  for (let i = 0; i < 200 && !hostedOut.includes('listening on'); i++) await sleep(50);
  if (hostedOut.includes('listening on')) {
    hostedUrl = `http://127.0.0.1:${hostedPort}`;
    env.SUNDAY_GATEWAY_URL = hostedUrl;
  } else {
    console.log(`hosted gateway did not start: ${hostedOut.slice(0, 300)}`);
  }
}
/** A session token as the hosted gateway issues it (HS256, this run's secret). */
const mintSession = (sub) => {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const h = b({ alg: 'HS256', typ: 'JWT' });
  const p = b({ sub, iat: now, exp: now + 7200 });
  return `${h}.${p}.${createHmac('sha256', hostedSecret).update(`${h}.${p}`, 'utf8').digest('base64url')}`;
};
// Chromium crashes at startup (0x80000003) if these folders do not exist yet.
for (const d of [env.APPDATA, env.LOCALAPPDATA, env.XDG_CONFIG_HOME]) mkdirSync(d, { recursive: true });
// A packaged app carries its own code, so it takes no app-folder argument.
// Keep drawing when another window covers this one: Windows otherwise reports
// a covered window as hidden, Chromium stops drawing frames, and widgets that
// appear on the next frame (signature help, hovers) never show. Checks only.
const drawWhenCovered = ['--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows'];
// Voice input: a sentence spoken by Windows' own text-to-speech becomes the
// app's microphone (Chromium's fake capture device plays the file once per
// recording). Elsewhere, and with --smoke, the voice checks are skipped.
const VOICE_SENTENCE = 'Add a contact form to my portfolio site, then run the tests.';
let voiceWav = null;
if (!SMOKE && process.platform === 'win32') {
  const wav = join(home, 'voice-sentence.wav');
  const ps = [
    'Add-Type -AssemblyName System.Speech',
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    '$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)',
    `$s.SetOutputToWaveFile('${wav.replace(/'/g, "''")}', $f)`,
    `$s.Speak('${VOICE_SENTENCE}')`,
    '$s.Dispose()',
  ].join('; ');
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 60000, windowsHide: true });
    if (existsSync(wav) && statSync(wav).size > 16000) voiceWav = wav;
  } catch { /* no voice installed: the voice checks say so */ }
}
const voiceArgs = voiceWav ? ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${voiceWav}%noloop`] : [];
// macOS: the key checks save a test key, and safeStorage keeps its secret in
// the Keychain. A CI runner has no usable keychain ("Keychain Not Found"
// waits for an answer), so the checks use Chromium's in-memory mock keychain,
// as Electron's own tests do. The app itself is unchanged.
const keychainArgs = process.platform === 'darwin' ? ['--use-mock-keychain'] : [];
const appArgs = packaged
  ? [`--inspect=${MAIN_PORT}`, `--remote-debugging-port=${RENDERER_PORT}`, ...drawWhenCovered, ...voiceArgs, ...keychainArgs]
  : [`--inspect=${MAIN_PORT}`, '.', `--remote-debugging-port=${RENDERER_PORT}`, ...drawWhenCovered, ...voiceArgs, ...keychainArgs];
if (packaged) console.log(`Checking packaged app: ${packaged}`);
const app = spawn(exe, appArgs, {
  cwd: packaged ? dirname(exe) : IDE,
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
});
// Keep the app's own output: shown when a check fails.
let appLog = '';
for (const st of [app.stdout, app.stderr]) st.on('data', (d) => { appLog = (appLog + d).slice(-4000); });
const launchedAt = Date.now();
app.on('exit', (code, signal) => { appLog += `\n[app exited after ${Date.now() - launchedAt} ms: code ${code}, signal ${signal}]`; });

// ---------------------------------------------------------------- tiny CDP client
// Whether a Python with pytest is on PATH, asked once (the Testing checks need it).
let pytestFound;
function pytestOnPath() {
  pytestFound ??= (process.platform === 'win32' ? ['python'] : ['python3', 'python']).some((exe) => {
    try { execFileSync(exe, ['-m', 'pytest', '--version'], { stdio: 'ignore', timeout: 30000, env }); return true; } catch { return false; }
  });
  return pytestFound;
}

async function connect(url) {
  const sock = new WebSocket(url);
  await new Promise((res, rej) => {
    sock.addEventListener('open', res);
    sock.addEventListener('error', rej);
  });
  let id = 0;
  const pending = new Map();
  const listeners = [];
  sock.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method) listeners.forEach((l) => l(msg));
  });
  const send = (method, params = {}) =>
    new Promise((res) => {
      const i = ++id;
      pending.set(i, res);
      sock.send(JSON.stringify({ id: i, method, params }));
    });
  return { send, on: (fn) => listeners.push(fn), close: () => sock.close() };
}

async function findTarget(port, pick) {
  let last = 'no response';
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const t = list.find(pick);
      if (t) return t;
      last = `no matching target in ${list.length}`;
    } catch (e) {
      last = String(e?.cause?.code ?? e?.message ?? e); // usually: not up yet
    }
    await sleep(250);
  }
  throw new Error(`no debug target on port ${port} (${last})`);
}

let page;
let main;
const consoleErrors = [];
const lspWarnings = [];

async function evaluate(expression) {
  // A renderer blocked by a modal (alert/confirm) never answers: fail loudly
  // instead of hanging the whole run.
  let timer;
  const r = await Promise.race([
    page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }),
    new Promise((_, rej) => (timer = setTimeout(() => rej(new Error('renderer did not answer in 20 s: ' + expression.slice(0, 80))), 20000))),
  ]).finally(() => clearTimeout(timer));
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'evaluate failed');
  return r.result?.result?.value;
}
async function waitFor(expression, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      if (await evaluate(expression)) return true;
    } catch {
      /* keep polling */
    }
    await sleep(150);
  }
  return false;
}
async function key(keyName, code, vk, modifiers = 0, text) {
  const base = { key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
  await page.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text } : {}) });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}
const CTRL = process.platform === 'darwin' ? 4 : 2;
async function clickAt(selector) {
  const box = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const point = () => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 20) }; };
    let p = point(); const hit = document.elementFromPoint(p.x, p.y);
    // Scroll only when the element is not under its own click point (e.g. below a long panel):
    // scrolling an element that is already visible can shift the whole layout.
    if (!hit || !(hit === el || el.contains(hit))) { el.scrollIntoView({ block: 'nearest' }); p = point(); }
    return p; })()`);
  if (!box) return false;
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
  }
  return true;
}
/** Lines of the visible editor that carry an error squiggle. */
/** Screen point of `word` inside the editor line whose text includes `lineText`. */
// A file opened for the first time is drawn once it has been read (the editor
// shows no file meanwhile), so wait up to 5 s for the line to be drawn.
const wordPoint = async (lineText, word) => {
  for (let i = 0; i < 25; i++) {
    const p = await wordPointNow(lineText, word);
    if (p) return p;
    await sleep(200);
  }
  return null;
};
const wordPointNow = (lineText, word) =>
  evaluate(`(() => {
    // Monaco draws spaces as non-breaking spaces: compare with plain ones.
    const line = [...document.querySelectorAll('.monaco-editor .view-line')].find((l) => (l.textContent || '').replace(/\u00a0/g, ' ').includes(${JSON.stringify(lineText)}));
    if (!line) return null;
    const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const i = n.textContent.indexOf(${JSON.stringify(word)});
      if (i < 0) continue;
      const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + ${word.length});
      const b = r.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    }
    return null; })()`);
const SUGGEST_ROWS = `[...document.querySelectorAll('.monaco-editor .suggest-widget .monaco-list-row')]`;
const errorLines = () =>
  evaluate(`new Set([...document.querySelectorAll('.monaco-editor .squiggly-error')].map((e) => Math.round(e.getBoundingClientRect().top))).size`);
/**
 * Hover the first error squiggle with the mouse, as a user would, and wait
 * for Monaco's hover to show `text`. Retries while servers are still busy.
 */
async function hoverErrorUntil(text, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    const box = await evaluate(`(() => { const el = document.querySelector('.monaco-editor .squiggly-error');
      if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + Math.min(r.width / 2, 30), y: r.y + r.height / 2 }; })()`);
    if (box) {
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
      await sleep(150);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
      await sleep(1200);
      last = (await evaluate(`[...document.querySelectorAll('.monaco-hover')].map((h) => h.textContent || '').join(' | ')`)) || '';
      if (last.includes(text)) return { ok: true, last };
    }
    await sleep(700);
  }
  const squiggles = await evaluate(`document.querySelectorAll('.monaco-editor .squiggly-error').length`);
  const view = await evaluate(`document.visibilityState + (document.hasFocus() ? ', focused' : ', not focused')`);
  return { ok: false, last: `${squiggles} squiggles; window ${view}; hover: ${last.slice(0, 160)}` };
}
const clickText = (selector, text) =>
  evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
    .find((e) => (e.textContent || '').trim().includes(${JSON.stringify(text)})); if (el) el.click(); return !!el; })()`);
const clickRail = (title) =>
  evaluate(`(() => { const b = [...document.querySelectorAll('.sunday-rail-btn')].find((x) => x.getAttribute('title') === ${JSON.stringify(title)});
    if (b) b.click(); return !!b; })()`);

// ---------------------------------------------------------------- run
let exitCode = 1;
try {
  // Set when the rank's second test run (8e) passed: 12c then expects its points.
  let rankRunDone = false;
  const mainTarget = await findTarget(MAIN_PORT, () => true);
  main = await connect(mainTarget.webSocketDebuggerUrl);
  const pageTarget = await findTarget(RENDERER_PORT, (t) => t.type === 'page');
  page = await connect(pageTarget.webSocketDebuggerUrl);
  page.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') consoleErrors.push(m.params.exceptionDetails?.exception?.description ?? 'exception');
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      consoleErrors.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
    // Language-server problems are warnings, not errors: keep them for the report.
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'warning' || m.params.type === 'info')) {
      const text = m.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
      if (text.startsWith('[lsp]')) lspWarnings.push(text);
    }
  });
  await page.send('Runtime.enable');

  // Test seam: the native folder dialog returns the temp workspace.
  const seam = await main.send('Runtime.evaluate', {
    expression: `(() => { const { dialog } = process.mainModule.require('electron');
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(ws)}] }); return true; })()`,
    returnByValue: true,
  });
  if (seam.result?.result?.value !== true) throw new Error('could not install the open-folder test seam');

  // The window may sit behind other windows while the checks run. Windows then
  // reports it hidden and Chromium stops drawing frames, so markers that do
  // arrive never become squiggles. Keep it drawing, for the checks only.
  const drawing = await main.send('Runtime.evaluate', {
    expression: `(() => { const { BrowserWindow } = process.mainModule.require('electron');
      const wins = BrowserWindow.getAllWindows(); for (const w of wins) w.webContents.setBackgroundThrottling(false);
      return wins.length; })()`,
    returnByValue: true,
  });
  if (!(drawing.result?.result?.value > 0)) throw new Error('could not keep the app window drawing');
  // A long unattended run outlasts the display's sleep timer. With the display
  // off no frames are drawn: typed text and parameter hints never arrive, and
  // screenshots time out. Keep the display on while the checks run, as a video
  // player does; it ends with the app.
  const awake = await main.send('Runtime.evaluate', {
    expression: `(() => { const { powerSaveBlocker } = process.mainModule.require('electron');
      const id = powerSaveBlocker.start('prevent-display-sleep'); return powerSaveBlocker.isStarted(id); })()`,
    returnByValue: true,
  });
  if (awake.result?.result?.value !== true) console.log('NOTE  could not keep the display awake; checks may fail if it sleeps');
  // Likewise, the page must behave as the focused window: a user pressing F2
  // or Ctrl+Shift+Space is typing into it. Without this, using another app
  // while the checks run leaves the rename box unfocused and parameter hints
  // closed. Checks only; the app itself is unchanged.
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });

  // 1. App shell
  record('app shell renders', await waitFor(`!!document.querySelector('.sunday-app') && !!document.querySelector('.sunday-statusbar')`, 20000));
  await sleep(1500);
  await snap('01-welcome');
  record(
    'the welcome screen offers each action once, with no encoding shown before a file is open',
    await waitFor(`(() => {
      const shown = (e) => e.getBoundingClientRect().width > 0;
      const open = [...document.querySelectorAll('button')].filter((b) => shown(b) && (b.textContent || '').trim() === 'Open Folder');
      const sb = [...document.querySelectorAll('.sunday-statusbar .sb-item')].map((e) => (e.textContent || '').trim());
      return open.length === 1 && !sb.includes('UTF-8') && !document.querySelector('.sunday-explorer-body .sunday-empty-state svg');
    })()`),
    await evaluate(`JSON.stringify({ open: [...document.querySelectorAll('button')].filter((b) => (b.textContent || '').trim() === 'Open Folder').length,
      sb: [...document.querySelectorAll('.sunday-statusbar .sb-item')].map((e) => (e.textContent || '').trim()) })`),
  );

  // 2. Open folder (Explorer)
  await clickText('button', 'Open Folder');
  record(
    'open folder shows the workspace tree',
    await waitFor(`(() => { const t = [...document.querySelectorAll('.sunday-tree-row')].map((r) => r.textContent || '');
      return t.some((x) => x.includes('src')) && t.some((x) => x.includes('README.md')); })()`),
  );

  // 2b. One app window, and still one a few seconds later (v2.0.0 opened
  // windows in a loop until the machine ran out of memory).
  await sleep(3000);
  const windowCount = async () => (await main.send('Runtime.evaluate', {
    expression: `process.mainModule.require('electron').BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length`,
    returnByValue: true,
  })).result?.result?.value;
  const windowsNow = await windowCount();
  await sleep(3000);
  const windowsLater = await windowCount();
  record('one app window, and no more appear', windowsNow === 1 && windowsLater === 1, `windows: ${windowsNow}, then ${windowsLater}`);

  // Everything from here to the agent check is skipped in --smoke mode.
  full: {
  if (SMOKE) break full;

  // 2c. Window hardening (audit item 2). The system browser is stubbed in the
  // main process, so nothing opens on the machine running the check.
  const mainEval = async (expression) => (await main.send('Runtime.evaluate', {
    expression, awaitPromise: true, returnByValue: true,
  })).result?.result?.value;
  record(
    'the IDE window runs sandboxed',
    await mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences().sandbox === true`),
  );
  await mainEval(`(() => { const { shell } = process.mainModule.require('electron');
    globalThis.__fcOpened = []; globalThis.__fcOpenExternal = shell.openExternal;
    shell.openExternal = async (u) => { globalThis.__fcOpened.push(u); }; return true; })()`);
  const popup = await evaluate(`window.open('https://example.com/fc-window-open', '_blank') === null`);
  await sleep(800);
  const openedAfterPopup = (await mainEval('globalThis.__fcOpened')) ?? [];
  record(
    'a web link from window.open goes to the system browser, not a new Sunday window',
    popup === true && (await windowCount()) === 1 && openedAfterPopup.includes('https://example.com/fc-window-open'),
    `window.open returned null: ${popup}, windows: ${await windowCount()}, opened: ${JSON.stringify(openedAfterPopup)}`,
  );
  await evaluate(`(() => { setTimeout(() => { location.href = 'https://example.com/fc-navigate'; }, 0); return true; })()`);
  await sleep(1200);
  const openedAfterNav = (await mainEval('globalThis.__fcOpened')) ?? [];
  const stillApp = await evaluate(`!!document.querySelector('.sunday-tree-row') && !location.href.startsWith('https://example.com')`).catch(() => false);
  record(
    'the window cannot be navigated away from Sunday; the link opens in the system browser',
    stillApp === true && openedAfterNav.includes('https://example.com/fc-navigate'),
    `still on Sunday: ${stillApp}, opened: ${JSON.stringify(openedAfterNav)}`,
  );
  await mainEval(`(() => { process.mainModule.require('electron').shell.openExternal = globalThis.__fcOpenExternal; return true; })()`);
  const lspGuard = await evaluate(`(async () => {
    const s = await window.sunday.settings.set({ lspServers: { fcfake: ['calc.exe'] } });
    const r = await window.sunday.lsp.startUser('fcfake', ${JSON.stringify(ws)});
    return { oldStart: typeof window.sunday.lsp.start, saved: !!(s.lspServers && s.lspServers.fcfake), ok: r.ok, error: r.error };
  })()`);
  record(
    'the window cannot save or start a language-server command of its own',
    lspGuard?.oldStart === 'undefined' && lspGuard.saved === false && lspGuard.ok === false && /settings\.json/.test(lspGuard.error ?? ''),
    JSON.stringify(lspGuard),
  );

  // 3. Open a file in the editor
  await clickText('.sunday-tree-row', 'src');
  await waitFor(`[...document.querySelectorAll('.sunday-tree-row')].some((r) => (r.textContent || '').includes('app.ts'))`);
  await clickText('.sunday-tree-row', 'app.ts');
  record(
    'clicking a file opens it in the editor',
    await waitFor(`(() => { const tab = [...document.querySelectorAll('.sunday-tab')].some((t) => (t.textContent || '').includes('app.ts'));
      const lines = document.querySelector('.monaco-editor .view-lines'); return tab && !!lines && lines.textContent.includes(${JSON.stringify(TOKEN)}); })()`, 12000),
  );

  // 4. Edit: real typing into Monaco marks the tab unsaved
  await clickAt('.monaco-editor .view-lines');
  await key('End', 'End', 35, CTRL);
  await page.send('Input.insertText', { text: `\n// ${EDIT}` });
  record('typing marks the file unsaved', await waitFor(`!!document.querySelector('.sunday-tab .dirty-dot')`));

  // 5. Save with Ctrl+S and check the file on disk
  await key('s', 'KeyS', 83, CTRL);
  const saved = await waitFor(`!document.querySelector('.sunday-tab .dirty-dot')`);
  const onDisk = readFileSync(join(ws, 'src', 'app.ts'), 'utf8');
  record('Ctrl+S saves to disk', saved && onDisk.includes(EDIT), saved ? (onDisk.includes(EDIT) ? '' : 'disk unchanged') : 'still marked unsaved');

  // 5a. VS Code's save settings: with Format On Save, Trim Trailing Whitespace
  // and Insert Final Newline on, Ctrl+S tidies the file as it saves it (JSON is
  // formatted by Sunday's built-in Prettier).
  if (!SMOKE) {
    const s0 = (await evaluate('window.sunday.settings.get()')) || {};
    await evaluate('window.sunday.settings.set({ autoSave: false, editorFormatOnSave: true, filesTrimTrailingWhitespace: true, filesInsertFinalNewline: true })');
    writeFileSync(join(ws, 'fmt.json'), '{"a":1,   "b":[1,2]}   ');
    await waitFor(`[...document.querySelectorAll('.sunday-tree-row')].some((r) => (r.textContent || '').trim() === 'fmt.json')`, 8000);
    await clickText('.sunday-tree-row', 'fmt.json');
    await waitFor(`((document.querySelector('.sunday-tab.active') || {}).textContent || '').includes('fmt.json')`, 8000);
    await sleep(1500); // the JSON server starts
    await clickAt('.monaco-editor .view-lines');
    await key('End', 'End', 35, CTRL);
    await page.send('Input.insertText', { text: ' ' });
    await key('s', 'KeyS', 83, CTRL);
    await waitFor(`!document.querySelector('.sunday-tab.active .dirty-dot')`, 6000);
    await sleep(800);
    const fmt = readFileSync(join(ws, 'fmt.json'), 'utf8').replace(/\r\n/g, '\n');
    await evaluate(`window.sunday.settings.set(${JSON.stringify({ autoSave: !!s0.autoSave, editorFormatOnSave: !!s0.editorFormatOnSave, filesTrimTrailingWhitespace: !!s0.filesTrimTrailingWhitespace, filesInsertFinalNewline: !!s0.filesInsertFinalNewline })})`);
    record('with the VS Code save settings on, Ctrl+S formats the file, trims trailing spaces and adds one final newline',
      fmt === '{ "a": 1, "b": [1, 2] }\n', JSON.stringify(fmt.slice(0, 80)));
  }

  // 5a-2. Python formatting with Ruff (built in): Shift+Alt+F formats, Format
  // on Save formats on Ctrl+S, and a file Ruff cannot parse is left alone with
  // Ruff's message next to the cursor. (Config discovery from pyproject.toml is
  // covered by electron/ruffFormat.live.test.ts on the same code path.)
  if (!SMOKE) {
    const PY_ALT = 1;
    const PY_SHIFT = 8;
    const viewText = `[...document.querySelectorAll('.monaco-editor .view-line')].map((l) => (l.textContent || '').replace(/\\u00a0/g, ' ')).join('\\n')`;
    const openRoot = async (name) => {
      await waitFor(`[...document.querySelectorAll('.sunday-tree-row')].some((r) => (r.textContent || '').trim() === ${JSON.stringify(name)})`, 8000);
      await clickText('.sunday-tree-row', name);
      await waitFor(`((document.querySelector('.sunday-tab.active') || {}).textContent || '').includes(${JSON.stringify(name)})`, 8000);
      await sleep(600);
      await clickAt('.monaco-editor .view-lines');
    };
    writeFileSync(join(ws, 'fmt_ruff.py'), "def  f( a,b ):\n  return {'x':a,'y':b}\n");
    await openRoot('fmt_ruff.py');
    await key('F', 'KeyF', 70, PY_SHIFT | PY_ALT);
    const pyFormatted = await waitFor(`${viewText}.includes('def f(a, b):') && ${viewText}.includes('    return {"x": a, "y": b}')`, 10000);
    record('Python: Shift+Alt+F formats the file with Ruff (built in)', pyFormatted, pyFormatted ? '' : String(await evaluate(viewText)).slice(0, 200));

    const s0 = (await evaluate('window.sunday.settings.get()')) || {};
    await evaluate('window.sunday.settings.set({ autoSave: false, editorFormatOnSave: true })');
    writeFileSync(join(ws, 'save_ruff.py'), 'items=[1,2,3]\nprint( items )\n');
    await openRoot('save_ruff.py');
    await key('End', 'End', 35, CTRL);
    await page.send('Input.insertText', { text: ' ' });
    await key('s', 'KeyS', 83, CTRL);
    await waitFor(`!document.querySelector('.sunday-tab.active .dirty-dot')`, 8000);
    await sleep(800);
    const savedPy = readFileSync(join(ws, 'save_ruff.py'), 'utf8').replace(/\r\n/g, '\n');
    await evaluate(`window.sunday.settings.set(${JSON.stringify({ autoSave: !!s0.autoSave, editorFormatOnSave: !!s0.editorFormatOnSave })})`);
    record('Python: with Format on save on, Ctrl+S formats the file with Ruff', savedPy === 'items = [1, 2, 3]\nprint(items)\n', JSON.stringify(savedPy));

    writeFileSync(join(ws, 'broken_ruff.py'), 'def f(:\n    pass\n');
    await openRoot('broken_ruff.py');
    await key('F', 'KeyF', 70, PY_SHIFT | PY_ALT);
    const msgShown = await waitFor(`((document.querySelector('.monaco-editor-overlaymessage') || {}).textContent || '').includes('Ruff could not format this file: Failed to parse')`, 10000);
    await snap('05a-ruff-parse-error');
    const untouched = String(await evaluate(viewText)).startsWith('def f(:');
    record("Python: a file Ruff cannot parse is left alone, with Ruff's message next to the cursor", msgShown && untouched,
      msgShown ? (untouched ? '' : 'the text changed') : String(await evaluate(`(document.querySelector('.monaco-editor-overlaymessage') || {}).textContent || 'no message'`)));
  }

  // 5a-3. Prettier (built in): Format Document and format-on-save for web
  // files, .prettierignore, the setting that hands files back to the language
  // servers, and the question before a project's Prettier config runs code.
  if (!SMOKE) {
    const P_ALT = 1;
    const P_SHIFT = 8;
    const viewText = `[...document.querySelectorAll('.monaco-editor .view-line')].map((l) => (l.textContent || '').replace(/\\u00a0/g, ' ')).join('\\n')`;
    // A row's text also holds its icon label ("CSS", "YML"): match the name.
    const openRow = async (name) => {
      await waitFor(`[...document.querySelectorAll('.sunday-tree-row .name')].some((n) => (n.textContent || '').trim() === ${JSON.stringify(name)})`, 8000);
      await clickText('.sunday-tree-row', name);
      await waitFor(`((document.querySelector('.sunday-tab.active') || {}).textContent || '').includes(${JSON.stringify(name)})`, 8000);
      await sleep(600);
      await clickAt('.monaco-editor .view-lines');
    };
    const formatNow = () => key('F', 'KeyF', 70, P_SHIFT | P_ALT);
    const overlay = `((document.querySelector('.monaco-editor-overlaymessage') || {}).textContent || '')`;

    // No colours: Monaco draws a colour swatch (an nbsp) before a colour value.
    writeFileSync(join(ws, 'fmt_p.css'), 'a{margin:0;padding:1px}\n');
    await openRow('fmt_p.css');
    await formatNow();
    const cssDone = await waitFor(`${viewText}.startsWith('a {\\n  margin: 0;\\n  padding: 1px;\\n}')`, 10000);
    const cssText = cssDone ? '' : String(await evaluate(viewText)).slice(0, 120);
    writeFileSync(join(ws, 'fmt_p.yaml'), 'list:   [1,2]\nname:    sunday\n');
    await openRow('fmt_p.yaml');
    await formatNow();
    const yamlDone = await waitFor(`${viewText}.startsWith('list: [1, 2]\\nname: sunday')`, 10000);
    record('Prettier (built in): Shift+Alt+F formats CSS and YAML', cssDone && yamlDone,
      cssDone && yamlDone ? '' : (cssDone ? '' : `CSS: ${JSON.stringify(cssText)} `) + (yamlDone ? '' : `YAML: ${JSON.stringify(String(await evaluate(viewText)).slice(0, 120))}`));

    const s0 = (await evaluate('window.sunday.settings.get()')) || {};
    await evaluate('window.sunday.settings.set({ autoSave: false, editorFormatOnSave: true })');
    writeFileSync(join(ws, 'save_p.js'), 'const x={a:1}\n');
    await openRow('save_p.js');
    await key('End', 'End', 35, CTRL);
    await page.send('Input.insertText', { text: ' ' });
    await key('s', 'KeyS', 83, CTRL);
    await waitFor(`!document.querySelector('.sunday-tab.active .dirty-dot')`, 8000);
    await sleep(800);
    const savedJs = readFileSync(join(ws, 'save_p.js'), 'utf8').replace(/\r\n/g, '\n');
    await evaluate(`window.sunday.settings.set(${JSON.stringify({ autoSave: !!s0.autoSave, editorFormatOnSave: !!s0.editorFormatOnSave })})`);
    record('Prettier: with Format on save on, Ctrl+S formats a JavaScript file', savedJs === 'const x = { a: 1 };\n', JSON.stringify(savedJs));

    // A file .prettierignore lists stays as it is (after a formatted one above shows Prettier runs).
    writeFileSync(join(ws, '.prettierignore'), 'ignored_p.js\n');
    writeFileSync(join(ws, 'ignored_p.js'), 'let  y=1\n');
    await openRow('ignored_p.js');
    await formatNow();
    await sleep(2500);
    const ignoredText = String(await evaluate(viewText));
    record('Prettier leaves a file listed in .prettierignore alone', ignoredText.startsWith('let  y=1'), JSON.stringify(ignoredText.slice(0, 60)));

    // Setting off: JSON goes back to the built-in JSON server, which puts each key on its own line.
    await evaluate('window.sunday.settings.set({ formatWithPrettier: false })');
    writeFileSync(join(ws, 'lsp_p.json'), '{"a":1}\n');
    await openRow('lsp_p.json');
    await sleep(1500); // the JSON server starts
    await formatNow();
    const byServer = await waitFor(`/^\\{\\n {2,4}"a": 1\\n\\}/.test(${viewText})`, 10000);
    await evaluate('window.sunday.settings.set({ formatWithPrettier: true })');
    record('with "Format with Prettier" off, Shift+Alt+F uses the language server instead', byServer, byServer ? '' : String(await evaluate(viewText)).slice(0, 80));

    // A project whose Prettier config is a script: Sunday asks first (scripted:
    // Cancel, then Allow), and the script only runs once allowed.
    mkdirSync(join(ws, 'pcode'), { recursive: true });
    writeFileSync(join(ws, 'pcode', '.prettierrc.cjs'),
      "require('fs').writeFileSync(require('path').join(__dirname, 'ran.txt'), 'yes');\nmodule.exports = { semi: false };\n");
    writeFileSync(join(ws, 'pcode', 'run_p.js'), 'let a=1\n');
    await waitFor(`[...document.querySelectorAll('.sunday-tree-row')].some((r) => (r.textContent || '').trim() === 'pcode')`, 8000);
    await clickText('.sunday-tree-row', 'pcode');
    await openRow('run_p.js');
    await formatNow();
    const declinedMsg = await waitFor(`${overlay}.includes("this project's Prettier config .prettierrc.cjs is a script, and running it was not allowed")`, 10000);
    const declinedText = String(await evaluate(viewText));
    const ranAfterDecline = existsSync(join(ws, 'pcode', 'ran.txt'));
    record("Prettier asks before running a project's config script; declining changes nothing and runs nothing",
      declinedMsg && declinedText.startsWith('let a=1') && !ranAfterDecline,
      !declinedMsg ? String(await evaluate(overlay)) || 'no message' : ranAfterDecline ? 'the config script ran' : JSON.stringify(declinedText.slice(0, 40)));
    await key('Escape', 'Escape', 27);
    await formatNow();
    const allowed = await waitFor(`${viewText}.startsWith('let a = 1') && !${viewText}.startsWith('let a = 1;')`, 10000);
    const ranOnceAllowed = existsSync(join(ws, 'pcode', 'ran.txt'));
    record("once allowed, Prettier formats with the project's script config", allowed && ranOnceAllowed,
      !allowed ? String(await evaluate(viewText)).slice(0, 60) : ranOnceAllowed ? '' : 'the config script did not run');
    await snap('05a-prettier-allowed');
  }

  // 5a-4. ESLint: the project's own ESLint and config (asked first, from the
  // status bar), its problems as squiggles, quick fix, Fix All, fix on save,
  // and the setting. The project's "eslint" is a stand-in package that loads
  // the repository's own ESLint, so a real ESLint runs a real config.
  if (!SMOKE) {
    const E_SHIFT = 8;
    const realEslint = createRequire(import.meta.url).resolve('eslint');
    const proj = join(ws, 'elint');
    mkdirSync(join(proj, 'node_modules', 'eslint'), { recursive: true });
    writeFileSync(join(proj, 'node_modules', 'eslint', 'package.json'), JSON.stringify({ name: 'eslint', version: '0.0.0-fc', main: 'index.js' }));
    writeFileSync(join(proj, 'node_modules', 'eslint', 'index.js'), `module.exports = require(${JSON.stringify(realEslint)});\n`);
    // The config leaves a marker when ESLint imports it: proof of when project code runs.
    writeFileSync(join(proj, 'eslint.config.mjs'),
      "import fs from 'node:fs';\nfs.writeFileSync(new URL('./ran.txt', import.meta.url), 'yes');\nexport default [{ files: ['**/*.js'], rules: { 'prefer-const': 'error' } }];\n");
    writeFileSync(join(proj, 'app_e.js'), 'let a = 1;\nconsole.log(a);\n');
    writeFileSync(join(proj, 'all_e.js'), 'let b = 1;\nlet c = 2;\nconsole.log(b, c);\n');
    writeFileSync(join(proj, 'save_e.js'), 'let d = 1;\nconsole.log(d);\n');
    const ranCfg = () => existsSync(join(proj, 'ran.txt'));
    const eText = `[...document.querySelectorAll('.monaco-editor .view-line')].map((l) => (l.textContent || '').replace(/\\u00a0/g, ' ')).join('\\n')`;
    const sbEslint = `((document.querySelector('.sunday-statusbar .sb-eslint') || {}).textContent || '')`;
    const openE = async (name) => {
      await waitFor(`[...document.querySelectorAll('.sunday-tree-row .name')].some((n) => (n.textContent || '').trim() === ${JSON.stringify(name)})`, 8000);
      await clickText('.sunday-tree-row .name', name);
      await waitFor(`((document.querySelector('.sunday-tab.active') || {}).textContent || '').includes(${JSON.stringify(name)})`, 8000);
      await sleep(600);
    };
    const runCommand = async (title) => {
      await key('P', 'KeyP', 80, CTRL | E_SHIFT);
      await waitFor(`document.activeElement === document.querySelector('.sunday-palette input')`, 5000);
      await page.send('Input.insertText', { text: title });
      await sleep(250);
      await key('Enter', 'Enter', 13, 0, '\r');
    };
    await waitFor(`[...document.querySelectorAll('.sunday-tree-row .name')].some((n) => (n.textContent || '').trim() === 'elint')`, 8000);
    await clickText('.sunday-tree-row .name', 'elint');
    await openE('app_e.js');

    // Before any permission: the status bar asks, and no project code runs.
    const asks = await waitFor(`${sbEslint} === 'ESLint: allow?'`, 15000);
    await sleep(500);
    record('ESLint: a project with its own ESLint shows "ESLint: allow?" and runs none of its code yet',
      asks && !ranCfg() && (await errorLines()) === 0,
      !asks ? `status bar: ${JSON.stringify(await evaluate(`[...document.querySelectorAll('.sunday-statusbar .sb-item')].map((e) => e.textContent).join(' | ')`))}` : ranCfg() ? 'the config ran before it was allowed' : `${await errorLines()} squiggled lines`);
    await snap('05a-eslint-ask');

    // Declined (scripted Cancel): still asking, still nothing run. Then allowed.
    await clickAt('.sunday-statusbar .sb-eslint');
    await sleep(1500);
    const stillAsks = String(await evaluate(sbEslint)) === 'ESLint: allow?';
    const ranAfterNo = ranCfg();
    await clickAt('.sunday-statusbar .sb-eslint');
    const shown = await hoverErrorUntil("'a' is never reassigned. Use 'const' instead.", 30000);
    record("ESLint: declining runs nothing; once allowed, the project's ESLint and config show its problems",
      stillAsks && !ranAfterNo && shown.ok && ranCfg() && /prefer-const/.test(shown.last),
      !stillAsks ? 'the status bar stopped asking after Cancel' : ranAfterNo ? 'the config ran after Cancel' : !ranCfg() ? 'the config never ran' : shown.last);
    const afterAllow = String(await evaluate(sbEslint));
    record('ESLint: once it runs, the status bar item goes away', afterAllow === '', JSON.stringify(afterAllow));
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });

    // Quick fix (Ctrl+.) on the problem: the rule's own fix.
    // Monaco draws each token in its own span: "a" is one on its own.
    const pt = await wordPoint('let a = 1', 'a');
    if (pt) for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    else console.log(`NOTE  no "a" on the let line; editor shows: ${String(await evaluate(eText)).slice(0, 80)}`);
    await key('.', 'Period', 190, CTRL);
    const E_FIX_ROW = `[...document.querySelectorAll('.action-widget .monaco-list-row')].find((r) => (r.textContent || '').includes('Fix this prefer-const problem'))`;
    const eFixListed = await waitFor(`!!(${E_FIX_ROW})`, 10000);
    const eFixList = String(await evaluate(`(document.querySelector('.action-widget') || {}).textContent || 'no quick-fix list'`)).slice(0, 200);
    if (eFixListed) {
      await evaluate(`(() => { const r = ${E_FIX_ROW}; if (r) r.setAttribute('data-fc-efix', '1'); })()`);
      await clickAt('[data-fc-efix]');
    }
    const eFixed = await waitFor(`${eText}.startsWith('const a = 1;')`, 8000);
    record("ESLint quick fix (Ctrl+.) applies the rule's fix", eFixListed && eFixed, !eFixListed ? eFixList : eFixed ? '' : String(await evaluate(eText)).slice(0, 60));
    await key('Escape', 'Escape', 27);
    await key('s', 'KeyS', 83, CTRL);

    // Fix All from the palette: every auto-fix, as one undoable edit.
    await openE('all_e.js');
    const twoShown = await waitFor(`new Set([...document.querySelectorAll('.monaco-editor .squiggly-error')].map((e) => Math.round(e.getBoundingClientRect().top))).size === 2`, 20000);
    await clickAt('.monaco-editor .view-lines');
    await runCommand('ESLint: Fix All Auto-Fixable Problems');
    const allFixed = await waitFor(`${eText}.startsWith('const b = 1;\\nconst c = 2;')`, 10000);
    const fixedText = String(await evaluate(eText)).slice(0, 60);
    await clickAt('.monaco-editor .view-lines');
    await key('z', 'KeyZ', 90, CTRL);
    const undoneOnce = await waitFor(`${eText}.startsWith('let b = 1;\\nlet c = 2;')`, 5000);
    record('ESLint: Fix All fixes every auto-fixable problem, and one Ctrl+Z undoes it',
      twoShown && allFixed && undoneOnce,
      !twoShown ? `${await errorLines()} squiggled lines, expected 2` : !allFixed ? fixedText : undoneOnce ? '' : String(await evaluate(eText)).slice(0, 60));

    // Fix on save: Ctrl+S writes the fixed file.
    const e0 = (await evaluate('window.sunday.settings.get()')) || {};
    await evaluate('window.sunday.settings.set({ autoSave: false, editorFormatOnSave: false, eslintFixOnSave: true })');
    await openE('save_e.js');
    await clickAt('.monaco-editor .view-lines');
    await key('End', 'End', 35, CTRL);
    await page.send('Input.insertText', { text: '// end\n' });
    await key('s', 'KeyS', 83, CTRL);
    await waitFor(`!document.querySelector('.sunday-tab.active .dirty-dot')`, 10000);
    await sleep(800);
    const savedE = readFileSync(join(proj, 'save_e.js'), 'utf8').replace(/\r\n/g, '\n');
    await evaluate(`window.sunday.settings.set(${JSON.stringify({ autoSave: !!e0.autoSave, editorFormatOnSave: !!e0.editorFormatOnSave, eslintFixOnSave: !!e0.eslintFixOnSave })})`);
    record('ESLint: with "fix on save" on, Ctrl+S saves the fixed file', savedE === 'const d = 1;\nconsole.log(d);\n// end\n', JSON.stringify(savedE));

    // The setting: off clears ESLint's squiggles, on brings them back.
    await openE('all_e.js');
    const backBefore = await waitFor(`document.querySelectorAll('.monaco-editor .squiggly-error').length > 0`, 15000);
    await evaluate('window.sunday.settings.set({ eslintEnabled: false })');
    const cleared = await waitFor(`document.querySelectorAll('.monaco-editor .squiggly-error').length === 0`, 8000);
    await evaluate('window.sunday.settings.set({ eslintEnabled: true })');
    const back = await waitFor(`document.querySelectorAll('.monaco-editor .squiggly-error').length > 0`, 15000);
    record('turning ESLint off in Settings clears its squiggles, and on again brings them back', backBefore && cleared && back,
      JSON.stringify({ backBefore, cleared, back }));
    await clickAt('.monaco-editor .view-lines');
    await key('s', 'KeyS', 83, CTRL);
    await waitFor(`!document.querySelector('.sunday-tab .dirty-dot')`, 8000);
  }

  // 5a-5. Stylelint: the project's own Stylelint and config, run like ESLint's
  // (asked first, from the status bar), in CSS: its problems, Fix All as one
  // undoable edit, and "Disable for this line" as a CSS comment. The editor side
  // is shared with ESLint (linterEditor.ts), checked in full above. The
  // project's "stylelint" is a stand-in that loads the repository's own.
  if (!SMOKE) {
    const S_SHIFT = 8;
    const realStylelint = pathToFileURL(createRequire(import.meta.url).resolve('stylelint')).href;
    const sproj = join(ws, 'slint');
    mkdirSync(join(sproj, 'node_modules', 'stylelint'), { recursive: true });
    writeFileSync(join(sproj, 'node_modules', 'stylelint', 'package.json'),
      JSON.stringify({ name: 'stylelint', version: '0.0.0-fc', type: 'module', exports: { '.': { default: './index.mjs' } } }));
    writeFileSync(join(sproj, 'node_modules', 'stylelint', 'index.mjs'), `export { default } from ${JSON.stringify(realStylelint)};\n`);
    // The config leaves a marker when Stylelint imports it: proof of when project code runs.
    writeFileSync(join(sproj, 'stylelint.config.mjs'),
      "import fs from 'node:fs';\nfs.writeFileSync(new URL('./ran.txt', import.meta.url), 'yes');\n" +
      "export default { rules: { 'declaration-no-important': true, 'length-zero-no-unit': true } };\n");
    // A rule VS Code's CSS server has no error of its own for, so the squiggle is Stylelint's alone.
    // No colour in it either: Monaco puts a swatch before a colour, which reads as an extra space.
    writeFileSync(join(sproj, 'card_s.css'), '.card {\n  display: block !important;\n}\n');
    writeFileSync(join(sproj, 'fix_s.css'), '.a {\n  margin: 0px;\n  padding: 0px;\n}\n');
    const sRan = () => existsSync(join(sproj, 'ran.txt'));
    // Monaco reuses its line elements after an edit: read them in screen order.
    const sText = `[...document.querySelectorAll('.monaco-editor .view-line')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((l) => (l.textContent || '').replace(/\\u00a0/g, ' ')).join('\\n')`;
    const sbStylelint = `((document.querySelector('.sunday-statusbar .sb-stylelint') || {}).textContent || '')`;
    const openS = async (name) => {
      await waitFor(`[...document.querySelectorAll('.sunday-tree-row .name')].some((n) => (n.textContent || '').trim() === ${JSON.stringify(name)})`, 8000);
      await evaluate(`(() => { const n = [...document.querySelectorAll('.sunday-tree-row .name')].find((x) => (x.textContent || '').trim() === ${JSON.stringify(name)}); if (n) { n.scrollIntoView({ block: 'center' }); n.closest('.sunday-tree-row').click(); } })()`);
      await waitFor(`((document.querySelector('.sunday-tab.active') || {}).textContent || '').includes(${JSON.stringify(name)})`, 8000);
      await sleep(600);
    };
    await waitFor(`[...document.querySelectorAll('.sunday-tree-row .name')].some((n) => (n.textContent || '').trim() === 'slint')`, 8000);
    await evaluate(`(() => { const n = [...document.querySelectorAll('.sunday-tree-row .name')].find((x) => (x.textContent || '').trim() === 'slint'); if (n) { n.scrollIntoView({ block: 'center' }); n.closest('.sunday-tree-row').click(); } })()`);
    await openS('card_s.css');

    const sAsks = await waitFor(`${sbStylelint} === 'Stylelint: allow?'`, 15000);
    await sleep(500);
    record('Stylelint: a project with its own Stylelint shows "Stylelint: allow?" and runs none of its code yet',
      sAsks && !sRan(),
      !sAsks ? `status bar: ${JSON.stringify(await evaluate(`[...document.querySelectorAll('.sunday-statusbar .sb-item')].map((e) => e.textContent).join(' | ')`))}` : sRan() ? 'the config ran before it was allowed' : '');
    await snap('05b-stylelint-ask');

    // Declined (scripted Cancel): still asking, still nothing run. Then allowed.
    await clickAt('.sunday-statusbar .sb-stylelint');
    await sleep(1500);
    const sStillAsks = String(await evaluate(sbStylelint)) === 'Stylelint: allow?';
    const sRanAfterNo = sRan();
    await clickAt('.sunday-statusbar .sb-stylelint');
    const sShown = await hoverErrorUntil('Disallowed !important', 30000);
    record("Stylelint: declining runs nothing; once allowed, the project's Stylelint and config show its problems",
      sStillAsks && !sRanAfterNo && sShown.ok && sRan() && /declaration-no-important/.test(sShown.last),
      !sStillAsks ? 'the status bar stopped asking after Cancel' : sRanAfterNo ? 'the config ran after Cancel' : !sRan() ? 'the config never ran' : sShown.last);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });

    // Ctrl+. on the problem: turn the rule off for this line with a CSS comment.
    const impPt = await wordPoint('!important', 'important');
    if (impPt) for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: impPt.x, y: impPt.y, button: 'left', clickCount: 1 });
    else console.log(`NOTE  no "important" in the editor; it shows: ${String(await evaluate(sText)).slice(0, 80)}`);
    await key('.', 'Period', 190, CTRL);
    const S_DISABLE_ROW = `[...document.querySelectorAll('.action-widget .monaco-list-row')].find((r) => (r.textContent || '').includes('Disable declaration-no-important for this line'))`;
    const sDisableListed = await waitFor(`!!(${S_DISABLE_ROW})`, 10000);
    const sList = String(await evaluate(`(document.querySelector('.action-widget') || {}).textContent || 'no quick-fix list'`)).slice(0, 200);
    if (sDisableListed) {
      await evaluate(`(() => { const r = ${S_DISABLE_ROW}; if (r) r.setAttribute('data-fc-sdis', '1'); })()`);
      await clickAt('[data-fc-sdis]');
    }
    const sDisabled = await waitFor(`${sText}.includes('  /* stylelint-disable-next-line declaration-no-important */\\n  display: block !important;')`, 8000);
    const sCleared = sDisabled && (await waitFor(`document.querySelectorAll('.monaco-editor .squiggly-error').length === 0`, 10000));
    record('Stylelint: "Disable for this line" (Ctrl+.) adds a stylelint-disable comment, and the problem goes away',
      sDisableListed && sDisabled && sCleared,
      !sDisableListed ? sList : !sDisabled ? String(await evaluate(sText)).slice(0, 120) : sCleared ? '' : 'the squiggle stayed');
    await key('Escape', 'Escape', 27);
    await key('s', 'KeyS', 83, CTRL);

    // Fix All from the palette: every auto-fix, as one undoable edit.
    await openS('fix_s.css');
    const sTwo = await waitFor(`new Set([...document.querySelectorAll('.monaco-editor .squiggly-error')].map((e) => Math.round(e.getBoundingClientRect().top))).size === 2`, 20000);
    await clickAt('.monaco-editor .view-lines');
    await key('P', 'KeyP', 80, CTRL | S_SHIFT);
    await waitFor(`document.activeElement === document.querySelector('.sunday-palette input')`, 5000);
    await page.send('Input.insertText', { text: 'Stylelint: Fix All Auto-Fixable Problems' });
    await sleep(250);
    await key('Enter', 'Enter', 13, 0, '\r');
    const sFixed = await waitFor(`${sText}.startsWith('.a {\\n  margin: 0;\\n  padding: 0;')`, 10000);
    const sFixedText = String(await evaluate(sText)).slice(0, 60);
    await clickAt('.monaco-editor .view-lines');
    await key('z', 'KeyZ', 90, CTRL);
    const sUndone = await waitFor(`${sText}.startsWith('.a {\\n  margin: 0px;\\n  padding: 0px;')`, 5000);
    record('Stylelint: Fix All fixes every auto-fixable problem, and one Ctrl+Z undoes it',
      sTwo && sFixed && sUndone,
      !sTwo ? `${await errorLines()} squiggled lines, expected 2` : !sFixed ? sFixedText : sUndone ? '' : String(await evaluate(sText)).slice(0, 60));
    await clickAt('.monaco-editor .view-lines');
    await key('s', 'KeyS', 83, CTRL);
    await waitFor(`!document.querySelector('.sunday-tab .dirty-dot')`, 8000);
  }

  // 5b. Built-in language servers (tsserver, Pyright): real squiggles, read by hovering
  await clickText('.sunday-tree-row', 'main.ts');
  await waitFor(`(() => { const l = document.querySelector('.monaco-editor .view-lines'); return !!l && l.textContent.includes("greet('x')"); })()`, 12000);
  const tsHover = await hoverErrorUntil("Type 'string' is not assignable to type 'number'");
  const tsLines = await errorLines();
  record(
    'TypeScript errors come from the whole project (built-in tsserver)',
    tsHover.ok && tsLines === 1,
    tsHover.ok ? (tsLines === 1 ? '' : `${tsLines} lines squiggled; the import line must be clean`) : tsHover.last,
  );
  // 5c. Edits reach tsserver as you type: a new error shows on the new line.
  // (Monaco's own TypeScript errors are off now, so both come from tsserver.)
  // Close the hover from the step above first: it takes focus when clicked.
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  await key('Escape', 'Escape', 27);
  const lastLine = await wordPoint('export', 'export');
  if (lastLine) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await page.send('Input.dispatchMouseEvent', { type, x: lastLine.x, y: lastLine.y, button: 'left', clickCount: 1 });
    }
  }
  await key('End', 'End', 35, CTRL);
  await page.send('Input.insertText', { text: "\nconst flag: boolean = greet('y');" });
  const twoLines = await waitFor(
    `new Set([...document.querySelectorAll('.monaco-editor .squiggly-error')].map((e) => Math.round(e.getBoundingClientRect().top))).size === 2`,
    30000,
  );
  const editorText = () => evaluate(`(document.querySelector('.sunday-tab.active')?.textContent || '') + ' | ' + (document.querySelector('.monaco-editor .view-lines')?.textContent || '').slice(0, 160) + ' | focus: ' + (document.activeElement?.className || '').slice(0, 60)`);
  record('typing reaches tsserver: a new type error appears', twoLines, twoLines ? '' : `${await errorLines()} lines squiggled, expected 2; ${await editorText()}`);

  // 5d. Completion comes from tsserver, with the icon of the item's kind
  // (Math.abs is a method; LSP and Monaco number the kinds differently).
  await page.send('Input.insertText', { text: '\nMath.ab' });
  await key(' ', 'Space', 32, CTRL);
  const hasAbs = await waitFor(`${SUGGEST_ROWS}.some((r) => /\\babs\\b/.test(r.textContent || ''))`, 20000);
  const absIcon = await evaluate(`(() => { const r = ${SUGGEST_ROWS}.find((x) => /\\babs\\b/.test(x.textContent || ''));
    const i = r && r.querySelector('[class*="codicon-symbol-"]'); return i ? i.className : ''; })()`);
  record(
    'completion from tsserver shows the right kind icon',
    hasAbs && /codicon-symbol-method\b/.test(absIcon),
    hasAbs ? `${absIcon}; rows: ${await evaluate(`${SUGGEST_ROWS}.slice(0, 8).map((r) => (r.textContent || '').slice(0, 30) + '=' + ((r.querySelector('[class*="codicon-symbol-"]') || {}).className || '').replace(/.*codicon-symbol-/, '')).join(' ; ')`)}` : `no "abs" suggestion; ${await editorText()}`,
  );
  await key('Escape', 'Escape', 27);
  await key('s', 'KeyS', 83, CTRL); // keep the tab clean for the steps that follow

  // 5e. Go to definition (F12) opens the other file at the definition
  const greetAt = await wordPoint("greet('x')", 'greet');
  if (greetAt) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await page.send('Input.dispatchMouseEvent', { type, x: greetAt.x, y: greetAt.y, button: 'left', clickCount: 1 });
    }
  }
  await key('F12', 'F12', 123);
  const jumped = await waitFor(`(() => { const t = document.querySelector('.sunday-tab.active');
    const l = document.querySelector('.monaco-editor .view-lines');
    return !!t && (t.textContent || '').includes('util.ts') && !!l && l.textContent.includes('greet(name'); })()`, 15000);
  record('F12 goes to the definition in another file', jumped, greetAt ? (jumped ? '' : await editorText()) : 'could not find greet in main.ts');
  // util.ts was not open yet, so the editor showed no file while it loaded:
  // the keyboard must come back to the editor once it is shown.
  const keyboardInEditor = jumped && (await waitFor(`!!document.activeElement && !!document.activeElement.closest('.monaco-editor')`, 3000));
  record('after F12 opens a file that was not open yet, the keyboard is still in the editor', keyboardInEditor,
    keyboardInEditor ? '' : JSON.stringify(await evaluate(`(() => { const a = document.activeElement; return a ? a.tagName + '.' + String(a.className).slice(0, 60) : null; })()`)));

  // 5f–5k. Editing features from the language server, driven like a user.
  {
    const FC_SHIFT = 8;
    const FC_ALT = 1;
    // Editor text with Monaco's non-breaking spaces turned back into spaces.
    const lines = () =>
      evaluate(`[...document.querySelectorAll('.monaco-editor .view-line')].map((l) => (l.textContent || '').replace(/\\u00a0/g, ' ')).join('\\n')`);
    const clickWord = async (lineText, word) => {
      const p = await wordPoint(lineText, word);
      if (!p) {
        // Fail the check that needed it, not the whole run.
        console.log(`NOTE  no "${word}" on a line with "${lineText}"; editor shows: ${(await lines()).slice(0, 200)}`);
        return false;
      }
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
      }
      return true;
    };
    // Open use.ts from the Explorer and wait until its text is on screen.
    const useOpen = `(() => { const t = document.querySelector('.sunday-tab.active'); const l = document.querySelector('.monaco-editor .view-lines');
      return !!t && (t.textContent || '').includes('use.ts') && !!l && l.textContent.includes('consol.log'); })()`;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const row = await clickText('.sunday-tree-row', 'use.ts');
      if (await waitFor(useOpen, 8000)) break;
      console.log(`NOTE  use.ts not open after click ${attempt} (row found: ${row}; active tab: ${await evaluate(`(document.querySelector('.sunday-tab.active') || {}).textContent || 'none'`)})`);
    }
    // tsserver's error for 'consol' must have arrived before asking for fixes.
    // Wait for use.ts's own error on the consol line (not a squiggle left from the previous tab).
    const typoShown = await waitFor(`(() => { const line = [...document.querySelectorAll('.monaco-editor .view-line')].find((l) => (l.textContent || '').includes('consol.log'));
      if (!line) return false; const top = Math.round(line.getBoundingClientRect().top);
      return [...document.querySelectorAll('.monaco-editor .squiggly-error')].some((e) => Math.abs(Math.round(e.getBoundingClientRect().top) - top) < 4); })()`, 45000);

    // Signature help (Ctrl+Shift+Space) inside shout('hey', 2): 2nd parameter active.
    // The click must leave the keyboard in the editor, or the shortcut goes to the page.
    const sigFocus = `(() => { const a = document.activeElement; const ed = window.monaco?.editor?.getEditors?.().find((e) => e.hasTextFocus());
      return { inEditor: !!a && !!a.closest('.monaco-editor'), active: a ? a.tagName + '.' + String(a.className).slice(0, 40) : null, pos: ed ? ed.getPosition() : null }; })()`;
    for (let attempt = 1; attempt <= 3; attempt++) {
      await clickWord("shout('hey', 2)", '2'); // Monaco puts '2' and ')' in separate spans
      if (await waitFor(`(${sigFocus}).inEditor`, 1500)) break;
      console.log(`NOTE  signature help: click ${attempt} left focus on ${JSON.stringify(await evaluate(sigFocus))}`);
    }
    await key(' ', 'Space', 32, CTRL | FC_SHIFT);
    const sigShown = await waitFor(`(() => { const w = document.querySelector('.parameter-hints-widget');
      return !!w && (w.textContent || '').includes('shout(word: string, times: number): string')
        && ((w.querySelector('.parameter.active') || {}).textContent || '') === 'times: number'; })()`, 15000);
    record('signature help shows the active parameter', sigShown, sigShown ? '' : `${String(await evaluate(`(document.querySelector('.parameter-hints-widget') || {}).textContent || 'no widget'`)).slice(0, 200)}; focus ${JSON.stringify(await evaluate(sigFocus))}`);
    await key('Escape', 'Escape', 27);

    // Quick fix (Ctrl+.) on 'consol': choose "Change spelling to 'console'".
    await clickWord('consol.log', 'consol');
    await key('.', 'Period', 190, CTRL);
    const FIX_ROW = `[...document.querySelectorAll('.action-widget .monaco-list-row')].find((r) => (r.textContent || '').includes("Change spelling to 'console'"))`;
    const fixListed = await waitFor(`!!(${FIX_ROW})`, 15000);
    if (fixListed) {
      await evaluate(`(() => { const r = ${FIX_ROW}; if (r) r.setAttribute('data-fc-fix', '1'); })()`);
      await clickAt('[data-fc-fix]');
    }
    const fixed = await waitFor(`[...document.querySelectorAll('.monaco-editor .view-line')].some((l) => (l.textContent || '').includes('console.log(loud)'))`, 10000);
    record(
      'quick fix (Ctrl+.) applies the fix from the server',
      typoShown && fixListed && fixed,
      !typoShown ? 'no squiggle for consol' : !fixListed ? String(await evaluate(`(document.querySelector('.action-widget') || {}).textContent || 'no quick-fix list'`)).slice(0, 200) : fixed ? '' : await lines(),
    );

    // Format document (Shift+Alt+F): the built-in Prettier, with src/.prettierrc (single quotes).
    await key('F', 'KeyF', 70, FC_SHIFT | FC_ALT);
    const formatted = await waitFor(`[...document.querySelectorAll('.monaco-editor .view-line')].some((l) => (l.textContent || '').replace(/\\u00a0/g, ' ').includes('const spaced = { a: 1 };'))`, 10000);
    record('Shift+Alt+F formats the document', formatted, formatted ? '' : await lines());

    // Find references (Shift+F12) includes other.ts, a file that is not open.
    await clickWord("shout('hey', 2)", 'shout');
    await key('F12', 'F12', 123, FC_SHIFT);
    const refsShown = await waitFor(`(() => { const z = document.querySelector('.reference-zone-widget');
      const t = (z && z.textContent) || ''; return t.includes('other.ts') && t.includes('lib.ts'); })()`, 15000);
    record('Shift+F12 lists references, also in files that are not open', refsShown, refsShown ? '' : String(await evaluate(`(document.querySelector('.reference-zone-widget') || {}).textContent || 'no references view'`)).slice(0, 200));
    await key('Escape', 'Escape', 27);
    await sleep(300);

    // Rename (F2) shout -> yell: changes three files; the unopened ones become
    // unsaved background tabs, disk untouched until Save All.
    // Let the closed references peek finish handing focus back to the editor,
    // as a user's pause would; otherwise that late focus can land after F2.
    await waitFor(`!document.querySelector('.peekview-widget') && !!document.activeElement && !!document.activeElement.closest('.monaco-editor')`, 5000);
    await sleep(400);
    await clickWord("shout('hey', 2)", 'shout');
    // Make every frame 250 ms late while F2 runs. Monaco focuses the rename box
    // 100 ms after showing it, but the box only turns visible on the next frame:
    // a late frame (a busy window) used to leave the keyboard in the code.
    await evaluate(`(() => { const raf = window.requestAnimationFrame.bind(window), caf = window.cancelAnimationFrame.bind(window);
      const late = new Map(); let n = 1e9;
      window.__fcFrames = { raf, caf };
      window.requestAnimationFrame = (cb) => { const id = ++n; late.set(id, setTimeout(() => { late.delete(id); raf(cb); }, 250)); return id; };
      window.cancelAnimationFrame = (id) => { if (late.has(id)) { clearTimeout(late.get(id)); late.delete(id); } else caf(id); }; })()`);
    await key('F2', 'F2', 113);
    // The box takes focus once the server's prepareRename has answered: type only then.
    const boxOpen = await waitFor(`!!document.activeElement && !!document.activeElement.closest('.rename-box')`, 10000);
    await evaluate(`(() => { const f = window.__fcFrames; if (f) { window.requestAnimationFrame = f.raf; window.cancelAnimationFrame = f.caf; delete window.__fcFrames; } })()`);
    if (boxOpen) {
      await page.send('Input.insertText', { text: 'yell' });
      await key('Enter', 'Enter', 13, 0, '\r');
    }
    const renameDiag = boxOpen ? '' : await evaluate(`(() => { const b = document.querySelector('.rename-box'); const a = document.activeElement;
      return 'box ' + (b ? (b.offsetParent ? 'visible' : 'hidden') : 'absent') + '; focus ' + (a ? a.tagName + '.' + String(a.className).slice(0, 60) : 'none')
        + '; peek ' + !!document.querySelector('.reference-zone-widget') + '; ' + (document.querySelector('.sunday-statusbar') || {}).textContent; })()`);
    record('F2 puts the keyboard in the rename box, even when frames are late', boxOpen, boxOpen ? '' : `rename box never focused: ${renameDiag}`);
    const TAB_DIRTY = (name) => `[...document.querySelectorAll('.sunday-tab')].some((t) => (t.textContent || '').includes('${name}') && !!t.querySelector('.dirty-dot'))`;
    const renamed = await waitFor(
      `[...document.querySelectorAll('.monaco-editor .view-line')].some((l) => (l.textContent || '').replace(/\u00a0/g, ' ').includes("yell('hey', 2)")) && ${TAB_DIRTY('other.ts')} && ${TAB_DIRTY('lib.ts')}`,
      15000,
    );
    const stillHere = await evaluate(`(document.querySelector('.sunday-tab.active') || {}).textContent || ''`);
    const diskBefore = readFileSync(join(ws, 'src', 'other.ts'), 'utf8');
    record(
      'F2 renames across files; unopened files become unsaved tabs',
      boxOpen && renamed && stillHere.includes('use.ts') && diskBefore.includes('shout('),
      !boxOpen ? `rename box never focused: ${renameDiag}` : !renamed ? `${await lines()} | tabs: ${await evaluate(`[...document.querySelectorAll('.sunday-tab')].map((t) => t.textContent).join(', ')`)}` : !stillHere.includes('use.ts') ? `active tab moved to ${stillHere}` : 'disk changed before saving',
    );

    // File: Save All from the command palette writes every unsaved tab.
    await key('P', 'KeyP', 80, CTRL | FC_SHIFT);
    await waitFor(`document.activeElement === document.querySelector('.sunday-palette input')`, 5000);
    await page.send('Input.insertText', { text: 'Save All' });
    await sleep(200);
    await key('Enter', 'Enter', 13, 0, '\r');
    const allSaved = await waitFor(`!document.querySelector('.sunday-tab .dirty-dot')`, 10000);
    const disk = ['other.ts', 'lib.ts', 'use.ts'].map((n) => readFileSync(join(ws, 'src', n), 'utf8'));
    const onDiskOk = disk[0].includes("yell('x', 1)") && disk[1].includes('export function yell(') && disk[2].includes('console.log(loud)');
    record('Save All writes every renamed file', allSaved && onDiskOk, allSaved ? (onDiskOk ? '' : disk.join(' | ').slice(0, 300)) : 'tabs still unsaved');
  }

  await waitFor(`[...document.querySelectorAll('.sunday-tree-row')].some((r) => (r.textContent || '').includes('calc.py'))`);
  await clickText('.sunday-tree-row', 'calc.py');
  await waitFor(`(() => { const l = document.querySelector('.monaco-editor .view-lines'); return !!l && l.textContent.includes('add(1, 2)'); })()`, 12000);
  const pyHover = await hoverErrorUntil('is not assignable to declared type "str"');
  record('Python type errors from the built-in Pyright', pyHover.ok, pyHover.ok ? '' : pyHover.last);

  // 5c. A language server found on PATH (no settings): the stand-in gopls.
  await waitFor(`[...document.querySelectorAll('.sunday-tree-row')].some((r) => (r.textContent || '').includes('main.go'))`);
  await clickText('.sunday-tree-row', 'main.go');
  await waitFor(`(() => { const l = document.querySelector('.monaco-editor .view-lines'); return !!l && l.textContent.includes('func main'); })()`, 12000);
  const goHover = await hoverErrorUntil('FAKE_LS_HOVER', 30000);
  record(
    'a language server on PATH (gopls) is found and started with no settings',
    goHover.ok && goHover.last.includes('FAKE_LS_DIAG'),
    goHover.ok ? (goHover.last.includes('FAKE_LS_DIAG') ? '' : `hover without the server diagnostic: ${goHover.last.slice(0, 200)}`) : goHover.last,
  );
  const lspItem = `(() => { const b = document.querySelector('.sb-lsp'); return b ? b.dataset.state + '|' + b.textContent + '|' + b.title : 'none'; })()`;
  const goStatus = await waitFor(`(${lspItem}).startsWith('server|{ }|Language server: gopls')`, 8000);
  record('the status bar names the language server of the open file', goStatus, goStatus ? '' : String(await evaluate(lspItem)));

  // 5d. CSS: VS Code's CSS server, shipped with Sunday. One error, shown once (Monaco's own CSS check is off).
  await clickText('.sunday-tree-row', 'site.css');
  await waitFor(`(() => { const l = document.querySelector('.monaco-editor .view-lines'); return !!l && l.textContent.includes('.card'); })()`, 12000);
  const cssStatus = await waitFor(`(${lspItem}).startsWith('server|{ }|Language server: CSS server')`, 15000);
  const cssHover = await hoverErrorUntil('colon expected', 30000);
  const cssOnce = cssHover.ok && cssHover.last.split('colon expected').length === 2;
  await snap('02-editor-css-hover');
  record("CSS errors come from VS Code's CSS server, shown once", cssStatus && cssOnce, JSON.stringify({ status: await evaluate(lspItem), hover: cssHover.last.slice(0, 200) }));


  // The status bar says each thing once: the language by its display name, the server as { }
  // (named in its tooltip); the folder name stays in the title bar only.
  const sb = await evaluate(`(() => ({ items: [...document.querySelectorAll('.sunday-statusbar .sb-item')].map((e) => (e.textContent || '').trim()).filter(Boolean),
    lang: ((document.querySelector('.sb-lang') || {}).textContent || '').trim() }))()`);
  const sbOnce = sb.lang === 'CSS' && new Set(sb.items).size === sb.items.length && !sb.items.includes(basename(ws)) && !sb.items.some((t) => /☀|\bcss\b/.test(t));
  record('the status bar says each thing once, with the language display name', sbOnce, JSON.stringify(sb));

  // 5e. Vue and Svelte: their servers ship with Sunday. A type error in a component's
  // script is underlined, and hovering it says why.
  for (const [file, label, server] of [['Widget.vue', 'Vue', 'Vue Language Server'], ['Counter.svelte', 'Svelte', 'Svelte Language Server']]) {
    await clickText('.sunday-tree-row', file);
    await waitFor(`((document.querySelector('.sunday-tab.active') || {}).textContent || '').includes(${JSON.stringify(file)})`, 8000);
    const status = await waitFor(`(${lspItem}).startsWith(${JSON.stringify('server|{ }|Language server: ' + server)})`, 20000);
    const hover = await hoverErrorUntil("Type 'string' is not assignable to type 'number'", 60000);
    if (label === 'Vue') await snap('02b-editor-vue-hover');
    const detail = JSON.stringify({ status: await evaluate(lspItem), hover: hover.last.slice(0, 200) });
    if (label === 'Vue') record("Vue: a type error in a component's script is underlined, and hover says why (built-in server)", status && hover.ok, detail);
    else record("Svelte: a type error in a component's script is underlined, and hover says why (built-in server)", status && hover.ok, detail);
  }

  // 5f. YAML and Dockerfile: their servers ship with Sunday too. A YAML file is checked
  // against the local schema it names; one naming an https schema on 127.0.0.1 reaches
  // Sunday's download rules (vscode/content, then the main process), which refuse it
  // without touching the network; with "Download schemas" off nothing is asked for.
  // The files are written here, so the Explorer of the checks above stays as it was.
  writeFileSync(join(ws, 'fc_svc.schema.json'), '{"type":"object","properties":{"replicas":{"type":"integer"}}}\n');
  writeFileSync(join(ws, 'fc_svc.yaml'), '# yaml-language-server: $schema=./fc_svc.schema.json\nreplicas: two\n');
  writeFileSync(join(ws, 'fc_remote.yaml'), '# yaml-language-server: $schema=https://127.0.0.1:9/fc.json\nreplicas: 1\n');
  writeFileSync(join(ws, 'fc_later.yaml'), '# yaml-language-server: $schema=https://schemas.example.invalid/fc.json\nreplicas: 1\n');
  writeFileSync(join(ws, 'Dockerfile'), 'FROM node:20\nRUNN echo hi\n');
  const openByName = async (name) => {
    const rowName = `[...document.querySelectorAll('.sunday-tree-row .name')].find((x) => (x.textContent || '').trim() === ${JSON.stringify(name)})`;
    await waitFor(`!!${rowName}`, 10000);
    await evaluate(`(() => { const n = ${rowName}; if (n) { n.scrollIntoView({ block: 'center' }); n.closest('.sunday-tree-row').click(); } })()`);
    return waitFor(`((document.querySelector('.sunday-tab.active') || {}).textContent || '').includes(${JSON.stringify(name)})`, 8000);
  };
  await openByName('fc_svc.yaml');
  const yamlStatus = await waitFor(`(${lspItem}).startsWith('server|{ }|Language server: YAML Language Server')`, 20000);
  const yamlHover = await hoverErrorUntil('Incorrect type. Expected "integer"', 60000);
  await snap('02c-editor-yaml-hover');
  record(
    'YAML: a value of the wrong type for its schema is underlined, and hover says why (built-in server)',
    yamlStatus && yamlHover.ok,
    JSON.stringify({ status: await evaluate(lspItem), hover: yamlHover.last.slice(0, 200) }),
  );
  await openByName('fc_remote.yaml');
  const privateRefused = await hoverErrorUntil('127.0.0.1 is not a public address', 45000);
  record("YAML: an https schema on a private address is refused by Sunday's download rules", privateRefused.ok, privateRefused.ok ? '' : privateRefused.last);
  await evaluate('window.sunday.settings.set({ schemaDownloads: false })');
  await sleep(800);
  await openByName('fc_later.yaml');
  const downloadsOff = await hoverErrorUntil('schema downloads are off', 45000);
  await evaluate('window.sunday.settings.set({ schemaDownloads: true })');
  record('YAML: with "Download schemas" off, no schema is downloaded and the file says so', downloadsOff.ok, downloadsOff.ok ? '' : downloadsOff.last);
  await openByName('Dockerfile');
  const dockerStatus = await waitFor(`(${lspItem}).startsWith('server|{ }|Language server: Dockerfile Language Server')`, 20000);
  const dockerHover = await hoverErrorUntil('Unknown instruction: RUNN', 60000);
  record(
    'Dockerfile: an unknown instruction is underlined, and hover says why (built-in server)',
    dockerStatus && dockerHover.ok,
    JSON.stringify({ status: await evaluate(lspItem), hover: dockerHover.last.slice(0, 200) }),
  );

  // 5g. Companion servers, next to a language's own. Docker Compose: in a compose
  // file Microsoft's Compose service adds port formats to the YAML server's
  // completion. Tailwind CSS: in a Tailwind project (twp/, its own package.json)
  // the status bar asks first, since its server runs the project's config (which
  // leaves a marker when it runs); declined, nothing runs; allowed, hover shows a
  // class's CSS from that config and completion offers its classes.
  if (!SMOKE) {
    writeFileSync(join(ws, 'docker-compose.yml'), 'services:\n  web:\n    image: nginx\n    ports:\n      - ');
    await openByName('docker-compose.yml');
    await sleep(1500);
    await clickAt('.monaco-editor .view-lines');
    await key('End', 'End', 35, CTRL);
    let portsOffered = false;
    for (let i = 0; i < 3 && !portsOffered; i++) {
      await key(' ', 'Space', 32, CTRL);
      portsOffered = await waitFor(`${SUGGEST_ROWS}.some((r) => (r.textContent || '').includes('hostPort:containerPort'))`, 10000);
      if (!portsOffered) await key('Escape', 'Escape', 27);
    }
    const composeRows = String(await evaluate(`${SUGGEST_ROWS}.slice(0, 6).map((r) => r.textContent).join(' | ')`));
    await key('Escape', 'Escape', 27);
    record('Docker Compose: completion in a compose file offers port formats (next to the YAML server)', portsOffered, portsOffered ? '' : composeRows || 'no suggestions');

    const twp = join(ws, 'twp');
    mkdirSync(twp, { recursive: true });
    writeFileSync(join(twp, 'package.json'), '{ "name": "twp", "private": true, "devDependencies": { "tailwindcss": "^4.1.0" } }\n');
    writeFileSync(join(twp, 'tailwind.config.js'),
      "require('node:fs').writeFileSync(require('node:path').join(__dirname, 'ran.txt'), 'yes');\nmodule.exports = { theme: { extend: { colors: { sunday: '#f5b942' } } } };\n");
    writeFileSync(join(twp, 'app.css'), '@import "tailwindcss";\n@config "./tailwind.config.js";\n');
    writeFileSync(join(twp, 'tw_page.html'), '<div class="bg-sunday p-4">hi</div>\n');
    const twRan = () => existsSync(join(twp, 'ran.txt'));
    const sbTw = `((document.querySelector('.sunday-statusbar .sb-projectcode') || {}).textContent || '')`;
    // Expand twp/ (a folder opens no tab), then open its page.
    await waitFor(`[...document.querySelectorAll('.sunday-tree-row .name')].some((n) => (n.textContent || '').trim() === 'twp')`, 10000);
    await evaluate(`(() => { const n = [...document.querySelectorAll('.sunday-tree-row .name')].find((x) => (x.textContent || '').trim() === 'twp'); if (n) { n.scrollIntoView({ block: 'center' }); n.closest('.sunday-tree-row').click(); } })()`);
    await sleep(800);
    await openByName('tw_page.html');
    const twAsks = await waitFor(`${sbTw} === 'Tailwind CSS: allow?'`, 20000);
    await sleep(800);
    const ranBefore = twRan();
    await snap('02d-tailwind-ask');
    await clickAt('.sunday-statusbar .sb-projectcode'); // scripted: Cancel
    await sleep(1500);
    const twStillAsks = String(await evaluate(sbTw)) === 'Tailwind CSS: allow?';
    const ranAfterNo = twRan();
    record('Tailwind CSS: a Tailwind project asks first ("Tailwind CSS: allow?"); declining runs none of its code',
      twAsks && !ranBefore && twStillAsks && !ranAfterNo,
      !twAsks ? `status bar: ${JSON.stringify(await evaluate(`[...document.querySelectorAll('.sunday-statusbar .sb-item')].map((e) => e.textContent).join(' | ')`))}` : ranBefore || ranAfterNo ? 'the config ran before it was allowed' : !twStillAsks ? 'stopped asking after Cancel' : '');
    await clickAt('.sunday-statusbar .sb-projectcode'); // scripted: Allow
    const twGone = await waitFor(`${sbTw} === ''`, 15000);
    // Hover the class: the server builds the project first.
    let twHover = '';
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline && !/\.bg-sunday/.test(twHover)) {
      const pt = await wordPoint('bg-sunday', 'bg-sunday');
      if (pt) {
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
        await sleep(150);
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
        await sleep(1500);
        twHover = String(await evaluate(`[...document.querySelectorAll('.monaco-hover')].map((h) => h.textContent || '').join(' | ')`));
      } else await sleep(1000);
    }
    await snap('02e-tailwind-hover');
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
    record("Tailwind CSS: once allowed, hover shows a class's CSS from the project's own config",
      twGone && /\.bg-sunday/.test(twHover) && /f5b942/i.test(twHover) && twRan(),
      !twGone ? 'the status bar still asks' : !twRan() ? 'the config never ran' : twHover.slice(0, 200) || 'no hover');
    // Completion inside the class attribute: Tailwind's classes, the project's own among them.
    const clsPt = await wordPoint('p-4', 'p-4');
    if (clsPt) for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: clsPt.x + 12, y: clsPt.y, button: 'left', clickCount: 1 });
    // text-sunday is in no file: only Tailwind, from the project's config, can offer it.
    await page.send('Input.insertText', { text: ' text-sun' });
    let twOffered = false;
    for (let i = 0; i < 3 && !twOffered; i++) {
      await key(' ', 'Space', 32, CTRL);
      twOffered = await waitFor(`${SUGGEST_ROWS}.some((r) => /\\btext-sunday\\b/.test(r.textContent || ''))`, 10000);
      if (!twOffered) await key('Escape', 'Escape', 27);
    }
    const twRows = String(await evaluate(`${SUGGEST_ROWS}.slice(0, 6).map((r) => r.textContent).join(' | ')`));
    await key('Escape', 'Escape', 27);
    record("Tailwind CSS: completion in a class attribute offers the project's classes", twOffered, twOffered ? '' : twRows || 'no suggestions');
    await key('z', 'KeyZ', 90, CTRL);
    await key('s', 'KeyS', 83, CTRL);
  }

  // 5h. Error Lens (off for the other checks, which read the editor's text): a
  // line's problem after its end in its squiggle's colour; off in Settings it
  // goes. It and the git blame decoration never write on the same line. And the
  // status bar shows the cursor of the file just opened, not the last file's.
  if (!SMOKE) {
    const lensSel = `.monaco-editor .view-line .sunday-errorlens`;
    // Monaco adds a class of its own to injected text: read the severity from ours.
    const lensText = `[...document.querySelectorAll('${lensSel}')].map((e) => (['error', 'warning', 'info'].find((s) => e.classList.contains('sunday-errorlens-' + s)) || '?') + ':' + (e.textContent || '').replace(/\u00a0/g, ' ').trim()).join(' | ')`;
    await evaluate('window.sunday.settings.set({ errorLens: true })');
    await openByName('site.css');
    // Monaco draws spaces as non-breaking spaces: lensText makes them plain.
    const lensShown = await waitFor(`/^error:.*colon expected/i.test(${lensText})`, 20000);
    const shownText = String(await evaluate(lensText));
    const colours = await evaluate(`(() => { const l = document.querySelector('${lensSel}-error'); const ed = document.querySelector('.monaco-editor');
      return l && ed ? { lens: getComputedStyle(l).color, squiggle: getComputedStyle(ed).getPropertyValue('--vscode-editorError-foreground').trim() } : null; })()`);
    await snap('02f-error-lens');
    await evaluate('window.sunday.settings.set({ errorLens: false })');
    const lensGone = await waitFor(`!document.querySelector('${lensSel}')`, 8000);
    const hexToRgb = (h) => { const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(h || ''); return m ? `rgb(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)})` : h; };
    const sameColour = !!colours && hexToRgb(colours.squiggle) === colours.lens;
    record("Error Lens: a line's problem shows after its end, in its squiggle's colour; off in Settings, it goes",
      lensShown && sameColour && lensGone,
      JSON.stringify({ lens: shownText.slice(0, 120), colours, lensGone }));

    // With blame on too: on the problem's line the lens speaks, on a clean line the blame.
    const s0 = (await evaluate('window.sunday.settings.get()')) || {};
    await evaluate('window.sunday.settings.set({ errorLens: true, gitBlameEditorDecoration: true })');
    await waitFor(`!!document.querySelector('${lensSel}')`, 15000);
    const onError = await wordPoint('color red', 'color');
    if (onError) for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: onError.x, y: onError.y, button: 'left', clickCount: 1 });
    await sleep(1500);
    const blameOnErrorLine = await evaluate(`document.querySelectorAll('.monaco-editor .sunday-blame-inline').length`);
    const onClean = await wordPoint('body', 'body');
    if (onClean) for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: onClean.x, y: onClean.y, button: 'left', clickCount: 1 });
    const blameOnCleanLine = await waitFor(`document.querySelectorAll('.monaco-editor .sunday-blame-inline').length === 1`, 15000);
    record('Error Lens and the git blame decoration never write on the same line',
      !!onError && !!onClean && blameOnErrorLine === 0 && blameOnCleanLine,
      JSON.stringify({ onError: !!onError, onClean: !!onClean, blameOnErrorLine, blameOnCleanLine }));
    await evaluate(`window.sunday.settings.set(${JSON.stringify({ errorLens: false, gitBlameEditorDecoration: !!s0.gitBlameEditorDecoration })})`);

    // The cursor is on line 5 of site.css now; a file opened next starts at line 1.
    if (onError) for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: onError.x, y: onError.y, button: 'left', clickCount: 1 });
    await sleep(500);
    writeFileSync(join(ws, 'fc_cursor.txt'), 'one\ntwo\nthree\n');
    const lnCol = `([...document.querySelectorAll('.sunday-statusbar .sb-item')].find((e) => /^Ln \\d+, Col \\d+$/.test((e.textContent || '').trim())) || {}).textContent || ''`;
    const before = String(await evaluate(lnCol));
    await openByName('fc_cursor.txt');
    const fresh = await waitFor(`(${lnCol}).trim() === 'Ln 1, Col 1'`, 8000);
    record("the status bar shows the cursor of the file just opened, not the last file's", fresh && before !== 'Ln 1, Col 1',
      JSON.stringify({ before, after: String(await evaluate(lnCol)) }));
  }

  // 5h2. Next-edit suggestions (off for the other checks): type over a name, and
  // Tab renames its next places one by one, skipping strings and comments; Esc
  // dismisses; off in Settings nothing is suggested. The saved file is the proof.
  if (!SMOKE) {
    const WORD = process.platform === 'darwin' ? 1 : CTRL;
    const N_SHIFT = 8;
    const nextFile = join(ws, 'fc_next.js');
    writeFileSync(nextFile, 'const price = 2;\nconst tax = price * 0.1;\nconsole.log(price + tax, "price"); // price stays in text\n');
    const hint = `((document.querySelector('.monaco-editor .sunday-nextedit-hint') || {}).textContent || '').replace(/\\u00a0/g, ' ')`;
    /** Select the second word of a line (Ctrl+Right twice, then Ctrl+Shift+Left) and type over it letter by letter. */
    const typeOverSecondWord = async (downs, word) => {
      await key('Home', 'Home', 36, CTRL);
      for (let i = 0; i < downs; i++) await key('ArrowDown', 'ArrowDown', 40);
      await key('Home', 'Home', 36);
      await key('ArrowRight', 'ArrowRight', 39, WORD);
      await key('ArrowRight', 'ArrowRight', 39, WORD);
      await key('ArrowLeft', 'ArrowLeft', 37, WORD | N_SHIFT);
      for (const ch of word) {
        await page.send('Input.insertText', { text: ch });
        await sleep(80);
      }
    };
    // Typing a name often opens Monaco's completion list, which takes Tab; the
    // hint must stay hidden while it is open. Close it with Esc, as a user would.
    const hintShown = `!!document.querySelector('.monaco-editor .sunday-nextedit-hint')`;
    const closeList = async () => {
      await sleep(900);
      const open = !!(await evaluate(`!!document.querySelector('.monaco-editor .suggest-widget.visible')`));
      const hidden = open ? !(await evaluate(hintShown)) : true;
      if (open) await key('Escape', 'Escape', 27);
      return { open, hidden };
    };
    const n0 = (await evaluate('window.sunday.settings.get()')) || {};
    /** Waits (up to 6 s) for the file on disk to be exactly `text`. */
    const savedAs = async (text) => {
      for (let i = 0; i < 40; i++) {
        if (readFileSync(nextFile, 'utf8') === text) return true;
        await sleep(150);
      }
      return false;
    };
    await evaluate('window.sunday.settings.set({ nextEditSuggestions: true, autoSave: false, editorFormatOnSave: false })');
    await openByName('fc_next.js');
    await clickAt('.monaco-editor .view-lines');
    await typeOverSecondWord(0, 'cost');
    const list1 = await closeList();
    const firstHint = await waitFor(`(${hint}).includes('→ cost')`, 8000);
    const firstHintText = String(await evaluate(hint));
    await snap('02g-next-edit');
    await key('Tab', 'Tab', 9, 0, '\t');
    const secondHint = await waitFor(`(${hint}).includes('→ cost')`, 5000);
    await sleep(300);
    await key('Tab', 'Tab', 9, 0, '\t');
    const noMore = await waitFor(`!document.querySelector('.monaco-editor .sunday-nextedit-hint')`, 5000);
    await key('s', 'KeyS', 83, CTRL);
    const renamedText = 'const cost = 2;\nconst tax = cost * 0.1;\nconsole.log(cost + tax, "price"); // price stays in text\n';
    const renamed = await savedAs(renamedText);
    record('next edit: after "price" is typed over as "cost", Tab renames its next two places in turn, and the string and the comment keep "price"',
      list1.hidden && !!firstHint && !!secondHint && !!noMore && renamed,
      JSON.stringify({ list: list1, firstHint: !!firstHint, firstHintText: firstHintText.trim(), secondHint: !!secondHint, noMore: !!noMore, saved: readFileSync(nextFile, 'utf8') }));

    // Esc dismisses: "tax" typed over as "vat" on line 2, Esc, line 3 keeps "tax".
    await typeOverSecondWord(1, 'vat');
    const list2 = await closeList();
    const escHint = await waitFor(`(${hint}).includes('→ vat')`, 8000);
    await key('Escape', 'Escape', 27);
    const escGone = await waitFor(`!document.querySelector('.monaco-editor .sunday-nextedit-hint')`, 3000);
    // Off in Settings: "vat" typed over as "fee" suggests nothing.
    await evaluate('window.sunday.settings.set({ nextEditSuggestions: false })');
    await typeOverSecondWord(1, 'fee');
    await closeList();
    await sleep(1500);
    const offQuiet = !(await evaluate(hintShown));
    await key('s', 'KeyS', 83, CTRL);
    const escText = 'const cost = 2;\nconst fee = cost * 0.1;\nconsole.log(cost + tax, "price"); // price stays in text\n';
    const escSaved = await savedAs(escText);
    record('next edit: Esc dismisses the suggestion and the other places stay as they were; off in Settings, nothing is suggested',
      list2.hidden && !!escHint && !!escGone && offQuiet && escSaved,
      JSON.stringify({ list: list2, escHint: !!escHint, escGone: !!escGone, offQuiet, saved: readFileSync(nextFile, 'utf8') }));
    const restore = { nextEditSuggestions: false };
    for (const k of ['autoSave', 'editorFormatOnSave']) if (k in n0) restore[k] = n0[k];
    await evaluate(`window.sunday.settings.set(${JSON.stringify(restore)})`);
  }

  // 5i. Sunday Essentials, built in: spell check (off for the other checks, which
  // read the editor's text; its own checks turn it on), Rainbow CSV, indent
  // rainbow, Better Comments, .env colours, Bookmarks, "TODOs: Show All" and
  // path completion.
  if (!SMOKE) {
    const X_ALT = 1;
    const X_SHIFT = 8;
    const xText = `[...document.querySelectorAll('.monaco-editor .view-line')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((l) => (l.textContent || '').replace(/\\u00a0/g, ' ')).join('\\n')`;
    const clickPoint = async (pt) => {
      if (!pt) return false;
      for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
      await sleep(200);
      return true;
    };
    const runPalette = async (title) => {
      await clickAt('.monaco-editor .view-lines');
      await key('P', 'KeyP', 80, CTRL | X_SHIFT);
      await waitFor(`document.activeElement === document.querySelector('.sunday-palette input')`, 5000);
      await page.send('Input.insertText', { text: title });
      await sleep(300);
      await key('Enter', 'Enter', 13, 0, '\r');
    };
    const lnColX = `(([...document.querySelectorAll('.sunday-statusbar .sb-item')].find((e) => /^Ln \\d+, Col \\d+$/.test((e.textContent || '').trim())) || {}).textContent || '').trim()`;
    const infoLines = `new Set([...document.querySelectorAll('.monaco-editor .squiggly-info')].map((e) => Math.round(e.getBoundingClientRect().top))).size`;
    const quickFix = async (word, rowText, mark) => {
      await clickPoint(await wordPoint(word, word));
      await key('.', 'Period', 190, CTRL);
      const row = `[...document.querySelectorAll('.action-widget .monaco-list-row')].find((r) => (r.textContent || '').includes(${JSON.stringify(rowText)}))`;
      const listed = await waitFor(`!!(${row})`, 10000);
      const list = String(await evaluate(`(document.querySelector('.action-widget') || {}).textContent || 'no quick-fix list'`)).slice(0, 200);
      if (listed) {
        await evaluate(`(() => { const r = ${row}; if (r) r.setAttribute('data-fc-${mark}', '1'); })()`);
        await clickAt(`[data-fc-${mark}]`);
      } else await key('Escape', 'Escape', 27);
      return { listed, list };
    };
    writeFileSync(join(ws, 'fc_spell.md'), '# Notes\n\nWe recieve the data from the frobnicator.\n');
    writeFileSync(join(ws, 'fc_data.csv'), 'name,age,city\nAda,36,London\n');
    writeFileSync(join(ws, 'fc_extras.ts'), 'export function f(): number {\n  // ! check this first\n  // ? why here\n  // TODO: tidy up the loop\n  // * keep this\n  //// old code\n  if (Date.now() > 0) {\n    return 1;\n  }\n  return 0;\n}\n');
    writeFileSync(join(ws, 'fc.env'), '# settings\nAPI_URL=https://example.com\nexport GREETING="Sun ${USER_NAME}"\n');
    mkdirSync(join(ws, 'fc_assets'), { recursive: true });
    writeFileSync(join(ws, 'fc_assets', 'logo.png'), '');
    writeFileSync(join(ws, 'fc_page.html'), '<img src="">\n');

    // Spell check: unknown words get a squiggle; off in Settings they go.
    await evaluate('window.sunday.settings.set({ spellCheck: true })');
    await openByName('fc_spell.md');
    const twoTypos = await waitFor(`${infoLines} === 1 && document.querySelectorAll('.monaco-editor .squiggly-info').length >= 2`, 30000);
    const typoCount = await evaluate(`document.querySelectorAll('.monaco-editor .squiggly-info').length`);
    await snap('02g-spell-check');
    await evaluate('window.sunday.settings.set({ spellCheck: false })');
    const spellOff = await waitFor(`document.querySelectorAll('.monaco-editor .squiggly-info').length === 0`, 10000);
    await evaluate('window.sunday.settings.set({ spellCheck: true })');
    const spellBack = await waitFor(`document.querySelectorAll('.monaco-editor .squiggly-info').length >= 2`, 20000);
    record('Spell check: unknown words in a Markdown note are underlined; off in Settings, the squiggles go',
      twoTypos && spellOff && spellBack, JSON.stringify({ typoCount, spellOff, spellBack }));

    // Ctrl+. offers the dictionary's word; another word goes into your words.
    const change = await quickFix('recieve', 'Change to "receive"', 'spfix');
    const changed = change.listed && (await waitFor(`${xText}.includes('We receive the data')`, 8000));
    const add = await quickFix('frobnicator', 'Add "frobnicator" to your words', 'spadd');
    const added = add.listed && (await waitFor(`document.querySelectorAll('.monaco-editor .squiggly-info').length === 0`, 15000));
    const saved = String(((await evaluate('window.sunday.settings.get()')) || {}).spellWords || '');
    record('Spell check: Ctrl+. changes a word to the suggestion, or adds it to your words (then it is accepted)',
      changed && added && /\bfrobnicator\b/.test(saved),
      JSON.stringify({ change: change.listed ? changed : change.list, add: add.listed ? added : add.list, saved }));
    await clickAt('.monaco-editor .view-lines');
    await key('s', 'KeyS', 83, CTRL);
    await evaluate(`window.sunday.settings.set({ spellCheck: false, spellWords: '' })`);

    // Rainbow CSV: each column its own colour; off in Settings, plain.
    await openByName('fc_data.csv');
    const csvShown = await waitFor(`['0', '1', '2'].every((i) => !!document.querySelector('.monaco-editor .sunday-csv-' + i))`, 10000);
    const csvColours = await evaluate(`['0', '1', '2'].map((i) => { const e = document.querySelector('.monaco-editor .sunday-csv-' + i); return e ? getComputedStyle(e).color : ''; })`);
    const csvLang = String(await evaluate(`((document.querySelector('.sunday-statusbar .sb-lang') || {}).textContent || '').trim()`));
    await snap('02h-rainbow-csv');
    await evaluate('window.sunday.settings.set({ rainbowCsv: false })');
    const csvOff = await waitFor(`!document.querySelector('.monaco-editor [class*="sunday-csv-"]')`, 8000);
    await evaluate('window.sunday.settings.set({ rainbowCsv: true })');
    record('Rainbow CSV: each column of a CSV file in its own colour; off in Settings, plain',
      csvShown && new Set(csvColours || []).size === 3 && csvLang === 'CSV' && csvOff,
      JSON.stringify({ csvColours, csvLang, csvOff }));

    // Indent rainbow and Better Comments in a TypeScript file.
    await openByName('fc_extras.ts');
    const bcTags = ['alert', 'query', 'todo', 'highlight', 'strike'];
    const bcShown = await waitFor(`${JSON.stringify(bcTags)}.every((t) => !!document.querySelector('.monaco-editor .sunday-bc-' + t))`, 10000);
    const bcLook = await evaluate(`(() => { const s = document.querySelector('.monaco-editor .sunday-bc-strike'); const a = document.querySelector('.monaco-editor .sunday-bc-alert'); const q = document.querySelector('.monaco-editor .sunday-bc-query');
      return { strike: s ? getComputedStyle(s).textDecorationLine : '', alert: a ? getComputedStyle(a).color : '', query: q ? getComputedStyle(q).color : '' }; })()`);
    const indentShown = await waitFor(`!!document.querySelector('.monaco-editor .sunday-indent-0') && !!document.querySelector('.monaco-editor .sunday-indent-1')`, 10000);
    await snap('02i-better-comments-indent');
    await evaluate('window.sunday.settings.set({ betterComments: false, indentRainbow: false })');
    const extrasOff = await waitFor(`!document.querySelector('.monaco-editor [class*="sunday-bc-"]') && !document.querySelector('.monaco-editor [class*="sunday-indent-"]')`, 8000);
    await evaluate('window.sunday.settings.set({ betterComments: true, indentRainbow: true })');
    record('Better Comments and indent rainbow: ! ? TODO * and //// comments coloured, indentation tinted; off in Settings, both go',
      bcShown && /line-through/.test(bcLook?.strike || '') && bcLook?.alert !== bcLook?.query && indentShown && extrasOff,
      JSON.stringify({ bcShown, bcLook, indentShown, extrasOff }));

    // Bookmarks: Ctrl+Alt+K marks a line, the mark moves with its line, Ctrl+Alt+. goes to it.
    const marks = `document.querySelectorAll('.monaco-editor .sunday-bookmark').length`;
    const savedMarks = `JSON.parse(localStorage.getItem('sunday.bookmarks.v1') || '[]').filter((b) => /fc_extras\\.ts$/.test(b.file)).map((b) => b.line).join(',')`;
    // The colours just came back on: click once the lines are drawn again, and see the cursor got there.
    await waitFor(`!!document.querySelector('.monaco-editor .sunday-indent-0')`, 8000);
    let onLine8 = false;
    for (let i = 0; i < 3 && !onLine8; i++) {
      await clickPoint(await wordPoint('return 1', 'return'));
      onLine8 = await waitFor(`${lnColX}.startsWith('Ln 8,')`, 2000);
    }
    await key('k', 'KeyK', 75, CTRL | X_ALT);
    const marked = await waitFor(`${marks} === 1 && ${savedMarks} === '8'`, 5000);
    // A breakpoint on the same line: both show, side by side in the glyph margin.
    const glyphAt = await evaluate(`(() => {
      const line = [...document.querySelectorAll('.monaco-editor .view-line')].find((l) => (l.textContent || '').replace(/\\u00a0/g, ' ').includes('return 1'));
      const glyph = document.querySelector('.monaco-editor .margin .glyph-margin') || document.querySelector('.monaco-editor .margin');
      if (!line || !glyph) return null;
      const l = line.getBoundingClientRect(); const g = glyph.getBoundingClientRect();
      return { x: g.left + 6, y: l.top + l.height / 2 }; })()`);
    await clickPoint(glyphAt);
    await waitFor(`!!document.querySelector('.monaco-editor .sunday-bp-glyph')`, 4000);
    const sideBySide = await evaluate(`(() => { const b = document.querySelector('.monaco-editor .sunday-bookmark'); const p = document.querySelector('.monaco-editor .sunday-bp-glyph');
      if (!b || !p) return { bookmark: !!b, breakpoint: !!p };
      const r1 = b.getBoundingClientRect(); const r2 = p.getBoundingClientRect();
      // Glyphs differ in height: compare their vertical centres, not their tops.
      const mid = (r) => r.top + r.height / 2;
      return { apart: r1.left >= r2.right - 1 || r2.left >= r1.right - 1, sameRow: Math.abs(mid(r1) - mid(r2)) < Math.max(r1.height, r2.height) / 2 }; })()`);
    await snap('02j-bookmark-breakpoint');
    await clickPoint(glyphAt);
    await waitFor(`!document.querySelector('.monaco-editor .sunday-bp-glyph')`, 4000);
    await clickPoint(await wordPoint('export function', 'export'));
    await key('Home', 'Home', 36, CTRL);
    await key('Enter', 'Enter', 13, 0, '\r');
    const moved = await waitFor(`${savedMarks} === '9'`, 5000);
    await key('.', 'Period', 190, CTRL | X_ALT);
    const went = await waitFor(`${lnColX}.startsWith('Ln 9,')`, 5000);
    await snap('02j-bookmark');
    await runPalette('Bookmarks: List');
    const listed = await waitFor(`[...document.querySelectorAll('.sunday-quick-pick .sunday-palette-title')].some((e) => (e.textContent || '').trim() === 'fc_extras.ts:9')`, 5000);
    await key('Escape', 'Escape', 27);
    await clickAt('.monaco-editor .view-lines');
    await key('z', 'KeyZ', 90, CTRL);
    // The undo moves the mark back to line 8; click 'return 1' only once it is drawn there.
    const undone = await waitFor(`${savedMarks} === '8'`, 5000);
    let backOn8 = false;
    for (let i = 0; i < 3 && undone && !backOn8; i++) {
      await clickPoint(await wordPoint('return 1', 'return'));
      backOn8 = await waitFor(`${lnColX}.startsWith('Ln 8,')`, 2000);
    }
    await key('k', 'KeyK', 75, CTRL | X_ALT);
    const unmarked = await waitFor(`${marks} === 0 && ${savedMarks} === ''`, 5000);
    record('Bookmarks: Ctrl+Alt+K marks a line, the mark moves with its line, Ctrl+Alt+. goes to it, "Bookmarks: List" lists it',
      marked && moved && went && listed && unmarked,
      JSON.stringify({ onLine8, marked, moved, went, listed, undone, backOn8, unmarked, now: await evaluate(savedMarks), ln: await evaluate(lnColX) }));
    record('Bookmarks: a bookmark and a breakpoint on the same line show side by side in the glyph margin',
      !!sideBySide?.apart && !!sideBySide?.sameRow, JSON.stringify(sideBySide));
    await key('s', 'KeyS', 83, CTRL);

    // TODOs: Show All lists the workspace's TODOs; picking one opens its line.
    await openByName('fc_data.csv');
    await runPalette('TODOs: Show All');
    const todoRow = `[...document.querySelectorAll('.sunday-quick-pick .sunday-palette-item')].find((e) => (e.textContent || '').includes('TODO: tidy up the loop') && (e.textContent || '').includes('fc_extras.ts:4'))`;
    const todoListed = await waitFor(`!!(${todoRow})`, 15000);
    const todoList = String(await evaluate(`(document.querySelector('.sunday-quick-pick .sunday-palette-list') || {}).textContent || 'no list'`)).slice(0, 200);
    if (todoListed) {
      await evaluate(`(() => { const r = ${todoRow}; if (r) r.setAttribute('data-fc-todo', '1'); })()`);
      await clickAt('[data-fc-todo]');
    } else await key('Escape', 'Escape', 27);
    const todoOpened = todoListed && (await waitFor(`((document.querySelector('.sunday-tab.active') || {}).textContent || '').includes('fc_extras.ts') && ${lnColX}.startsWith('Ln 4,')`, 8000));
    record('"TODOs: Show All" lists every TODO of the workspace, and picking one opens its line',
      todoOpened, todoListed ? JSON.stringify({ ln: await evaluate(lnColX) }) : todoList);

    // .env files: Sunday's own colours (an export, a key, a ${VAR} in a value).
    await openByName('fc.env');
    const envLang = await waitFor(`((document.querySelector('.sunday-statusbar .sb-lang') || {}).textContent || '').trim() === 'Environment Variables'`, 8000);
    // Monaco colours lines a moment after the file shows: wait until the key and the comment differ.
    const envColour = (t) => `(() => { const s = [...document.querySelectorAll('.monaco-editor .view-line span span')].find((e) => (e.textContent || '').replace(/\\u00a0/g, ' ') === ${JSON.stringify(t)}); return s ? getComputedStyle(s).color : ''; })()`;
    await waitFor(`${envColour('API_URL')} !== '' && ${envColour('API_URL')} !== ${envColour('# settings')}`, 8000);
    const envTokens = await evaluate(`(() => { const spans = [...document.querySelectorAll('.monaco-editor .view-line span span')];
      const colour = (t) => { const s = spans.find((e) => (e.textContent || '').replace(/\\u00a0/g, ' ') === t); return s ? getComputedStyle(s).color : ''; };
      return { comment: colour('# settings'), key: colour('API_URL'), ref: colour('\${USER_NAME}'), keyword: colour('export') }; })()`);
    record('.env files: comments, keys, export and ${VAR} references each get their own colour',
      envLang && !!envTokens?.ref && !!envTokens?.key && !!envTokens?.keyword && new Set([envTokens.comment, envTokens.key, envTokens.ref]).size === 3,
      JSON.stringify({ envLang, envTokens }));

    // Path completion: a folder, then the file in it, in an HTML src.
    await openByName('fc_page.html');
    await clickPoint(await wordPoint('src=', 'src'));
    await key('End', 'End', 35);
    await key('ArrowLeft', 'ArrowLeft', 37);
    await key('ArrowLeft', 'ArrowLeft', 37);
    let folderRows = 0;
    for (let i = 0; i < 3 && !folderRows; i++) {
      await key(' ', 'Space', 32, CTRL);
      if (await waitFor(`${SUGGEST_ROWS}.some((r) => /fc_assets\\//.test(r.textContent || ''))`, 8000)) folderRows = Number(await evaluate(`${SUGGEST_ROWS}.filter((r) => /fc_assets\\//.test(r.textContent || '')).length`));
      else await key('Escape', 'Escape', 27);
    }
    if (folderRows) {
      await evaluate(`(() => { const r = ${SUGGEST_ROWS}.find((r) => /fc_assets\\//.test(r.textContent || '')); if (r) r.setAttribute('data-fc-path', '1'); })()`);
      await clickAt('[data-fc-path]');
    }
    const fileOffered = folderRows > 0 && (await waitFor(`${SUGGEST_ROWS}.some((r) => /logo\\.png/.test(r.textContent || ''))`, 8000));
    if (fileOffered) await key('Enter', 'Enter', 13, 0, '\r');
    const pathDone = await waitFor(`${xText}.includes('<img src="fc_assets/logo.png">')`, 5000);
    record('Path completion: in an HTML src, a folder and then the file in it are offered, once each',
      folderRows === 1 && fileOffered && pathDone,
      JSON.stringify({ folderRows, fileOffered, text: String(await evaluate(xText)).slice(0, 80) }));
    await key('Escape', 'Escape', 27);
    await clickAt('.monaco-editor .view-lines');
    await key('z', 'KeyZ', 90, CTRL);
    await key('z', 'KeyZ', 90, CTRL);
    await key('s', 'KeyS', 83, CTRL);

    // 5j. Sunday Essentials, part 2: Emmet, SQL, markdownlint, EditorConfig, and
    // the Bash, MDX, Astro and Prisma servers (built in, nothing to install).
    const B_ALT = 1;
    const B_SHIFT = 8;
    const overlayB = `((document.querySelector('.monaco-editor-overlaymessage') || {}).textContent || '')`;
    const lspNow = `(() => { const b = document.querySelector('.sb-lsp'); return b ? b.dataset.state + '|' + b.textContent + '|' + b.title : 'none'; })()`;
    const quickOpen = async (query, name) => {
      await clickAt('.monaco-editor .view-lines');
      await key('p', 'KeyP', 80, CTRL);
      await waitFor(`!!document.querySelector('.sunday-quick-pick input')`, 5000);
      await page.send('Input.insertText', { text: query });
      const found = await waitFor(`(document.querySelector('.sunday-quick-pick [data-pick-id]') || {}).textContent?.startsWith(${JSON.stringify(name)})`, 8000);
      await key('Enter', 'Enter', 13, 0, '\r');
      return found && (await waitFor(`((document.querySelector('.sunday-tab.active') || {}).textContent || '').includes(${JSON.stringify(name)})`, 8000));
    };
    const suggestUntil = async (rowPattern, tries = 3) => {
      for (let i = 0; i < tries; i++) {
        if (await waitFor(`${SUGGEST_ROWS}.some((r) => ${rowPattern}.test(r.textContent || ''))`, i === 0 ? 4000 : 8000)) return true;
        await key('Escape', 'Escape', 27);
        await key(' ', 'Space', 32, CTRL);
      }
      return false;
    };
    const hoverSquiggleUntil = async (cls, text, timeoutMs = 45000) => {
      const deadline = Date.now() + timeoutMs;
      let last = '';
      while (Date.now() < deadline) {
        const box = await evaluate(`(() => { const el = document.querySelector('.monaco-editor .${cls}');
          if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + Math.min(r.width / 2, 30), y: r.y + r.height / 2 }; })()`);
        if (box) {
          await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
          await sleep(150);
          await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
          await sleep(1200);
          last = (await evaluate(`[...document.querySelectorAll('.monaco-hover')].map((h) => h.textContent || '').join(' | ')`)) || '';
          if (last.includes(text)) return { ok: true, last };
        }
        await sleep(700);
      }
      return { ok: false, last: last.slice(0, 200) };
    };
    writeFileSync(join(ws, 'fc_emmet.html'), '\n');
    writeFileSync(join(ws, 'fc_q.sql'), 'create table users (id int, email text);\nselect id,email from users where id=1;\n');
    writeFileSync(join(ws, 'fc_bad.sql'), 'select (a from t;\n');
    writeFileSync(join(ws, 'fc_lint.md'), '#Title\n\nSome text   \n');
    mkdirSync(join(ws, 'fc_ec'), { recursive: true });
    writeFileSync(join(ws, 'fc_ec', '.editorconfig'), 'root = true\n\n[*.txt]\nindent_style = tab\nend_of_line = crlf\ntrim_trailing_whitespace = true\ninsert_final_newline = true\n');
    writeFileSync(join(ws, 'fc_ec', 'fc_ec_notes.txt'), 'a  \nb');
    writeFileSync(join(ws, 'fc_run.sh'), 'greet() {\n  echo hi\n}\n\ngreet world\n');
    writeFileSync(join(ws, 'fc_post.mdx'), '# Hello\n\nSee [the notes](./fc_sp)\n');
    writeFileSync(join(ws, 'fc_page.astro'), '---\nconst n: number = "x";\n---\n<p>{n}</p>\n');
    mkdirSync(join(ws, 'fc_db'), { recursive: true });
    writeFileSync(join(ws, 'fc_db', 'fc_users.prisma'), 'datasource db {\n  provider = "sqlite"\n}\n\nmodel User {\n  id Int @id\n  posts Post[]\n}\n');
    mkdirSync(join(ws, 'fc_db2'), { recursive: true });
    writeFileSync(join(ws, 'fc_db2', 'fc_posts.prisma'), 'datasource db {\n  provider = "sqlite"\n}\n\nmodel Post {\n  id Int @id\n  title String @default("")\n}\n');
    const s5j = (await evaluate('window.sunday.settings.get()')) || {};
    await evaluate('window.sunday.settings.set({ autoSave: false, editorFormatOnSave: false, filesTrimTrailingWhitespace: false, filesInsertFinalNewline: false })');

    // Emmet: an abbreviation in HTML is offered and expands; off in Settings it is not offered.
    await openByName('fc_emmet.html');
    await clickAt('.monaco-editor .view-lines');
    await key('Home', 'Home', 36, CTRL);
    await page.send('Input.insertText', { text: 'ul>li*2' });
    const emmetOffered = await suggestUntil(/ul>li\*2/);
    await snap('02k-emmet');
    if (emmetOffered) await key('Enter', 'Enter', 13, 0, '\r');
    const emmetExpanded = emmetOffered && (await waitFor(`(${xText}.match(/<li><\\/li>/g) || []).length === 2 && ${xText}.includes('<ul>')`, 8000));
    const emmetText = String(await evaluate(xText)).slice(0, 80);
    await key('Escape', 'Escape', 27);
    await evaluate('window.sunday.settings.set({ emmet: false })');
    await key('End', 'End', 35, CTRL);
    await key('Enter', 'Enter', 13, 0, '\r');
    await page.send('Input.insertText', { text: 'ol>li' });
    await key(' ', 'Space', 32, CTRL);
    await sleep(2500);
    const emmetOffWhenOff = !(await evaluate(`${SUGGEST_ROWS}.some((r) => /ol>li/.test(r.textContent || ''))`));
    await key('Escape', 'Escape', 27);
    await evaluate('window.sunday.settings.set({ emmet: true })');
    record('Emmet: ul>li*2 in an HTML file is offered and expands to a list; off in Settings it is not offered',
      emmetExpanded && emmetOffWhenOff, JSON.stringify({ emmetOffered, emmetExpanded, emmetText, emmetOffWhenOff }));
    await key('s', 'KeyS', 83, CTRL);

    // SQL: Shift+Alt+F formats with sql-formatter; completion offers the file's own columns.
    await openByName('fc_q.sql');
    await clickAt('.monaco-editor .view-lines');
    await key('F', 'KeyF', 70, B_SHIFT | B_ALT);
    const sqlFormatted = await waitFor(`/^create table users \\(id int, email text\\);\\n\\nselect\\n\\s+id,\\n\\s+email\\nfrom\\n\\s+users\\nwhere\\n\\s+id = 1;/.test(${xText})`, 10000);
    const sqlText = String(await evaluate(xText)).slice(0, 120);
    await snap('02l-sql-formatted');
    await key('End', 'End', 35, CTRL);
    await key('Enter', 'Enter', 13, 0, '\r');
    await page.send('Input.insertText', { text: 'select users.' });
    const columnsOffered = await suggestUntil(/^email|email/);
    const sqlRows = String(await evaluate(`${SUGGEST_ROWS}.slice(0, 4).map((r) => r.textContent).join(' | ')`));
    await key('Escape', 'Escape', 27);
    record('SQL: Shift+Alt+F formats the file, and completion offers the columns the file declares (no database needed)',
      sqlFormatted && columnsOffered, JSON.stringify({ sqlFormatted, sqlText, columnsOffered, sqlRows }));
    await key('s', 'KeyS', 83, CTRL);
    await openByName('fc_bad.sql');
    await clickAt('.monaco-editor .view-lines');
    await key('F', 'KeyF', 70, B_SHIFT | B_ALT);
    const sqlRefused = await waitFor(`${overlayB}.includes('SQL: not formatted: Parse error')`, 8000);
    const sqlUnchanged = String(await evaluate(xText)).startsWith('select (a from t;');
    record('SQL: a file sql-formatter cannot parse is left alone, with the reason next to the cursor',
      sqlRefused && sqlUnchanged, JSON.stringify({ overlay: String(await evaluate(overlayB)).slice(0, 120), sqlUnchanged }));
    await key('Escape', 'Escape', 27);

    // markdownlint: problems are underlined with their rule; "Fix all" fixes them in one step; off in Settings, gone.
    const warnLines = `new Set([...document.querySelectorAll('.monaco-editor .squiggly-warning')].map((e) => Math.round(e.getBoundingClientRect().top))).size`;
    await openByName('fc_lint.md');
    const mdlShown = await waitFor(`${warnLines} === 2`, 20000);
    const mdlHover = await hoverSquiggleUntil('squiggly-warning', 'MD0', 30000);
    await snap('02m-markdownlint');
    const mdlFix = await quickFix('Title', 'Fix all markdownlint problems in this file', 'mdlfix');
    const mdlFixed = mdlFix.listed && (await waitFor(`${xText} === '# Title\\n\\nSome text\\n'`, 8000));
    const mdlClean = mdlFixed && (await waitFor(`${warnLines} === 0`, 15000));
    await clickAt('.monaco-editor .view-lines');
    await key('z', 'KeyZ', 90, CTRL);
    const mdlUndone = await waitFor(`${xText}.startsWith('#Title')`, 5000);
    record('markdownlint: problems in a Markdown file are underlined with their rule, and "Fix all markdownlint problems" fixes them in one undoable step',
      // The rule id once (as the code), its name once (in the message): not MD018/no-...: ... markdownlint(MD018).
      mdlShown && mdlHover.ok && (mdlHover.last.match(/MD018/g) || []).length === 1 && mdlHover.last.includes('no-missing-space-atx: No space after hash') && mdlFixed && mdlClean && mdlUndone,
      JSON.stringify({ mdlShown, hover: mdlHover.last.slice(0, 120), fix: mdlFix.listed ? mdlFixed : mdlFix.list, mdlClean, mdlUndone }));
    const mdlBack = await waitFor(`${warnLines} === 2`, 15000);
    await evaluate('window.sunday.settings.set({ markdownlint: false })');
    const mdlOff = await waitFor(`document.querySelectorAll('.monaco-editor .squiggly-warning').length === 0`, 10000);
    await evaluate('window.sunday.settings.set({ markdownlint: true })');
    const mdlOn = await waitFor(`${warnLines} === 2`, 15000);
    record('markdownlint: off in Settings its squiggles go, and on again they come back', mdlBack && mdlOff && mdlOn, JSON.stringify({ mdlBack, mdlOff, mdlOn }));
    await key('s', 'KeyS', 83, CTRL);

    // EditorConfig: the folder's .editorconfig gives tabs, and CRLF, trimmed lines and a final newline on save.
    const ecFile = join(ws, 'fc_ec', 'fc_ec_notes.txt');
    const ecOpened = await quickOpen('fc_ec_notes', 'fc_ec_notes.txt');
    await sleep(800);
    await clickAt('.monaco-editor .view-lines');
    await key('End', 'End', 35, CTRL);
    await key('Enter', 'Enter', 13, 0, '\r');
    await key('Tab', 'Tab', 9, 0, '\t');
    await page.send('Input.insertText', { text: 'c' });
    await key('s', 'KeyS', 83, CTRL);
    let ecDisk = '';
    const ecSaved = await (async () => {
      for (let i = 0; i < 20; i++) {
        ecDisk = readFileSync(ecFile, 'utf8');
        if (ecDisk === 'a\r\nb\r\n\tc\r\n') return true;
        await sleep(400);
      }
      return false;
    })();
    record("EditorConfig: a folder's .editorconfig gives a file tabs, and on save CRLF line endings, trimmed lines and a final newline",
      ecOpened && ecSaved, JSON.stringify({ ecOpened, ecDisk }));

    // Bash: F12 on a call goes to the function (bash-language-server, built in).
    await openByName('fc_run.sh');
    const bashUp = await waitFor(`(${lspNow}).startsWith('server|{ }|Language server: Bash Language Server')`, 30000);
    let bashDef = false;
    for (let i = 0; i < 4 && !bashDef; i++) {
      await clickPoint(await wordPoint('greet world', 'greet'));
      await key('F12', 'F12', 123);
      bashDef = await waitFor(`${lnColX}.startsWith('Ln 1,')`, 4000);
    }
    record('Bash: F12 on a function call goes to its definition (built-in server)', bashUp && bashDef, JSON.stringify({ status: await evaluate(lspNow), ln: await evaluate(lnColX) }));

    // MDX: a link's path completion lists the folder's files, read through Sunday. The folder
    // holds about 70 entries and the list shows a dozen, so the link starts the name, as a user types it.
    await openByName('fc_post.mdx');
    const mdxUp = await waitFor(`(${lspNow}).startsWith('server|{ }|Language server: MDX Language Server')`, 30000);
    await clickPoint(await wordPoint('See [the notes]', 'notes'));
    await key('End', 'End', 35);
    await key('ArrowLeft', 'ArrowLeft', 37);
    await key(' ', 'Space', 32, CTRL);
    const mdxPaths = await suggestUntil(/fc_spell\.md/);
    if (!mdxPaths) await sleep(1500);
    const mdxRows = String(await evaluate(`${SUGGEST_ROWS}.slice(0, 4).map((r) => r.textContent).join(' | ')`));
    await key('Escape', 'Escape', 27);
    record("MDX: a link's path completion lists the folder's files (built-in server)", mdxUp && mdxPaths, JSON.stringify({ status: await evaluate(lspNow), mdxRows }));

    // Astro: a TypeScript error in the frontmatter; the status bar asks before loading the project's plugins.
    await openByName('fc_page.astro');
    const astroUp = await waitFor(`(${lspNow}).startsWith('server|{ }|Language server: Astro Language Server')`, 30000);
    const astroHover = await hoverErrorUntil("Type 'string' is not assignable to type 'number'", 60000);
    const astroAsks = await waitFor(`((document.querySelector('.sunday-statusbar .sb-projectcode') || {}).textContent || '') === 'Astro plugins: allow?'`, 10000);
    await snap('02n-astro');
    record("Astro: a type error in the frontmatter is underlined and hover says why; the status bar asks before loading the project's plugins (built-in server)",
      astroUp && astroHover.ok && astroAsks, JSON.stringify({ status: await evaluate(lspNow), hover: astroHover.last.slice(0, 160), astroAsks }));

    // Prisma: an unknown type is underlined with the reason; Shift+Alt+F lines a model up.
    const prismaOpened = await quickOpen('fc_users', 'fc_users.prisma');
    const prismaUp = await waitFor(`(${lspNow}).startsWith('server|{ }|Language server: Prisma Language Server')`, 30000);
    const prismaHover = await hoverErrorUntil('is neither a built-in type', 60000);
    await snap('02o-prisma');
    await quickOpen('fc_posts', 'fc_posts.prisma');
    await sleep(800);
    await clickAt('.monaco-editor .view-lines');
    await key('F', 'KeyF', 70, B_SHIFT | B_ALT);
    const prismaFormatted = await waitFor(`${xText}.includes('  id    Int    @id\\n  title String @default("")')`, 15000);
    record('Prisma: an unknown type is underlined and hover says why, and Shift+Alt+F lines a model up (built-in server)',
      prismaOpened && prismaUp && prismaHover.ok && prismaFormatted,
      JSON.stringify({ status: await evaluate(lspNow), hover: prismaHover.last.slice(0, 160), prismaFormatted, text: String(await evaluate(xText)).slice(0, 120) }));
    await key('s', 'KeyS', 83, CTRL);
    await evaluate(`window.sunday.settings.set(${JSON.stringify({ autoSave: s5j.autoSave ?? false, editorFormatOnSave: s5j.editorFormatOnSave ?? false, filesTrimTrailingWhitespace: s5j.filesTrimTrailingWhitespace ?? false, filesInsertFinalNewline: s5j.filesInsertFinalNewline ?? false })})`);
  }

  // 6. Search across files
  await clickRail('Search');
  await waitFor(`!!document.querySelector('.sunday-search-input')`);
  await clickAt('.sunday-search-input');
  await page.send('Input.insertText', { text: TOKEN });
  await key('Enter', 'Enter', 13, 0, '\r');
  record(
    'search finds text across files',
    await waitFor(`[...document.querySelectorAll('.sunday-search-file')].some((f) => (f.textContent || '').includes('app.ts'))`, 10000),
  );

  // 6a. The answer came from the ripgrep Sunday ships, which honours .gitignore
  // The engine is kept as a tooltip: the summary names it only when search is degraded.
  const engineShown = await waitFor(`!!document.querySelector('.sunday-search-summary[data-engine="bundled"]')`, 5000);
  const summary = String(await evaluate(`(document.querySelector('.sunday-search-summary') || {}).textContent || 'none'`));
  const hits = String(await evaluate(`[...document.querySelectorAll('.sunday-search-file')].map((f) => f.textContent || '').join(' | ')`));
  record(
    'search uses the built-in ripgrep and skips .gitignore files',
    engineShown && !/ripgrep/i.test(summary) && !hits.includes('secret-notes'),
    !engineShown ? `engine: ${summary}` : /ripgrep/i.test(summary) ? `summary still names the engine: ${summary}` : `ignored file listed: ${hits.slice(0, 200)}`,
  );

  const viewHas = (t) => `(() => { const l = document.querySelector('.monaco-editor .view-lines'); return !!l && l.textContent.replace(/\\u00a0/g, ' ').includes(${JSON.stringify(t)}); })()`;
  const activeDirty = `!!document.querySelector('.sunday-tab.active .dirty-dot')`;

  // 6e. Search options: Match Case, Match Whole Word, regular expressions,
  // files to include; an invalid pattern says why.
  {
    const setQuery = async (text) => {
      await evaluate(`(() => { const i = document.querySelector('.sunday-search-input'); i.focus(); i.select(); })()`);
      await page.send('Input.insertText', { text });
    };
    const files = `[...document.querySelectorAll('.sunday-search-file-name')].map((e) => e.textContent).sort().join(',')`;
    const hits = (file, cls = 'sunday-search-hit') => `(() => { const f = [...document.querySelectorAll('.sunday-search-file')]
      .find((x) => (x.querySelector('.sunday-search-file-name') || {}).textContent === ${JSON.stringify(file)});
      return f ? f.querySelectorAll('.${cls}').length : -1; })()`;
    const state = async () => JSON.stringify(await evaluate(`({ files: ${files}, one: ${hits('one.txt')}, err: (document.querySelector('.sunday-search-error') || {}).textContent || '' })`));

    await setQuery('zebrafish');
    const plain = await waitFor(`${files} === 'one.txt,open.txt,two.md' && ${hits('one.txt')} === 3`, 10000);
    await clickAt('[data-toggle="caseSensitive"]');
    const cased = await waitFor(`${hits('one.txt')} === 2`, 8000); // not "Zebrafish"
    await clickAt('.sunday-search-input');
    await key('w', 'KeyW', 87, 1); // Alt+W: Match Whole Word
    const word = await waitFor(`${hits('one.txt')} === 1 && ${files} === 'one.txt,open.txt,two.md'`, 8000); // not "zebrafishes"
    await snap('06e-search-options');
    const pressed = await evaluate(`['caseSensitive', 'wholeWord'].every((k) => document.querySelector('[data-toggle="' + k + '"]').getAttribute('aria-pressed') === 'true')`);
    record('Match Case and Match Whole Word narrow the search (button and Alt+W)', plain && cased && word && pressed, await state());

    await clickAt('[data-toggle="caseSensitive"]');
    await clickAt('[data-toggle="wholeWord"]');
    await clickAt('[data-toggle="regex"]');
    await setQuery('zebra\\w+es');
    const regex = await waitFor(`${files} === 'one.txt' && ${hits('one.txt')} === 1`, 8000);
    await setQuery('zebra(');
    const invalid = await waitFor(`/Invalid regular expression/.test((document.querySelector('.sunday-search-error') || {}).textContent || '') && !document.querySelector('.sunday-search-file')`, 8000);
    record('a regular expression searches as one, and an invalid one says why', regex && invalid, await state());
    await clickAt('[data-toggle="regex"]');

    await setQuery('zebrafish');
    await waitFor(`${files} === 'one.txt,open.txt,two.md'`, 8000);
    await clickAt('.sunday-search-more');
    await waitFor(`!!document.querySelector('.sunday-search-include')`, 3000);
    await clickAt('.sunday-search-include');
    await page.send('Input.insertText', { text: 'rep/*.md' });
    const included = await waitFor(`${files} === 'two.md'`, 8000);
    await evaluate(`(() => { const i = document.querySelector('.sunday-search-include'); i.focus(); i.select(); })()`);
    await key('Delete', 'Delete', 46);
    await clickAt('.sunday-search-exclude');
    await page.send('Input.insertText', { text: '**/one.txt' });
    const excluded = await waitFor(`${files} === 'open.txt,two.md'`, 8000);
    record('files to include and exclude pick the files searched', included && excluded, await state());
    await evaluate(`(() => { const i = document.querySelector('.sunday-search-exclude'); i.focus(); i.select(); })()`);
    await key('Delete', 'Delete', 46);
    await clickAt('.sunday-search-more');
    await waitFor(`${files} === 'one.txt,open.txt,two.md'`, 8000);

    // 6f. A result opens its file with the match selected.
    await clickText('.sunday-search-file', 'two.md');
    await evaluate(`(() => { const f = [...document.querySelectorAll('.sunday-search-file')].find((x) => (x.textContent || '').includes('two.md'));
      f.querySelector('.sunday-search-row').click(); })()`);
    const atMatch = await waitFor(`(document.querySelector('.sunday-tab.active') || {}).textContent === 'two.md'
      && !!document.querySelector('.monaco-editor .selected-text')`, 8000);
    record('a search result opens its file with the match selected', atMatch, atMatch ? '' : await editorText());

    // 6g. Replace All: shows what changes, asks first (Cancel changes nothing),
    // changes files on disk and an open file in its editor (Ctrl+Z undoes it).
    await evaluate(`(() => { const f = [...document.querySelectorAll('.sunday-search-file')].find((x) => (x.textContent || '').includes('open.txt'));
      f.querySelector('.sunday-search-row').click(); })()`);
    await waitFor(`(document.querySelector('.sunday-tab.active') || {}).textContent === 'open.txt'`, 8000);
    // From the editor, Ctrl+Shift+H (Replace in Files) shows Search with Replace open.
    await clickAt('.monaco-editor .view-lines');
    await key('H', 'KeyH', 72, CTRL | 8);
    const replaceKey = await waitFor(`!!document.querySelector('.sunday-search-replace-input')
      && (document.activeElement || {}).className === 'sunday-search-input'`, 5000);
    record('Ctrl+Shift+H opens Search with Replace showing', replaceKey,
      replaceKey ? '' : String(await evaluate(`(document.activeElement || {}).className + ' | replace row ' + !!document.querySelector('.sunday-search-replace-input')`)));
    await clickAt('.sunday-search-replace-input');
    await page.send('Input.insertText', { text: 'okapi' });
    const previewed = await waitFor(`${hits('one.txt', 'sunday-search-new')} === 3 && [...document.querySelectorAll('.sunday-search-new')].every((e) => e.textContent === 'okapi')`, 8000);
    await snap('06g-replace-preview');
    const disk = (f) => readFileSync(join(ws, 'rep', f), 'utf8');
    // Opening Replace switches Smart search off, which searches again: the
    // button is greyed with a spinner until that finishes. Click when a user could.
    const replaceAllReady = `(() => { const b = document.querySelector('.sunday-search-replace-all');
      return !!b && !b.disabled && !document.querySelector('.sunday-search-spinner'); })()`;
    await waitFor(replaceAllReady, 8000);
    await clickAt('.sunday-search-replace-all'); // answered Cancel
    await sleep(1200);
    const unchanged = disk('one.txt') === 'zebrafish Zebrafish zebrafishes\n';
    await waitFor(replaceAllReady, 8000);
    await clickAt('.sunday-search-replace-all'); // answered Replace
    const notice = await waitFor(`/Replaced 5 occurrences in 3 files/.test((document.querySelector('.sunday-search-notice') || {}).textContent || '')`, 10000);
    const onDisk = disk('one.txt') === 'okapi okapi okapies\n' && disk('two.md') === 'okapi\n';
    // The open file was changed in its editor, then saved (it had no other edits).
    const inEditor = await waitFor(`${viewHas('a okapi is open')} && !${activeDirty}`, 8000);
    const openSaved = disk('open.txt') === 'a okapi is open\n';
    record(
      'Replace All asks first, then changes files on disk and open files in their editor',
      previewed && unchanged && notice && onDisk && inEditor && openSaved,
      JSON.stringify({ previewed, unchanged, notice: await evaluate(`(document.querySelector('.sunday-search-notice') || {}).textContent || ''`), one: disk('one.txt'), open: disk('open.txt'), inEditor }),
    );
    await clickAt('.monaco-editor .view-lines');
    await key('z', 'KeyZ', 90, CTRL);
    const undone = await waitFor(viewHas('a zebrafish is open'), 5000);
    await key('y', 'KeyY', 89, CTRL); // back to the saved text: the tab is clean again
    const redone = await waitFor(`${viewHas('a okapi is open')} && !${activeDirty}`, 5000);
    record('Ctrl+Z undoes Replace All in an open file', undone && redone, await editorText());
    // Leave things as they were: Replace closed, the two tabs closed.
    await clickRail('Search');
    await clickAt('.sunday-search-chevron');
    for (const name of ['two.md', 'open.txt']) {
      await evaluate(`(() => { const t = [...document.querySelectorAll('.sunday-tab')].find((x) => x.textContent === ${JSON.stringify(name)});
        if (t) t.querySelector('.tab-close').click(); })()`);
    }
  }

  // 6b–d. File watcher: changes made outside Sunday show up inside it
  await clickRail('Explorer');
  const treeHas = (name) => `[...document.querySelectorAll('.sunday-tree-row')].some((r) => (r.textContent || '').trim().endsWith(${JSON.stringify(name)}))`;
  if (!(await waitFor(treeHas('util.ts'), 1500))) await clickText('.sunday-tree-row', 'src');
  await waitFor(treeHas('util.ts'), 4000);
  writeFileSync(join(ws, 'src', 'added-later.ts'), 'export const later = 1;\n');
  record('a file created outside Sunday appears in the Explorer', await waitFor(treeHas('added-later.ts'), 8000));

  await clickText('.sunday-tree-row', 'notes.md');
  await waitFor(viewHas('first version'), 8000);
  writeFileSync(join(ws, 'notes.md'), 'second version from disk\n');
  const reloaded = await waitFor(`${viewHas('second version from disk')} && !${activeDirty}`, 8000);
  record('an open file changed on disk reloads in the editor', reloaded, reloaded ? '' : await editorText());

  await clickAt('.monaco-editor .view-lines');
  await key('End', 'End', 35, CTRL);
  await page.send('Input.insertText', { text: ' MINE' });
  await waitFor(activeDirty, 4000);
  writeFileSync(join(ws, 'notes.md'), 'third version from disk\n');
  await sleep(2000);
  const kept = await evaluate(`${viewHas('MINE')} && !${viewHas('third version')} && ${activeDirty}`);
  record('unsaved edits are kept when the file changes on disk', kept, kept ? '' : await editorText());
  await key('z', 'KeyZ', 90, CTRL); // undo the typing: the tab is clean again

  // 6h. Saving over a file another program changed asks first. Compare
  // shows both versions and can take the one on disk; Overwrite keeps yours.
  {
    await waitFor(`!${activeDirty}`, 4000);
    await key('End', 'End', 35, CTRL);
    await page.send('Input.insertText', { text: ' EDIT' });
    await waitFor(activeDirty, 4000);
    await key('s', 'KeyS', 83, CTRL); // answered Compare
    const compare = await waitFor(`(() => { const m = document.querySelector('.sunday-conflict-modal');
      const t = m ? (m.textContent || '').replace(/\\u00a0/g, ' ') : '';
      return t.includes('third version from disk') && t.includes('EDIT'); })()`, 8000);
    await snap('06h-save-conflict-compare');
    const untouched = readFileSync(join(ws, 'notes.md'), 'utf8') === 'third version from disk\n';
    await clickAt('.sunday-conflict-modal [data-choice="disk"]');
    const tookDisk = await waitFor(`!document.querySelector('.sunday-conflict-modal') && ${viewHas('third version from disk')} && !${viewHas('EDIT')} && !${activeDirty}`, 8000);
    record('saving over a file changed on disk asks; Compare can take the disk version', compare && untouched && tookDisk, await editorText());

    // No click first: after the choice, the keyboard is back in the editor.
    await key('End', 'End', 35, CTRL);
    await page.send('Input.insertText', { text: ' AGAIN' });
    await waitFor(activeDirty, 4000);
    writeFileSync(join(ws, 'notes.md'), 'fourth version from disk\n');
    await sleep(1500);
    await key('s', 'KeyS', 83, CTRL); // answered Overwrite
    const saved = await waitFor(`!${activeDirty}`, 8000);
    const text = readFileSync(join(ws, 'notes.md'), 'utf8');
    const overwritten = saved && text.startsWith('third version from disk') && text.includes('AGAIN');
    record('Overwrite saves your version over the one on disk', overwritten, readFileSync(join(ws, 'notes.md'), 'utf8'));
  }

  // 7. Source control sees the saved change
  await clickRail('Source Control');
  record(
    'source control lists the modified file',
    await waitFor(`(() => { const r = document.querySelector('.sunday-sc-root'); return !!r && (r.textContent || '').includes('app.ts'); })()`, 10000),
  );

  // 8. Git stage + commit through the IDE's git service, checked with git itself
  const commit = await evaluate(`(async () => { const s = window.sunday.git;
    const a = await s.stage(${JSON.stringify(ws)}, ['src/app.ts']);
    const c = await s.commit(${JSON.stringify(ws)}, 'feature-check commit');
    return { stage: a.ok, commit: c.ok, error: a.error || c.error || '' }; })()`);
  const log = git('log', '--oneline', '-1');
  record('git stage and commit', commit?.stage && commit?.commit && log.includes('feature-check commit'), commit?.error ?? '');
  // The commit earns the First commit badge, but the agent has not been used
  // yet: plain editing and committing must never raise a notice.
  if (!SMOKE) {
    const noisy = await waitFor(`!!document.querySelector('[data-progress-notice]')`, 3000);
    record('before the agent is used, a commit earns a badge without any notice', !noisy);
  }

  // 8b. Git blame: the status bar names who last changed the cursor's line,
  // a line typed in the editor is "not committed yet", a click shows what the
  // commit changed in the file, and the optional editor decoration (off by
  // default) shows the same after the line.
  if (!SMOKE) {
    await clickRail('Explorer');
    await waitFor(`[...document.querySelectorAll('.sunday-tree-row')].some((r) => (r.textContent || '').trim() === 'blame_me.txt')`, 8000);
    await clickText('.sunday-tree-row', 'blame_me.txt');
    await waitFor(`((document.querySelector('.sunday-tab.active') || {}).textContent || '').includes('blame_me.txt')`, 8000);
    await sleep(400);
    await clickAt('.monaco-editor .view-lines');
    await key('Home', 'Home', 36, CTRL);
    const blameText = `((document.querySelector('.sunday-statusbar .sb-blame') || {}).textContent || '')`;
    const blameShown = await waitFor(`${blameText}.startsWith('feature-check, ')`, 10000);
    const blameTip = String(await evaluate(`(document.querySelector('.sunday-statusbar .sb-blame') || {}).title || ''`));
    record(
      'git blame: the status bar names who last changed the line, with the commit on hover',
      blameShown && blameTip.startsWith('fixture\n'),
      blameShown ? JSON.stringify(blameTip.slice(0, 160)) : String(await evaluate(blameText)) || 'no blame item',
    );
    await page.send('Input.insertText', { text: 'fresh line\n' });
    await key('ArrowUp', 'ArrowUp', 38);
    const freshLine = await waitFor(`${blameText} === 'You, not committed yet'`, 10000);
    record('git blame: a line typed in the editor is not committed yet', freshLine, String(await evaluate(blameText)));
    await key('ArrowDown', 'ArrowDown', 40);
    await waitFor(`${blameText}.startsWith('feature-check, ')`, 10000);
    await clickAt('.sunday-statusbar .sb-blame');
    const commitDiff = await waitFor(`((document.querySelector('.sunday-diff-modal .sunday-diff-title') || {}).textContent || '').endsWith(' · fixture · blame_me.txt')
      && [...document.querySelectorAll('.sunday-diff-modal .modified .view-line')].some((l) => (l.textContent || '').replace(/\u00a0/g, ' ').includes('blamed line one'))`, 10000);
    await snap('08b-blame-commit-diff');
    record(
      'git blame: a click shows what that commit changed in the file',
      commitDiff,
      commitDiff ? '' : String(await evaluate(`(document.querySelector('.sunday-diff-modal') || {}).textContent || 'no diff'`)).slice(0, 200),
    );
    await key('Escape', 'Escape', 27);
    await waitFor(`!document.querySelector('.sunday-diff-modal')`, 3000);
    // Monaco draws the spaces of injected text as no-break spaces.
    const inlineText = `((document.querySelector('.monaco-editor .sunday-blame-inline') || {}).textContent || '').replace(/\u00a0/g, ' ')`;
    const inlineOffByDefault = !(await evaluate(`!!document.querySelector('.monaco-editor .sunday-blame-inline')`));
    await evaluate('window.sunday.settings.set({ gitBlameEditorDecoration: true })');
    const inlineShown = await waitFor(`${inlineText}.startsWith('feature-check, ') && ${inlineText}.endsWith(' • fixture')`, 10000);
    await snap('08b-blame-inline');
    const inlineSeen = String(await evaluate(inlineText));
    await evaluate('window.sunday.settings.set({ gitBlameEditorDecoration: false })');
    const inlineCleared = await waitFor(`!document.querySelector('.monaco-editor .sunday-blame-inline')`, 5000);
    record(
      "git blame: the editor decoration is off by default; turned on, it shows the line's author and commit after the line",
      inlineOffByDefault && inlineShown && inlineCleared,
      `off by default: ${inlineOffByDefault}, shown: ${JSON.stringify(inlineSeen)}, cleared: ${inlineCleared}`,
    );
    await key('z', 'KeyZ', 90, CTRL);
  }

  // 8c. Explorer > TIMELINE: the open file's commits, newest first and across
  // its rename; a row opens the file before and after that commit.
  if (!SMOKE) {
    await clickRail('Explorer');
    await waitFor(`[...document.querySelectorAll('.sunday-tree-row')].some((r) => (r.textContent || '').trim() === 'timeline_me.txt')`, 8000);
    await clickText('.sunday-tree-row', 'timeline_me.txt');
    await waitFor(`((document.querySelector('.sunday-tab.active') || {}).textContent || '').includes('timeline_me.txt')`, 8000);
    const tlCollapsed = await evaluate(`(document.querySelector('.sunday-timeline-header') || {}).getAttribute?.('aria-expanded') === 'false' && !document.querySelector('.sunday-timeline-row')`);
    await clickAt('.sunday-timeline-header');
    const tlRows = `[...document.querySelectorAll('.sunday-timeline-row')].map((r) => r.querySelector('.t-title').textContent + ' | ' + r.querySelector('.t-detail').textContent)`;
    const tlListed = await waitFor(`(() => { const r = ${tlRows}; return r.length === 3
      && r[0].startsWith('Rename to timeline_me.txt | feature-check · ') && r[0].endsWith(' · renamed from tl_old.txt')
      && r[1].startsWith('Edit the timeline file | feature-check · ')
      && r[2].startsWith('Start the timeline file | ') && r[2].endsWith(' · added'); })()`, 10000);
    record(
      "Timeline (Explorer) lists the open file's commits, newest first, across a rename (collapsed until opened)",
      tlCollapsed && tlListed,
      `collapsed first: ${tlCollapsed}; rows: ${JSON.stringify(await evaluate(tlRows))}`,
    );
    await clickText('.sunday-timeline-row .t-title', 'Edit the timeline file');
    const sideText = (side) => `[...document.querySelectorAll('.sunday-diff-modal .${side} .view-line')].map((l) => (l.textContent || '').replace(/\\u00a0/g, ' ')).join('|')`;
    const tlDiff = await waitFor(`((document.querySelector('.sunday-diff-modal .sunday-diff-title') || {}).textContent || '').endsWith(' · Edit the timeline file · timeline_me.txt')
      && ${sideText('original')}.includes('first version') && ${sideText('modified')}.includes('second version')`, 10000);
    await snap('08c-timeline-diff');
    record(
      'Timeline: a commit opens the file before and after it',
      tlDiff,
      tlDiff ? '' : String(await evaluate(`(document.querySelector('.sunday-diff-modal') || {}).textContent || 'no diff'`)).slice(0, 200),
    );
    await key('Escape', 'Escape', 27);
    await waitFor(`!document.querySelector('.sunday-diff-modal')`, 3000);
    await snap('08c-timeline');
    await clickAt('.sunday-timeline-header');
  }

  // 8d. Merge conflicts: above a block, Accept Current / Incoming / Both
  // (CodeLens, as VS Code); the two sides coloured; accepting leaves the chosen
  // side and no markers, and Ctrl+Z puts the block back.
  if (!SMOKE) {
    await clickRail('Explorer');
    await waitFor(`[...document.querySelectorAll('.sunday-tree-row')].some((r) => (r.textContent || '').trim() === 'conflict_me.txt')`, 8000);
    await clickText('.sunday-tree-row', 'conflict_me.txt');
    await waitFor(`((document.querySelector('.sunday-tab.active') || {}).textContent || '').includes('conflict_me.txt')`, 8000);
    const lensText = `[...document.querySelectorAll('.monaco-editor .codelens-decoration a')].map((a) => (a.textContent || '').replace(/\\u00a0/g, ' ').trim())`;
    const lensesShown = await waitFor(`JSON.stringify(${lensText}) === JSON.stringify(['Accept Current Change', 'Accept Incoming Change', 'Accept Both Changes'])`, 10000);
    const coloured = await waitFor(`!!document.querySelector('.monaco-editor .sunday-merge-current-header') && !!document.querySelector('.monaco-editor .sunday-merge-incoming')
      && !!document.querySelector('.monaco-editor .sunday-merge-incoming-header')
      && (() => { const t = [...document.querySelectorAll('.monaco-editor .sunday-merge-label')].map((e) => (e.textContent || '').replace(/\u00a0/g, ' ').trim()).sort().join('|'); return t === '(Current Change)|(Incoming Change)'; })()`, 5000);
    await snap('08d-merge-conflict');
    record(
      'merge conflicts: Accept Current / Incoming / Both above the block, and both sides coloured',
      lensesShown && coloured,
      `lenses: ${JSON.stringify(await evaluate(lensText))}, coloured: ${coloured}`,
    );
    const viewText = `[...document.querySelectorAll('.monaco-editor .view-line')].map((l) => ({ top: parseFloat(l.style.top) || 0, t: (l.textContent || '').replace(/\\u00a0/g, ' ') })).sort((a, b) => a.top - b.top).map((l) => l.t).join('|')`;
    // A real mouse click: Monaco runs a CodeLens command from its own mouse
    // handling, not from a DOM click event.
    const lensAt = await evaluate(`(() => { const a = [...document.querySelectorAll('.monaco-editor .codelens-decoration a')].find((x) => (x.textContent || '').includes('Accept Incoming Change'));
      if (!a) return null; const r = a.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (lensAt) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.send('Input.dispatchMouseEvent', { type, x: lensAt.x, y: lensAt.y, button: 'left', clickCount: 1 });
      }
    }
    const resolved = await waitFor(`${viewText}.startsWith('before|theirs line|after') && !document.querySelector('.monaco-editor .sunday-merge-current-header')
      && !document.querySelector('.monaco-editor .codelens-decoration a')`, 8000);
    const afterAccept = String(await evaluate(viewText));
    await clickAt('.monaco-editor .view-lines');
    await key('z', 'KeyZ', 90, CTRL);
    const undone = await waitFor(`${viewText}.includes('<<<<<<< HEAD') && ${viewText}.includes('>>>>>>> feature')`, 5000);
    record(
      'merge conflicts: Accept Incoming Change keeps their side with no markers, and Ctrl+Z puts the block back',
      resolved && undone,
      `after accept: ${JSON.stringify(afterAccept)}, undone: ${undone}`,
    );
  }

  // 8e. Testing: the folder's pytest tests are found, Run All shows two passed
  // and one failed with its message, and a test's name opens it at its line.
  const pytestHere = pytestOnPath();
  if (!SMOKE && pytestHere) {
    await clickRail('Testing');
    const tStatus = `((document.querySelector('.sunday-testing-status') || {}).textContent || '')`;
    const found = await waitFor(`${tStatus} === 'pytest · 3 tests'`, 30000);
    await clickAt('.sunday-testing-root button[aria-label="Run All Tests"]');
    const ranAll = await waitFor(`${tStatus} === 'pytest · 2 passed · 1 failed'
      && (document.querySelector('.sunday-test-case[data-name="test_discount_on_purpose"]') || {}).dataset?.status === 'failed'
      && ((document.querySelector('.sunday-test-case[data-name="test_discount_on_purpose"] .sunday-test-failure') || {}).textContent || '').includes('assert 10 == 9')
      && !/#x1B|\u001b/.test((document.querySelector('.sunday-test-failure') || {}).textContent || '')`, 60000);
    await snap('08e-testing');
    record(
      "Testing: finds the folder's pytest tests; Run All shows two passed and one failed, with its message",
      found && ranAll,
      `found: ${found}; status: ${JSON.stringify(await evaluate(tStatus))}; failure: ${JSON.stringify(String(await evaluate(`(document.querySelector('.sunday-test-failure') || {}).textContent || ''`)).slice(0, 120))}`,
    );
    await clickText('.sunday-test-case[data-name="test_discount_on_purpose"] .sunday-test-name', 'test_discount_on_purpose');
    const opened = await waitFor(`((document.querySelector('.sunday-tab.active') || {}).textContent || '').includes('test_shop.py')
      && [...document.querySelectorAll('.sunday-statusbar .sb-item')].some((e) => (e.textContent || '').trim().startsWith('Ln 10,'))`, 8000);
    record("Testing: a test's name opens its file at the test", opened, String(await evaluate(`[...document.querySelectorAll('.sunday-statusbar .sb-item')].map((e) => e.textContent).join(' | ')`)));

    // Rank: the run above was this folder's first, its baseline. Fix the
    // failing test and add one, as a user would, then run again: +20 for
    // the fix and +10 for the new test (the Rank tab is checked in 12c).
    writeFileSync(join(ws, 'test_shop.py'), [
      'def total(prices):',
      '    return sum(prices)',
      '',
      'def test_total():',
      '    assert total([1, 2]) == 3',
      '',
      'def test_empty():',
      '    assert total([]) == 0',
      '',
      'def test_discount_on_purpose():',
      '    assert total([10]) == 10',
      '',
      'def test_tax_free():',
      '    assert total([1]) == 1',
      '',
    ].join('\n'));
    await clickAt('.sunday-testing-root button[aria-label="Find Tests Again"]');
    const foundNew = await waitFor(`!!document.querySelector('.sunday-test-case[data-name="test_tax_free"]')`, 30000);
    await clickAt('.sunday-testing-root button[aria-label="Run All Tests"]');
    rankRunDone = foundNew && (await waitFor(`${tStatus} === 'pytest · 4 passed'`, 60000));
    record('Testing: after fixing the failing test and adding one, Find Tests Again lists it and Run All shows four passed', rankRunDone, JSON.stringify(await evaluate(tStatus)));
  } else if (!SMOKE) {
    console.log('NOTE  Testing check skipped: no Python with pytest on PATH');
  }

  // Palette helper for the Batch 3 checks: type a command's title and run it.
  const runCommand = async (title) => {
    await key('P', 'KeyP', 80, CTRL | 8);
    await waitFor(`document.activeElement === document.querySelector('.sunday-palette input')`, 5000);
    await page.send('Input.insertText', { text: title });
    await sleep(250);
    await key('Enter', 'Enter', 13, 0, '\r');
  };

  // 8f. Git Graph, driven like a user: Command Palette > "Git: View Git Graph"
  // opens a panel tab with every commit of every branch, newest first, with
  // HEAD, branch and tag labels; a commit shows its message and files, and a
  // file opens its diff for that commit.
  if (!SMOKE) {
    git('branch', 'fc-side', 'HEAD~2');
    git('tag', 'fc-v1', 'HEAD~1');
    const latest = git('log', '-1', '--format=%s').trim();
    const total = Number(git('rev-list', '--all', '--count').trim());
    await runCommand('View Git Graph');
    const rows = `[...document.querySelectorAll('.sunday-graph .g-row[data-sha]')]`;
    const listed = await waitFor(`!!document.querySelector('.sunday-panel-view.active[data-view="graph"]') && ${rows}.length === ${total}
      && ((${rows}[0] || {}).querySelector?.('.g-subject') || {}).textContent === ${JSON.stringify(latest)}`, 15000);
    const refs = String(await evaluate(`[...document.querySelectorAll('.sunday-graph .g-ref')].map((e) => e.className.replace('g-ref ', '') + ':' + (e.textContent || '').trim()).sort().join('|')`));
    record(
      'Git Graph (Command Palette) lists every commit of every branch, newest first, with HEAD, branch and tag labels',
      listed && refs === 'branch:fc-side|head:main|tag:fc-v1',
      JSON.stringify({ listed, total, shown: await evaluate(`${rows}.length`), refs }),
    );
    await clickText('.sunday-graph .g-row', 'Edit the timeline file');
    const sideSha = git('rev-parse', 'fc-side').trim();
    const files = await waitFor(`!!document.querySelector('.sunday-graph .g-meta[data-sha="${sideSha}"]')
      && ((document.querySelector('.sunday-graph .g-meta') || {}).textContent || '').includes('fc@example.invalid')
      && !!document.querySelector('.sunday-graph .g-file[data-file="tl_old.txt"]')`, 10000);
    // A one-line message: its subject is in the row only, not said again in the details.
    const subjectOnce = await evaluate(`(document.querySelector('.sunday-graph').textContent.match(/Edit the timeline file/g) || []).length === 1`);
    await snap('08f-git-graph');
    await clickAt('.sunday-graph .g-file[data-file="tl_old.txt"]');
    const side = (s) => `[...document.querySelectorAll('.sunday-diff-modal .${s} .view-line')].map((l) => (l.textContent || '').replace(/\\u00a0/g, ' ')).join('|')`;
    const graphDiff = await waitFor(`${side('original')}.includes('first version') && ${side('modified')}.includes('second version')`, 10000);
    record(
      "Git Graph: a commit opens its hash, email, parent and changed files without repeating its row, and a file opens its diff for that commit",
      files && subjectOnce && graphDiff,
      JSON.stringify({ files, subjectOnce, graphDiff }),
    );
    await key('Escape', 'Escape', 27);
    await waitFor(`!document.querySelector('.sunday-diff-modal')`, 3000);
  }

  // 8g. REST Client, built in: "Send Request" above each request of a .http
  // file sends it (from the app, not the page) and the Response tab shows the
  // answer; {{$processEnv}} is refused and nothing is sent.
  if (!SMOKE) {
    const { createServer: createHttpServer } = await import('node:http');
    const hits = [];
    const api = createHttpServer((req, res) => {
      hits.push(req.url);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ path: req.url, check: req.headers['x-check'] ?? null }));
    });
    await new Promise((r) => api.listen(0, '127.0.0.1', r));
    const port = api.address().port;
    writeFileSync(join(ws, 'fc_api.http'), `@who = sunday

### hello
GET http://127.0.0.1:${port}/hello?name={{who}}
X-Check: yes

### env
GET http://127.0.0.1:${port}/env?home={{$processEnv HOME}}
`);
    await clickRail('Explorer');
    await openByName('fc_api.http');
    const lenses = `[...document.querySelectorAll('.monaco-editor .codelens-decoration a')].filter((a) => (a.textContent || '').includes('Send Request'))`;
    const lensShown = await waitFor(`${lenses}.length === 2`, 10000);
    const at = await evaluate(`(() => { const a = ${lenses}[0]; if (!a) return null; const r = a.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (at) for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
    const pre = `((document.querySelector('.sunday-http-pre') || {}).textContent || '')`;
    const answered = await waitFor(`!!document.querySelector('.sunday-panel-view.active[data-view="http"]') && !!document.querySelector('.sunday-http [data-http-status="200"]')
      && ${pre}.includes('"path": "/hello?name=sunday"') && ${pre}.includes('"check": "yes"')`, 15000);
    await snap('08g-rest-client');
    record(
      'REST Client: "Send Request" above a request in a .http file sends it with its variables and headers, and the Response tab shows the answer',
      lensShown && answered && hits.length === 1,
      JSON.stringify({ lensShown, answered, hits, body: String(await evaluate(pre)).slice(0, 120) }),
    );
    const envAt = await wordPoint('/env?home', 'env');
    if (envAt) for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: envAt.x, y: envAt.y, button: 'left', clickCount: 1 });
    await key('r', 'KeyR', 82, CTRL | 1);
    const refused = await waitFor(`((document.querySelector('.sunday-http-error') || {}).textContent || '').includes('does not put your environment variables')`, 8000);
    await sleep(500);
    record(
      'REST Client: Ctrl+Alt+R sends the request at the cursor; {{$processEnv}} is refused with the reason, and nothing is sent',
      refused && hits.length === 1 && !hits.some((h) => h.startsWith('/env')),
      JSON.stringify({ refused, hits, error: String(await evaluate(`(document.querySelector('.sunday-http-error') || {}).textContent || ''`)).slice(0, 140) }),
    );
    api.close();
  }

  // 8h. Material file icons (Settings > File Icon Theme): Explorer rows and the
  // active tab get the icon for their name or extension, every icon loads (in
  // the packaged app too); back on Sunday's icons the badges return.
  if (!SMOKE) {
    await clickRail('Explorer');
    await evaluate("window.sunday.settings.set({ fileIconTheme: 'material' })");
    const imgs = `[...document.querySelectorAll('.sunday-tree-row img.sunday-file-icon[data-file-icon="material"]')]`;
    const shown = await waitFor(`${imgs}.length >= 10 && ${imgs}.every((i) => i.complete && i.naturalWidth > 0) && !document.querySelector('.sunday-tree-row .file-badge')`, 15000);
    const iconOf = (name) => evaluate(`(() => { const row = [...document.querySelectorAll('.sunday-tree-row')].find((r) => ((r.querySelector('.name') || {}).textContent || '').trim() === ${JSON.stringify(name)});
      const img = row && row.querySelector('img.sunday-file-icon'); return img ? img.getAttribute('src').split('/').pop() : null; })()`);
    const got = { Dockerfile: await iconOf('Dockerfile'), 'calc.py': await iconOf('calc.py'), 'fc_page.astro': await iconOf('fc_page.astro'), 'fc_api.http': await iconOf('fc_api.http') };
    const want = { Dockerfile: 'docker.svg', 'calc.py': 'python.svg', 'fc_page.astro': 'astro.svg', 'fc_api.http': 'http.svg' };
    const tabIcon = await evaluate(`(() => { const i = document.querySelector('.sunday-tab.active img.sunday-file-icon'); return i && i.complete && i.naturalWidth > 0 ? i.getAttribute('src').split('/').pop() : null; })()`);
    await snap('08h-material-icons');
    record(
      'Material file icons: Explorer rows and the active tab get the icon for their name or extension, and every icon loads',
      shown && JSON.stringify(got) === JSON.stringify(want) && tabIcon === 'http.svg',
      JSON.stringify({ shown, count: await evaluate(`${imgs}.length`), got, tabIcon }),
    );
    await evaluate("window.sunday.settings.set({ fileIconTheme: 'sunday' })");
    const back = await waitFor(`!document.querySelector('img.sunday-file-icon') && [...document.querySelectorAll('.sunday-tree-row .file-badge')].some((b) => (b.textContent || '').trim() === 'HTTP')`, 8000);
    record("back on Sunday's own icons, every file shows its badge again (HTTP for a .http file)", back, String(back));
  }

  // 9. Command palette opens, lists commands, closes
  await key('P', 'KeyP', 80, CTRL | 8);
  const paletteOpen = await waitFor(`document.querySelectorAll('.sunday-palette-item').length >= 5`);
  const paletteCount = await evaluate(`document.querySelectorAll('.sunday-palette-item').length`);
  // Escape must close it even when the search box does not have focus.
  await evaluate(`document.activeElement && document.activeElement.blur()`);
  await key('Escape', 'Escape', 27);
  const paletteClosed = await waitFor(`!document.querySelector('.sunday-palette-item')`, 3000);
  record('command palette opens and closes', paletteOpen && paletteClosed, `${paletteCount} commands`);

  // 9b. Privacy: the startup update check is on by default and can be turned
  // off; the choice is saved to ~/.sunday-ide/settings.json.
  const upd = await evaluate(`(async () => { const s = window.sunday.settings;
    const before = (await s.get()).checkForUpdatesOnStartup;
    await s.set({ checkForUpdatesOnStartup: false });
    const after = (await s.get()).checkForUpdatesOnStartup;
    return { before, after }; })()`);
  const savedFile = join(home, '.sunday-ide', 'settings.json');
  const updSaved = existsSync(savedFile) ? JSON.parse(readFileSync(savedFile, "utf8")).checkForUpdatesOnStartup : undefined;
  record('update check can be turned off and is saved', upd?.before === true && upd?.after === false && updSaved === false, JSON.stringify({ ...upd, saved: updSaved }));

  // 9c. Colour themes: Ctrl+K Ctrl+T opens the picker; arrows preview on the
  // chrome, the editor and the terminal; Escape restores; Enter saves.
  {
    const bgOf = (sel) => `(() => { const el = document.querySelector('${sel}'); return el ? getComputedStyle(el).backgroundColor : null; })()`;
    const editorBg = bgOf('.monaco-editor .monaco-editor-background');
    const chromeVar = `getComputedStyle(document.documentElement).getPropertyValue('--sunday-bg').trim()`;
    // Open the terminal panel so the check can see xterm follow the theme too.
    await key('`', 'Backquote', 192, CTRL);
    await waitFor(`!!document.querySelector('.xterm-viewport')`, 8000);
    const termBg = bgOf('.xterm .xterm-scrollable-element');
    const before = { theme: await evaluate('document.documentElement.dataset.theme'), editor: await evaluate(editorBg), term: await evaluate(termBg) };
    await clickAt('.monaco-editor .view-lines');
    await key('k', 'KeyK', 75, CTRL);
    await key('t', 'KeyT', 84, CTRL);
    const pickerOpen = await waitFor(`document.querySelectorAll('[data-theme-option]').length >= 7`, 5000);
    // A user sees the list before pressing a key: wait until it has focus.
    await waitFor(`!!document.activeElement?.closest('[aria-label="Themes"]')`, 3000);
    await key('ArrowDown', 'ArrowDown', 40);
    await sleep(300);
    const preview = { theme: await evaluate('document.documentElement.dataset.theme'), editor: await evaluate(editorBg), term: await evaluate(termBg), chrome: await evaluate(chromeVar) };
    // While a light theme is previewed, the other names in the list must stay readable.
    const contrast = await evaluate(`(() => {
      const rgb = (c) => (c.match(/[\\d.]+/g) || []).slice(0, 3).map(Number);
      const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const box = document.querySelector('.sunday-theme-picker');
      const item = document.querySelector('.sunday-theme-picker .sunday-palette-item:not(.active) .sunday-palette-title');
      if (!box || !item) return 0;
      const a = lum(rgb(getComputedStyle(item).color)), b = lum(rgb(getComputedStyle(box).backgroundColor));
      return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 10) / 10; })()`);
    await snap('03-theme-picker-light-preview');
    record('the theme picker stays readable while a light theme is previewed', preview.theme === 'sunday-light' && contrast >= 4.5, `${preview.theme} contrast ${contrast}:1`);
    await key('Escape', 'Escape', 27);
    await waitFor(`!document.querySelector('[data-theme-option]')`, 3000);
    await sleep(200);
    const restored = { theme: await evaluate('document.documentElement.dataset.theme'), editor: await evaluate(editorBg) };
    const savedAfterEsc = existsSync(savedFile) ? JSON.parse(readFileSync(savedFile, 'utf8')).theme : undefined;
    record(
      'Ctrl+K Ctrl+T previews a theme on chrome, editor and terminal; Esc restores',
      pickerOpen && preview.theme !== before.theme && preview.editor !== before.editor && preview.term !== before.term &&
        restored.theme === before.theme && restored.editor === before.editor && savedAfterEsc !== preview.theme,
      JSON.stringify({ pickerOpen, before, preview, restored, savedAfterEsc }),
    );

    // Pick Sunday Ocean from the palette command and keep it with Enter.
    await key('P', 'KeyP', 80, CTRL | 8);
    await waitFor(`document.activeElement === document.querySelector('.sunday-palette input')`, 5000);
    await page.send('Input.insertText', { text: 'Color Theme' });
    await sleep(200);
    await key('Enter', 'Enter', 13, 0, '\r');
    await waitFor(`!!document.querySelector('[data-theme-option="sunday-ocean"]')`, 5000);
    for (let i = 0; i < 8 && (await evaluate(`document.querySelector('[data-theme-option][aria-selected="true"]')?.dataset.themeOption`)) !== 'sunday-ocean'; i++) {
      await key('ArrowDown', 'ArrowDown', 40);
      await sleep(120);
    }
    await key('Enter', 'Enter', 13, 0, '\r');
    const kept = await waitFor(`document.documentElement.dataset.theme === 'sunday-ocean' && !document.querySelector('[data-theme-option]')`, 5000);
    await sleep(300);
    const oceanEditor = await evaluate(editorBg);
    const oceanTerm = await evaluate(termBg);
    const savedTheme = existsSync(savedFile) ? JSON.parse(readFileSync(savedFile, 'utf8')).theme : undefined;
    record(
      'choosing a theme with Enter applies it everywhere and saves it',
      kept && savedTheme === 'sunday-ocean' && oceanEditor === 'rgb(14, 29, 34)' && oceanTerm === 'rgb(10, 22, 26)',
      JSON.stringify({ kept, savedTheme, oceanEditor, oceanTerm }),
    );
    await key('`', 'Backquote', 192, CTRL);
  }

  // 9c-2. Dracula and One Dark Pro ship with Sunday: the picker lists them with
  // their authors; choosing one paints the editor and the chrome in its colours.
  if (!SMOKE) {
    const editorBg = `(() => { const el = document.querySelector('.monaco-editor .monaco-editor-background'); return el ? getComputedStyle(el).backgroundColor : null; })()`;
    const accentVar = `getComputedStyle(document.documentElement).getPropertyValue('--sunday-accent').trim().toLowerCase()`;
    const savedTheme = () => (existsSync(savedFile) ? JSON.parse(readFileSync(savedFile, 'utf8')).theme : undefined);
    const choose = async (id) => {
      await runCommand('Color Theme');
      await waitFor(`!!document.querySelector('[data-theme-option="${id}"]')`, 5000);
      const credit = String(await evaluate(`(document.querySelector('[data-theme-option="${id}"]') || {}).textContent || ''`));
      for (let i = 0; i < 14 && (await evaluate(`document.querySelector('[data-theme-option][aria-selected="true"]')?.dataset.themeOption`)) !== id; i++) {
        await key('ArrowDown', 'ArrowDown', 40);
        await sleep(100);
      }
      await key('Enter', 'Enter', 13, 0, '\r');
      const applied = await waitFor(`document.documentElement.dataset.theme === '${id}' && !document.querySelector('[data-theme-option]')`, 5000);
      await sleep(300);
      return { credit, applied, editor: await evaluate(editorBg), accent: await evaluate(accentVar), saved: savedTheme() };
    };
    const themeBefore = savedTheme() ?? 'sunday-dark';
    const dracula = await choose('dracula');
    await snap('09c-dracula');
    const oneDark = await choose('one-dark-pro');
    record(
      "Dracula and One Dark Pro are in the theme picker with their authors' names; choosing one paints the editor and the chrome and is saved",
      dracula.applied && dracula.credit.includes('Dracula Theme · dark') && dracula.editor === 'rgb(40, 42, 54)' && dracula.accent === '#bd93f9' && dracula.saved === 'dracula'
        && oneDark.applied && oneDark.credit.includes('Binaryify · dark') && oneDark.editor === 'rgb(40, 44, 52)' && oneDark.accent === '#61afef' && oneDark.saved === 'one-dark-pro',
      JSON.stringify({ dracula, oneDark }),
    );
    await evaluate(`window.sunday.settings.set({ theme: ${JSON.stringify(themeBefore)} })`);
    await waitFor(`document.documentElement.dataset.theme === ${JSON.stringify(themeBefore)}`, 5000);
  }

  // 9d. Settings: Ctrl+, opens the settings window, Esc closes it.
  {
    await key(',', 'Comma', 188, CTRL);
    const open = await waitFor(`!!document.querySelector('[role="dialog"][aria-label="Sunday settings"] .sunday-settings-body')`, 5000);
    await sleep(400);
    await snap('07-settings');
    await key('Escape', 'Escape', 27);
    const closed = await waitFor(`!document.querySelector('[aria-label="Sunday settings"]')`, 5000);
    record('Ctrl+, opens Settings and Esc closes it', open && closed, JSON.stringify({ open, closed }));
  }

  // Ctrl+` as in VS Code: with the panel left on Problems it shows the
  // terminal (not Problems again); a second Ctrl+` hides the panel.
  if (!SMOKE) {
    const panelInfo = `(() => { const p = document.querySelector('.sunday-panel'); const v = document.querySelector('.sunday-panel-view.active');
      return (p && !p.classList.contains('sunday-panel-closed') ? 'open' : 'closed') + '|' + (v ? v.dataset.view : '-')
        + '|' + [...document.querySelectorAll('.sunday-panel .xterm')].some((x) => x.offsetWidth > 0); })()`;
    await key('M', 'KeyM', 77, CTRL | 8);
    const onProblems = await waitFor(`(${panelInfo}).startsWith('open|problems')`, 5000);
    await key('`', 'Backquote', 192, CTRL);
    const toTerminal = await waitFor(`(${panelInfo}) === 'open|terminal|true'`, 8000);
    await key('`', 'Backquote', 192, CTRL);
    const hidden = await waitFor(`(${panelInfo}).startsWith('closed|')`, 5000);
    record('with the panel on Problems, Ctrl+` shows the terminal, and Ctrl+` again hides the panel', onProblems && toTerminal && hidden,
      JSON.stringify({ onProblems, toTerminal, hidden, now: await evaluate(panelInfo) }));
  }

  const ptyOut = await evaluate(`(async () => {
    const p = window.sunday.pty; let buf = '';
    const off = p.onData((d) => { if (d.id === 'fc') buf += d.data; });
    const r = await p.spawn('fc', ${JSON.stringify(ws)}, 100, 30);
    if (!r.ok) { off(); return 'spawn failed: ' + r.error; }
    await new Promise((res) => setTimeout(res, 1500));
    await p.write('fc', 'echo FC_PTY_' + 'OK\\r');
    for (let i = 0; i < 40 && !buf.includes('FC_PTY_OK'); i++) await new Promise((res) => setTimeout(res, 150));
    await p.kill('fc'); off(); return buf.includes('FC_PTY_OK') ? 'ok' : 'no output: ' + buf.slice(-120);
  })()`);
  record('terminal runs a command', ptyOut === 'ok', ptyOut === 'ok' ? '' : String(ptyOut));

  // 10b–d. Debugging through js-debug, driven like a user: gutter
  // breakpoint, Debug button, paused line + variables, F10, Continue.
  await clickRail('Explorer');
  await waitFor(`[...document.querySelectorAll('.sunday-tree-row')].some((r) => (r.textContent || '').includes('calc.js'))`);
  await clickText('.sunday-tree-row', 'calc.js');
  await waitFor(`[...document.querySelectorAll('.monaco-editor .view-line')].some((l) => (l.textContent || '').includes('twice'))`, 12000);
  const gutter = await evaluate(`(() => {
    const line = [...document.querySelectorAll('.monaco-editor .view-line')].find((l) => { const t = l.textContent || ''; return t.includes('const') && t.includes('twice'); });
    const glyph = document.querySelector('.monaco-editor .margin .glyph-margin') || document.querySelector('.monaco-editor .margin');
    if (!line || !glyph) return null;
    const l = line.getBoundingClientRect(); const g = glyph.getBoundingClientRect();
    return { x: g.left + 8, y: l.top + l.height / 2 }; })()`);
  if (gutter) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await page.send('Input.dispatchMouseEvent', { type, x: gutter.x, y: gutter.y, button: 'left', clickCount: 1 });
    }
  }
  const bpShown = await waitFor(`!!document.querySelector('.monaco-editor .sunday-bp-glyph')`, 3000);
  await clickRail('Run & Debug');
  await waitFor(`!!document.querySelector('.sunday-debug-input')`);
  await clickAt('.sunday-debug-input');
  await page.send('Input.insertText', { text: 'calc.js' });
  if (NO_NODE) {
    // Without Node.js: Debug runs on Sunday's own runtime through the wrapper,
    // stops at the breakpoint and runs to the end; Run still works too.
    await clickAt('.sunday-debug-run');
    const nnVar = `(() => { const r = document.querySelector('.sunday-debug-var[data-name="n"] .var-value'); return r ? r.textContent : null; })()`;
    const nnPaused = await waitFor(`!!document.querySelector('.monaco-editor .sunday-paused-line') && ${nnVar} === '21' && ((document.querySelector('.sunday-debug-console') || {}).textContent || '').includes("Sunday's built-in Node.js")`, 40000);
    record(
      "without Node.js, Debug stops at a breakpoint on Sunday's own runtime",
      bpShown && nnPaused,
      bpShown ? (nnPaused ? '' : (await evaluate(`(document.querySelector('.sunday-debug-root') || {}).textContent || ''`)).slice(0, 300)) : 'no breakpoint glyph after the gutter click',
    );
    await clickAt('.sunday-debug-toolbar .dbg-tool[aria-label="Continue"]');
    const nnEnded = await waitFor(`(() => { const c = document.querySelector('.sunday-debug-console'); const s = document.querySelector('.sunday-debug-status');
      return !!c && c.textContent.includes('FC_DEBUG_42') && !!s && s.textContent === 'Idle'; })()`, 20000);
    record("without Node.js, the debugged program runs to the end", nnEnded, nnEnded ? '' : await evaluate(`(document.querySelector('.sunday-debug-console') || {}).textContent || ''`));
    await clickAt('.sunday-debug-run-nodebug');
    const ran = await waitFor(`(() => { const c = document.querySelector('.sunday-debug-console'); const st = document.querySelector('.sunday-debug-status');
      return !!c && c.textContent.includes('FC_DEBUG_42') && c.textContent.includes("Sunday's built-in Node.js") && !!st && st.textContent === 'Idle'; })()`, 20000);
    record('without Node.js, Run uses the built-in Node', ran, ran ? '' : await evaluate(`(document.querySelector('.sunday-debug-console') || {}).textContent || ''`));
  } else {
  await clickAt('.sunday-debug-run');
  const varValue = (name) => `(() => { const r = document.querySelector('.sunday-debug-var[data-name="${name}"] .var-value'); return r ? r.textContent : null; })()`;
  const paused = await waitFor(`!!document.querySelector('.monaco-editor .sunday-paused-line') && ${varValue('n')} === '21'`, 30000);
  const debugText = () => evaluate(`(document.querySelector('.sunday-debug-root') || {}).textContent || ''`);
  record(
    'debugger stops at a gutter breakpoint and shows variables',
    bpShown && paused,
    bpShown ? (paused ? '' : (await debugText()).slice(0, 300)) : 'no breakpoint glyph after the gutter click',
  );

  // 10c2. Phase 6 while paused: a WATCH expression and the Debug Console input.
  await clickAt('.sunday-debug-watch-input');
  await page.send('Input.insertText', { text: 'n * 2' });
  await key('Enter', 'Enter', 13);
  const watchOk = await waitFor(`((document.querySelector('.sunday-debug-watch[data-expr="n * 2"] .watch-value') || {}).textContent || '') === '42'`, 10000);
  record('a WATCH expression is evaluated in the paused frame', watchOk, watchOk ? '' : (await debugText()).slice(0, 300));
  await clickAt('.sunday-debug-repl');
  await page.send('Input.insertText', { text: 'n + 1' });
  await key('Enter', 'Enter', 13);
  const replOk = await waitFor(`(() => { const c = document.querySelector('.sunday-debug-console'); if (!c) return false;
    const outs = [...c.querySelectorAll('.eval-out')].map((e) => e.textContent.trim());
    return c.textContent.includes('> n + 1') && outs.includes('22'); })()`, 10000);
  record('the Debug Console evaluates an expression in the paused frame', replOk, replOk ? '' : (await evaluate(`(document.querySelector('.sunday-debug-console') || {}).textContent || ''`)).slice(-300));

  await key('F10', 'F10', 121);
  const stepped = await waitFor(`${varValue('twice')} === '42' && (document.querySelector('.sunday-debug-frame.active .frame-loc') || {}).textContent === 'calc.js:3'`, 15000);
  record('F10 steps over and the variables update', stepped, stepped ? '' : (await debugText()).slice(0, 300));

  await clickAt('.sunday-debug-toolbar .dbg-tool[aria-label="Continue"]');
  const ranOut = await waitFor(`(() => { const c = document.querySelector('.sunday-debug-console'); const s = document.querySelector('.sunday-debug-status');
    return !!c && c.textContent.includes('FC_DEBUG_42') && !!s && s.textContent === 'Idle'; })()`, 20000);
  const consoleText = await evaluate(`(document.querySelector('.sunday-debug-console') || {}).textContent || ''`);
  const wantRuntime = 'Node.js from PATH';
  record(
    'continue runs to the end and the output appears',
    ranOut && consoleText.includes(wantRuntime),
    ranOut ? (consoleText.includes(wantRuntime) ? '' : `expected "${wantRuntime}" in: ${consoleText.slice(0, 200)}`) : consoleText.slice(-300),
  );

  // 10c3. Phase 6: turn the gutter breakpoint into a logpoint, then a
  // conditional breakpoint, through the BREAKPOINTS editor.
  const statusIs = (s) => `(document.querySelector('.sunday-debug-status') || {}).textContent === '${s}'`;
  const editBp = async (condition, logMessage) => {
    if (!(await clickAt('.sunday-debug-bprow[data-line="2"] .sunday-debug-bpedit'))) return false;
    if (!(await waitFor(`!!document.querySelector('.sunday-debug-bpform')`, 3000))) return false;
    for (const [sel, text] of [['.sunday-debug-bpcond', condition], ['.sunday-debug-bplog', logMessage]]) {
      await clickAt(sel);
      await key('a', 'KeyA', 65, CTRL);
      await key('Backspace', 'Backspace', 8);
      if (text) await page.send('Input.insertText', { text });
    }
    await clickAt('.sunday-debug-bpsave');
    return waitFor(`!document.querySelector('.sunday-debug-bpform')`, 3000);
  };
  const logSaved = await editBp('', 'FC_LOG_n={n}');
  const logGlyph = await waitFor(`!!document.querySelector('.monaco-editor .sunday-bp-glyph.log')`, 3000);
  await clickAt('.sunday-debug-run');
  const logged = await waitFor(`(() => { const c = document.querySelector('.sunday-debug-console');
    return !!c && c.textContent.includes('FC_LOG_n=21') && c.textContent.includes('FC_DEBUG_42') && ${statusIs('Idle')}; })()`, 20000);
  record(
    'a logpoint prints its message and does not pause',
    logSaved && logGlyph && logged,
    !logSaved ? 'could not edit the breakpoint' : !logGlyph ? 'no logpoint glyph in the gutter' : logged ? '' : (await debugText()).slice(-300),
  );

  const falseSaved = await editBp('n === 5', '');
  await clickAt('.sunday-debug-run');
  const skipped = await waitFor(`(() => { const c = document.querySelector('.sunday-debug-console');
    return !!c && c.textContent.includes('FC_DEBUG_42') && ${statusIs('Idle')}; })()`, 20000);
  const trueSaved = await editBp('n === 21', '');
  const condGlyph = await waitFor(`!!document.querySelector('.monaco-editor .sunday-bp-glyph.conditional')`, 3000);
  await clickAt('.sunday-debug-run');
  const condPaused = await waitFor(`!!document.querySelector('.monaco-editor .sunday-paused-line') && ${varValue('n')} === '21'`, 30000);
  record(
    'a conditional breakpoint pauses only when its condition is true',
    falseSaved && skipped && trueSaved && condGlyph && condPaused,
    !falseSaved || !trueSaved ? 'could not edit the breakpoint' : !skipped ? `false condition still paused: ${(await debugText()).slice(-200)}` : !condGlyph ? 'no conditional glyph in the gutter' : condPaused ? '' : (await debugText()).slice(-300),
  );
  if (await evaluate(`!!document.querySelector('.sunday-debug-toolbar .dbg-tool.stop')`)) {
    await clickAt('.sunday-debug-toolbar .dbg-tool.stop');
    await waitFor(statusIs('Idle'), 10000);
  }

  // 10d2. launch.json: with the Program box empty, Debug uses the configuration.
  await clickAt('.sunday-debug-input');
  await key('a', 'KeyA', 65, CTRL);
  await key('Backspace', 'Backspace', 8);
  const cfgShown = await waitFor(`[...document.querySelectorAll('.sunday-debug-config option')].some((o) => o.textContent === 'Launch target')`, 5000);
  await clickAt('.sunday-debug-run');
  const fromLaunch = await waitFor(`(() => { const c = document.querySelector('.sunday-debug-console'); const s = document.querySelector('.sunday-debug-status');
    return !!c && c.textContent.includes('FC_LAUNCH_--fc') && c.textContent.includes('(launch.json: Launch target)') && !!s && s.textContent === 'Idle'; })()`, 20000);
  record(
    'Debug uses .vscode/launch.json when no program is typed',
    cfgShown && fromLaunch,
    cfgShown ? (fromLaunch ? '' : (await debugText()).slice(-300)) : 'the launch.json configuration is not listed',
  );
  // Isolation: a session left running (say, paused at a breakpoint after a
  // wrong launch) must not break the checks that follow.
  if (await evaluate(`!!document.querySelector('.sunday-debug-toolbar .dbg-tool.stop')`)) {
    await clickAt('.sunday-debug-toolbar .dbg-tool.stop');
    await waitFor(`(document.querySelector('.sunday-debug-status') || {}).textContent === 'Idle'`, 10000);
  }
  }

  // 10d3. Python debugging through the user's own debugpy (no Node.js needed):
  // gutter breakpoint, Debug, paused with the arguments shown, Continue to the end.
  const pyWithDebugpy = (process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python']).find((exe) => {
    // With the app's environment: the check must see what Sunday sees.
    try { execFileSync(exe, ['-c', 'import debugpy'], { stdio: 'ignore', timeout: 15000, env }); return true; } catch { return false; }
  });
  if (pyWithDebugpy) {
    const pyDebugText = () => evaluate(`(document.querySelector('.sunday-debug-root') || {}).textContent || ''`);
    const pyVar = (name) => `((document.querySelector('.sunday-debug-var[data-name="${name}"] .var-value') || {}).textContent || null)`;
    await clickRail('Explorer');
    await waitFor(`[...document.querySelectorAll('.sunday-tree-row')].some((r) => (r.textContent || '').includes('debug_me.py'))`);
    await clickText('.sunday-tree-row', 'debug_me.py');
    await waitFor(`[...document.querySelectorAll('.monaco-editor .view-line')].some((l) => (l.textContent || '').replace(/\u00a0/g, ' ').includes('total = a + b'))`, 12000);
    const pyGutter = await evaluate(`(() => {
      const line = [...document.querySelectorAll('.monaco-editor .view-line')].find((l) => (l.textContent || '').replace(/\u00a0/g, ' ').includes('total = a + b'));
      const glyph = document.querySelector('.monaco-editor .margin .glyph-margin') || document.querySelector('.monaco-editor .margin');
      if (!line || !glyph) return null;
      const l = line.getBoundingClientRect(); const g = glyph.getBoundingClientRect();
      return { x: g.left + 8, y: l.top + l.height / 2 }; })()`);
    if (pyGutter) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.send('Input.dispatchMouseEvent', { type, x: pyGutter.x, y: pyGutter.y, button: 'left', clickCount: 1 });
      }
    }
    const pyBp = await waitFor(`!!document.querySelector('.monaco-editor .sunday-bp-glyph')`, 3000);
    await clickRail('Run & Debug');
    await waitFor(`!!document.querySelector('.sunday-debug-input')`);
    await clickAt('.sunday-debug-input');
    await key('a', 'KeyA', 65, CTRL);
    await key('Backspace', 'Backspace', 8);
    await page.send('Input.insertText', { text: 'debug_me.py' });
    await clickAt('.sunday-debug-run');
    const pyPaused = await waitFor(`!!document.querySelector('.monaco-editor .sunday-paused-line') && ${pyVar('a')} === '40' && ${pyVar('b')} === '2'
      && (document.querySelector('.sunday-debug-frame.active .frame-loc') || {}).textContent === 'debug_me.py:2'
      && ((document.querySelector('.sunday-debug-console') || {}).textContent || '').includes('Python from PATH (debugpy)')`, 45000);
    await snap('10-debug-python-paused');
    record(
      'Python: debugger stops at a gutter breakpoint and shows the arguments',
      pyBp && pyPaused,
      pyBp ? (pyPaused ? '' : (await pyDebugText()).slice(0, 400)) : 'no breakpoint glyph after the gutter click',
    );
    if (pyPaused) {
      await clickAt('.sunday-debug-toolbar .dbg-tool[aria-label="Continue"]');
      const pyDone = await waitFor(`((document.querySelector('.sunday-debug-console') || {}).textContent || '').includes('FC_PY_42')
        && (document.querySelector('.sunday-debug-status') || {}).textContent === 'Idle'`, 30000);
      record('Python: Continue runs the program to the end', pyDone, pyDone ? '' : (await pyDebugText()).slice(-300));
    }
    if (await evaluate(`!!document.querySelector('.sunday-debug-toolbar .dbg-tool.stop')`)) {
      await clickAt('.sunday-debug-toolbar .dbg-tool.stop');
      await waitFor(`(document.querySelector('.sunday-debug-status') || {}).textContent === 'Idle'`, 10000);
    }
  } else console.log('NOTE  Python debugging check skipped: no python with debugpy on PATH');

  // 10d4. C with the debugger installed on this machine (gdb 14+ or lldb-dap).
  // Where none can debug C, Debug must say which one to install, and how.
  if (!SMOKE) {
    const gdbMajorHere = (() => {
      try {
        const first = execFileSync('gdb', ['--version'], { encoding: 'utf8', timeout: 10000, env }).split(/\r?\n/)[0];
        const m = /(\d+)\.\d+/.exec(first.replace(/\([^)]*\)/g, ' '));
        return m ? Number(m[1]) : 0;
      } catch { return null; }
    })();
    const lldbDapHere = (() => {
      try { execFileSync(process.platform === 'darwin' ? 'xcrun' : 'lldb-dap', process.platform === 'darwin' ? ['-f', 'lldb-dap'] : ['--help'], { stdio: 'ignore', timeout: 10000, env }); return true; } catch { return false; }
    })();
    const canDebugC = (gdbMajorHere ?? 0) >= 14 || lldbDapHere;
    const dbgText = () => evaluate(`(document.querySelector('.sunday-debug-root') || {}).textContent || ''`);
    await clickRail('Run & Debug');
    await waitFor(`!!document.querySelector('.sunday-debug-input')`);
    await clickAt('.sunday-debug-input');
    await key('a', 'KeyA', 65, CTRL);
    await key('Backspace', 'Backspace', 8);
    await page.send('Input.insertText', { text: 'hello_run.c' });
    await clickAt('.sunday-debug-run');
    if (canDebugC) {
      const ran = await waitFor(`((document.querySelector('.sunday-debug-console') || {}).textContent || '').includes('HELLO_FROM_C 7')
        && ((document.querySelector('.sunday-debug-console') || {}).textContent || '').includes('from this computer')
        && (document.querySelector('.sunday-debug-status') || {}).textContent === 'Idle'`, 90000);
      record('C: Debug compiles the file with debug info and runs it under the installed debugger', ran, ran ? '' : (await dbgText()).slice(-400));
    } else {
      const hint = process.platform === 'win32' ? 'winget install' : process.platform === 'darwin' ? 'xcode-select' : 'apt install';
      const said = await waitFor(`((document.querySelector('.sunday-debug-error') || {}).textContent || '').includes('Debugging C needs gdb 14 or newer, or lldb-dap')
        && ((document.querySelector('.sunday-debug-error') || {}).textContent || '').includes(${JSON.stringify(hint)})`, 30000);
      const msg = String(await evaluate(`(document.querySelector('.sunday-debug-error') || {}).textContent || ''`));
      const namesOld = gdbMajorHere === null || msg.includes(`gdb ${gdbMajorHere} was found`);
      await snap('10i-debug-c-needs-debugger');
      record(
        'C: without a debugger that can debug C, Debug says which one to install and how',
        said && namesOld,
        said ? (namesOld ? '' : `does not name gdb ${gdbMajorHere}: ${msg}`) : (await dbgText()).slice(-400),
      );
    }
    if (await evaluate(`!!document.querySelector('.sunday-debug-toolbar .dbg-tool.stop')`)) {
      await clickAt('.sunday-debug-toolbar .dbg-tool.stop');
      await waitFor(`(document.querySelector('.sunday-debug-status') || {}).textContent === 'Idle'`, 10000);
    }
  }

  // 10e–g. Tasks: Ctrl+Shift+B runs the default build task (real tsc with
  // the $tsc matcher); its errors show in Problems, and a click opens the file.
  const SHIFT = 8;
  await key('B', 'KeyB', 66, CTRL | SHIFT);
  const built = await waitFor(
    `!!document.querySelector('.sunday-panel-view[data-view="tasks"].active') && !!document.querySelector('.sunday-task-status.st-failed')`,
    60000,
  );
  const taskOut = await evaluate(`(document.querySelector('.sunday-task-output') || {}).textContent || ''`);
  record(
    'Ctrl+Shift+B runs the default build task',
    built && /error TS2322/.test(taskOut),
    built ? (/error TS2322/.test(taskOut) ? '' : taskOut.slice(-300)) : String(await evaluate(`(document.querySelector('.sunday-panel') || {}).textContent || 'no panel'`)).slice(0, 300),
  );

  await clickAt('.sunday-panel-view[data-view="problems"]');
  const taskProblem = `[...document.querySelectorAll('.sunday-problem[data-origin="task"]')].find((b) => (b.textContent || '').includes("not assignable to type 'number'") && (b.textContent || '').includes('Ln 2,'))`;
  const listed = await waitFor(`!!(${taskProblem}) && !!document.querySelector('.sunday-panel-count.err')`, 10000);
  record(
    'build errors from the task appear in Problems',
    listed,
    listed ? '' : String(await evaluate(`(document.querySelector('.sunday-problems, .sunday-problems-empty') || {}).textContent || ''`)).slice(0, 300),
  );
  const probHead = await evaluate(`(() => { const h = document.querySelector('.sunday-problems-filename'); const c = h && h.querySelector('.count');
    if (!h || !c || !h.firstChild) return null; const range = document.createRange(); range.selectNodeContents(h.firstChild);
    const t = range.getBoundingClientRect(), b = c.getBoundingClientRect();
    return { gap: Math.round(b.left - t.right), padLeft: Math.round(t.left - h.getBoundingClientRect().left) }; })()`);
  record('Problems shows a separate count next to each file name', !!probHead && probHead.gap >= 4 && probHead.padLeft >= 8, JSON.stringify(probHead));

  await evaluate(`(() => { const b = ${taskProblem}; if (b) b.setAttribute('data-fc-target', '1'); })()`);
  await clickAt('[data-fc-target]');
  const openedFromProblem = await waitFor(`(() => { const t = document.querySelector('.sunday-tab.active');
    const l = document.querySelector('.monaco-editor .view-lines');
    return !!t && (t.textContent || '').includes('main.ts') && !!l && l.textContent.includes("greet('x')")
      && /Ln 2,/.test((document.querySelector('.sunday-statusbar') || {}).textContent || ''); })()`, 10000);
  record('clicking a problem opens its file at the problem line', openedFromProblem, openedFromProblem ? '' : String(await evaluate(`(document.querySelector('.sunday-statusbar') || {}).textContent || ''`)).slice(0, 120) + ' | ' + (await editorText()));

  // 10h. Background tasks and dependsOn: running Serve first starts Watch and
  // waits for its first round; Watch keeps running ("Watching"), its problem
  // is listed, and its next (clean) round clears it.
  {
    await clickAt('.sunday-panel-view[data-view="tasks"]');
    await waitFor(`!!document.querySelector('.sunday-task[data-task="Serve"] .sunday-task-btn')`, 10000);
    await clickAt('.sunday-task[data-task="Serve"] .sunday-task-btn');
    const runsText = `[...document.querySelectorAll('.sunday-task-run')].map((b) => b.textContent + ':' + [...b.classList].find((c) => c.startsWith('st-')))`;
    const served = await waitFor(`(() => { const r = ${runsText}; const s = (document.querySelector('.sunday-task-status') || {}).textContent || '';
      return r.includes('Serve:st-succeeded') && r.includes('Watch:st-running') && s.startsWith('Serve · Succeeded'); })()`, 30000);
    const serveOut = await evaluate(`(document.querySelector('.sunday-task-output') || {}).textContent || ''`);
    record(
      'a task with dependsOn starts its watcher first and runs once the watcher is ready',
      served && serveOut.includes('FC_SERVE_RAN'),
      String(await evaluate(`JSON.stringify(${runsText})`)) + ' | ' + serveOut.slice(-200),
    );
    await snap('10h-tasks-serve');
    await evaluate(`(() => { const b = [...document.querySelectorAll('.sunday-task-run')].find((x) => x.textContent === 'Watch'); if (b) b.setAttribute('data-fc-run', 'watch'); })()`);
    await clickAt('[data-fc-run="watch"]');
    const watching = await waitFor(`(() => { const s = document.querySelector('.sunday-task-status'); return !!s && s.textContent.startsWith('Watch · Watching') && s.textContent.includes('1 problem'); })()`, 10000);
    const runLabels = await evaluate(`[...document.querySelectorAll('.sunday-task-run')].map((b) => b.textContent)`);
    record(
      'the watcher keeps running as "Watching", and each run is listed once',
      watching && runLabels.filter((t) => t === 'Watch').length === 1 && runLabels.filter((t) => t === 'Serve').length === 1,
      String(await evaluate(`(document.querySelector('.sunday-task-status') || {}).textContent`)) + ' | ' + JSON.stringify(runLabels),
    );
    await snap('10h-tasks-watching');
    await clickAt('.sunday-panel-view[data-view="problems"]');
    const watchProblem = `[...document.querySelectorAll('.sunday-problem[data-origin="task"]')].some((b) => (b.textContent || '').includes('FC_WATCH_PROBLEM'))`;
    const listedW = await waitFor(watchProblem, 10000);
    writeFileSync(join(ws, 'go.txt'), '');
    const clearedW = listedW && (await waitFor(`!(${watchProblem})`, 10000));
    record("a watcher's problem is listed, and its next clean round clears it", clearedW, `listed=${listedW}`);
    await clickAt('.sunday-panel-view[data-view="tasks"]');
    const stopBtn = `.sunday-task[data-task="Watch"] .sunday-task-btn.stop`;
    if (await waitFor(`!!document.querySelector('${stopBtn}')`, 5000)) await clickAt(stopBtn);
    const stoppedW = await waitFor(`!document.querySelector('${stopBtn}') && [...document.querySelectorAll('.sunday-task-run')].some((b) => b.textContent === 'Watch' && b.classList.contains('st-stopped'))`, 15000);
    record('Stop ends the watcher', stoppedW, String(await evaluate(`JSON.stringify(${runsText})`)));
  }

  // 11. Importer finds CLAUDE.md and plans an AGENTS.md (dry run, nothing written)
  const imp = await evaluate(`(async () => { const d = await window.sunday.importer.detect(${JSON.stringify(ws)});
    const p = await window.sunday.importer.plan(${JSON.stringify(ws)});
    return { detected: d.some((x) => x.label === 'CLAUDE.md'), plansAgents: p.writes.some((w) => w.path.endsWith('AGENTS.md') && w.action === 'create') }; })()`);
  record('importer detects CLAUDE.md and plans AGENTS.md', imp?.detected && imp?.plansAgents && !existsSync(join(ws, 'AGENTS.md')));

  }

  // 11c. The agent, end to end: the chat panel sends a message, the daemon
  // calls the (scripted) gateway, runs the write_file tool it asks for, sends
  // the result back and shows the final answer.
  {
    await clickRail('Sunday Agent');
    const panel = await waitFor(`!!document.querySelector('.sunday-agent-input')`, 10000);
    let typed = '';
    if (panel) {
      await clickAt('.sunday-agent-input');
      await page.send('Input.insertText', { text: 'FC_AGENT please create the file' });
      typed = await evaluate(`(() => { const i = document.querySelector('.sunday-agent-input'); const a = document.activeElement;
        return 'value=' + JSON.stringify(i ? i.value : null) + ' focus=' + (a ? a.tagName + '.' + String(a.className).slice(0, 40) : 'none'); })()`);
      await key('Enter', 'Enter', 13, 0, '\r');
      await sleep(800);
      typed += ' | after Enter: ' + (await evaluate(`(() => { const i = document.querySelector('.sunday-agent-input'); const a = document.activeElement;
        return 'value=' + JSON.stringify(i ? i.value : null) + ' focus=' + (a ? a.tagName + '.' + String(a.className).slice(0, 40) : 'none') + ' userMsgs=' + document.querySelectorAll('.sunday-agent-msg.user').length; })()`));
    }
    const done = panel && (await waitFor(`[...document.querySelectorAll('.sunday-agent-msg.assistant')].some((m) => (m.textContent || '').includes('FAKE_AGENT_DONE'))`, 60000));
    const made = existsSync(join(ws, 'agent-made.txt')) ? readFileSync(join(ws, 'agent-made.txt'), 'utf8') : null;
    const calls = existsSync(gatewayLog) ? readFileSync(gatewayLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    const first = calls.find((c) => c.lastRole === 'user' && c.lastText.includes('FC_AGENT'));
    const toolTurn = calls.find((c) => c.lastRole === 'tool');
    // Recommended model, signed in with no key of their own: Sunday's service gets OpenRouter's free router.
    const ok = !!done && made === 'made by the agent\n' && !!first && first.stream && first.auth === 'fc-local-test-token' && first.tools.includes('write_file') && !!toolTurn && first.model === 'openrouter/free';
    await snap('04-agent-after-turn');
    if (!SMOKE) {
    // Layout of the panel after a turn: the meters line up with each other above the
    // messages (nothing flush against the edge or the list), and the modes fit on one row.
    await waitFor(`!!document.querySelector('.sunday-agent-usage-pill') && !!document.querySelector('.sunday-agent-ctx-pill')`, 5000);
    const layout = await evaluate(`(() => {
      const r = (s) => { const e = document.querySelector(s); return e ? e.getBoundingClientRect() : null; };
      const ctxPill = r('.sunday-agent-ctx-pill'), usePill = r('.sunday-agent-usage-pill'), ctx = r('.sunday-agent-ctx'), list = r('.sunday-agent-messages');
      const tops = [...document.querySelectorAll('.sunday-agent-mode')].map((b) => Math.round(b.getBoundingClientRect().top));
      return { ctxLeft: ctxPill && Math.round(ctxPill.left), useLeft: usePill && Math.round(usePill.left), ctxBottom: ctx && Math.round(ctx.bottom),
        listTop: list && Math.round(list.top), modes: tops.length, modeRows: new Set(tops).size }; })()`);
    const tidy = layout.modes === 4 && layout.modeRows === 1 && layout.ctxLeft != null && layout.ctxLeft === layout.useLeft && layout.listTop >= layout.ctxBottom;
    record('the agent panel lines up: modes on one row, meters aligned above the messages', tidy, JSON.stringify(layout));
    const activity = await evaluate(`(() => {
      const m = document.querySelector('.sunday-trace-meta'); if (!m) return null;
      const fs = parseFloat(getComputedStyle(m).fontSize) || 12;
      return { text: m.textContent, title: m.title, h: Math.round(m.getBoundingClientRect().height), max: Math.round(fs * 1.8) }; })()`);
    record(
      'the Activity summary stays on one line, with the full numbers on hover',
      !!activity && activity.h <= activity.max && /tokens/.test(activity.text) && /input and \d+ output tokens/.test(activity.title),
      JSON.stringify(activity),
    );
    const shown = await evaluate(`(() => {
      const panel = document.querySelector('.sunday-agent-panel').getBoundingClientRect();
      const inside = (sel) => { const e = document.querySelector(sel); if (!e) return false; const r = e.getBoundingClientRect();
        return r.width > 0 && r.left >= panel.left && r.right <= panel.right + 0.5; };
      const cut = [...document.querySelectorAll('.sunday-agent-mode')].filter((b) => b.scrollWidth > b.clientWidth).map((b) => b.textContent);
      const sel = document.querySelector('.sunday-agent-model');
      const c = document.createElement('canvas').getContext('2d'); const cs = getComputedStyle(sel);
      c.font = cs.fontSize + ' ' + cs.fontFamily;
      const need = Math.ceil(c.measureText(sel.selectedOptions[0].textContent).width) + 30; // + padding and arrow
      return { clear: inside('.sunday-agent-clear'), localOnly: inside('.sunday-agent-localonly'), model: inside('.sunday-agent-model'),
        modelFits: sel.getBoundingClientRect().width >= need, cutModes: cut }; })()`);
    record('every agent control is fully visible: Clear, Local-only, the model name and each mode',
      shown.clear && shown.localOnly && shown.model && shown.modelFits && shown.cutModes.length === 0, JSON.stringify(shown));
    }
    record(
      'an agent turn calls the model, runs write_file and shows the answer',
      ok,
      ok
        ? ''
        : !panel
          ? 'agent panel did not open'
          : `typed: ${typed}; done=${!!done} file=${JSON.stringify(made)} requests=${JSON.stringify(calls).slice(0, 300)} panel: ${(await evaluate(`(document.querySelector('.sunday-agent-messages') || {}).textContent || ''`)).slice(-300)}`,
    );
  }

  // 11c2. A named free model from the picker reaches Sunday's service as that
  // model (explicit provider, so its ":free" is not read as a provider).
  {
    const picked = await evaluate(`(() => { const s = document.querySelector('.sunday-agent-model'); if (!s) return null;
      const opt = [...s.options].find((o) => o.textContent === 'GLM 5.3 (free)'); if (!opt) return { options: [...s.options].map((o) => o.textContent) };
      const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(s, opt.value);
      s.dispatchEvent(new Event('change', { bubbles: true })); return { value: s.value, options: [...s.options].map((o) => o.textContent), values: [...s.options].map((o) => o.value) }; })()`);
    const hello = `[...document.querySelectorAll('.sunday-agent-msg.assistant')].filter((m) => (m.textContent || '').includes('FAKE_AGENT_HELLO')).length`;
    const before = (await evaluate(hello)) || 0;
    await clickAt('.sunday-agent-input');
    await page.send('Input.insertText', { text: 'FC_PICK hello' });
    await key('Enter', 'Enter', 13, 0, '\r');
    const answered = await waitFor(`${hello} > ${before}`, 60000);
    const calls = existsSync(gatewayLog) ? readFileSync(gatewayLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    const call = calls.find((c) => c.lastRole === 'user' && c.lastText.includes('FC_PICK'));
    // The old cloud models the hosted service does not serve are gone (a local Ollama model may share a name).
    const oldGone = !!picked?.values && !picked.values.some((v) => ['llama-3.3-70b', 'qwen-2.5-coder-32b', 'llama-3.1-8b'].includes(v));
    record(
      "a free model picked in the agent panel reaches Sunday's service as that model, and answers",
      picked?.value === 'glm-5.3-free' && !!answered && call?.model === 'openrouter:z-ai/glm-5.3:free' && oldGone,
      JSON.stringify({ picked, answered, model: call?.model }),
    );
    // Back to Recommended for the checks that follow.
    await evaluate(`(() => { const s = document.querySelector('.sunday-agent-model'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      set.call(s, 'auto'); s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()`);
  }

  // 11c3. Settings > AI models: the user's own keys. A test key is saved
  // (encrypted on disk, never shown again), the pickers gain the paid
  // OpenRouter models and the Gemini models Google lists for the key, a pick
  // reaches that service with that model, and removing the keys takes them
  // away again. OPENROUTER_BASE_URL / GEMINI_BASE_URL point at the scripted
  // gateway, so no real service is called. A computer with no secure key
  // store (Linux without a Secret Service, as on CI) cannot save keys: there
  // the check is that Settings says so and saves nothing.
  keyChecks: {
    const orKey = 'sk-or-fc-' + randomBytes(12).toString('hex');
    const gmKey = 'gm-fc-' + randomBytes(12).toString('hex');
    const settingsSel = '[role="dialog"][aria-label="Sunday settings"]';
    const openSettings = async () => {
      await key(',', 'Comma', 188, CTRL);
      return waitFor(`!!document.querySelector('${settingsSel} [data-settings-section="ai-models"]')`, 8000);
    };
    const closeSettings = async () => {
      await key('Escape', 'Escape', 27);
      return waitFor(`!document.querySelector('${settingsSel}')`, 5000);
    };
    const rowState = (p) => `((document.querySelector('[data-key-provider="${p}"] .sunday-key-state') || {}).textContent || '')`;
    const saveKey = (p, k) => evaluate(`(() => { const row = document.querySelector('[data-key-provider="${p}"]'); const input = row && row.querySelector('input');
      if (!input) return 'no input'; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(input, ${JSON.stringify(k)}); input.dispatchEvent(new Event('input', { bubbles: true }));
      const btn = row.querySelector('button[type="submit"]'); if (!btn || btn.disabled) return 'save disabled'; btn.click(); return 'clicked'; })()`);
    const opened = await openSettings();
    const section = await evaluate(`(() => { const s = document.querySelector('[data-settings-section="ai-models"]'); if (!s) return null;
      return { rows: [...s.querySelectorAll('.sunday-setting-label')].map((l) => l.textContent), inputs: [...s.querySelectorAll('input')].map((i) => i.type) }; })()`);
    await sleep(300);
    await snap('07b-settings-ai-models');
    const noStore = await evaluate(`(() => { const s = document.querySelector('[data-settings-section="ai-models"]');
      return !!s && !s.querySelector('input') && (s.textContent || '').includes('no secure key store'); })()`);
    if (noStore) {
      const states = await evaluate(`[${rowState('openrouter')}, ${rowState('gemini')}]`);
      const noFile = !existsSync(join(home, '.sunday-ide', 'provider-keys.json'));
      await closeSettings();
      record(
        'without a secure key store, Settings > AI models saves no key and names the environment variables to set',
        opened && !!section && section.rows.join('|') === 'Sunday account|OpenRouter key|Google AI Studio key' && section.inputs.length === 0 &&
          JSON.stringify(states) === JSON.stringify(['Set OPENROUTER_API_KEY instead', 'Set GEMINI_API_KEY instead']) && noFile,
        JSON.stringify({ opened, section, states, noFile }),
      );
      console.log('key-saving checks skipped: this computer has no secure key store (they run where one exists, as on Windows and macOS)');
      break keyChecks;
    }
    const savedOr = (await saveKey('openrouter', orKey)) === 'clicked' && (await waitFor(`${rowState('openrouter')} === 'Saved'`, 8000));

    // Connect Gemini: the guided step under the row. A key Google refuses
    // (the scripted gateway refuses anything but gm-fc-…) is not saved and
    // the reason is shown; then "Paste key and connect" reads the real
    // clipboard in the main process, checks the key and saves it. The
    // clipboard's text is put back afterwards; where it cannot be driven
    // (or holds an image or files) the key is typed into the box instead.
    const gmSel = '[data-key-provider="gemini"]';
    const clickIn = (sel, text) => evaluate(`(() => { const b = [...document.querySelectorAll('${sel} button')].find((x) => x.textContent === ${JSON.stringify(text)});
      if (!b || b.disabled) return 'missing'; b.click(); return 'clicked'; })()`);
    const guideOpened = (await clickIn(gmSel, 'Connect Gemini')) === 'clicked' && (await waitFor(`!!document.querySelector('${gmSel} .sunday-key-guide input')`, 5000));
    const guide = await evaluate(`(() => { const g = document.querySelector('${gmSel} .sunday-key-guide'); if (!g) return null;
      return { steps: g.querySelectorAll('ol > li').length, buttons: [...g.querySelectorAll('button')].map((b) => b.textContent),
        getKeyLink: [...document.querySelectorAll('${gmSel} button')].some((b) => b.textContent === 'Get a key') }; })()`);
    await evaluate(`(() => { const r = document.querySelector('${gmSel}'); if (r) r.scrollIntoView({ block: 'center' }); return !!r; })()`);
    await sleep(250);
    await snap('07c-connect-gemini');
    const badKey = 'gm-bad-' + randomBytes(12).toString('hex');
    const typedBad = (await saveKey('gemini', badKey)) === 'clicked';
    const badShown = typedBad && (await waitFor(`/not valid/.test((document.querySelector('${gmSel} [role="alert"]') || {}).textContent || '')`, 10000));
    const badFile = existsSync(join(home, '.sunday-ide', 'provider-keys.json')) ? readFileSync(join(home, '.sunday-ide', 'provider-keys.json'), 'utf8') : '';
    const badNotSaved = !/"gemini"/.test(badFile) && (await evaluate(`${rowState('gemini')} === '' && !!document.querySelector('${gmSel} .sunday-key-guide')`));
    await evaluate(`(() => { const r = document.querySelector('${gmSel}'); if (r) r.scrollIntoView({ block: 'center' }); return !!r; })()`);
    await sleep(250);
    await snap('07d-connect-gemini-refused');
    record(
      'Connect Gemini opens a three-step guide, and a key Google refuses is not saved, with the reason shown',
      guideOpened && guide?.steps === 3 && JSON.stringify(guide.buttons) === JSON.stringify(['Open AI Studio', 'Paste key and connect', 'Connect', 'Cancel']) &&
        !guide.getKeyLink && badShown && badNotSaved,
      JSON.stringify({ guideOpened, guide, typedBad, badShown, badNotSaved }),
    );

    const clip = (() => {
      try {
        if (process.platform === 'win32') {
          const ps = (cmd) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', timeout: 20000, windowsHide: true }).trim();
          const b64 = (t) => Buffer.from(t, 'utf8').toString('base64');
          const setText = (t) => ps(`Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(t)}')))`);
          const read = () => {
            const out = ps("$t = Get-Clipboard -Raw; if ((Get-Clipboard -Format Image) -or (Get-Clipboard -Format FileDropList)) { 'OTHER' } elseif ($null -eq $t) { 'EMPTY' } else { 'TEXT:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t)) }");
            return out.startsWith('TEXT:') ? { kind: 'text', text: Buffer.from(out.slice(5), 'base64').toString('utf8') } : { kind: out === 'EMPTY' ? 'empty' : 'other' };
          };
          const restore = (was) => (was.kind === 'text' ? setText(was.text) : ps('Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Clipboard]::Clear()'));
          return { read, setText, restore };
        }
        if (process.platform === 'darwin') {
          const read = () => ({ kind: 'text', text: execFileSync('pbpaste', { encoding: 'utf8', timeout: 10000 }) });
          const setText = (t) => execFileSync('pbcopy', { input: t, timeout: 10000 });
          return { read, setText, restore: (was) => setText(was.text ?? '') };
        }
      } catch {}
      return null;
    })();
    let clipUsed = false;
    let savedGm = false;
    let clipWas = null;
    try {
      clipWas = clip?.read() ?? null;
      if (clip && clipWas && clipWas.kind !== 'other' && (clipWas.text ?? '').length < 20000) {
        clip.setText(gmKey);
        if (clip.read().text === gmKey) {
          clipUsed = true;
          savedGm = (await clickIn(gmSel, 'Paste key and connect')) === 'clicked' && (await waitFor(`${rowState('gemini')} === 'Saved'`, 10000));
        }
      }
    } catch (err) {
      console.log('clipboard could not be driven here, so the key is typed instead: ' + String(err).slice(0, 120));
    } finally {
      if (clipUsed) {
        try {
          clip.restore(clipWas);
        } catch {
          console.log('the clipboard could not be put back after the Connect Gemini check');
        }
      }
    }
    if (!clipUsed) savedGm = (await saveKey('gemini', gmKey)) === 'clicked' && (await waitFor(`${rowState('gemini')} === 'Saved'`, 10000));
    const connectedText = await evaluate(`((document.querySelector('${gmSel} .sunday-key-ok') || {}).textContent || '')`);
    await evaluate(`(() => { const r = document.querySelector('${gmSel}'); if (r) r.scrollIntoView({ block: 'center' }); return !!r; })()`);
    await sleep(250);
    await snap('07e-connect-gemini-connected');
    if (!clipUsed) console.log('Connect Gemini: the clipboard could not be driven here, so the key was typed into the box');
    record(
      'Connect Gemini checks the key with Google (pasted from the clipboard where it can be driven), saves it and says how many models it brought',
      savedGm && connectedText === 'Connected. 2 Gemini models are now in the model pickers.' && !(await evaluate(`!!document.querySelector('${gmSel} .sunday-key-guide')`)),
      JSON.stringify({ clipUsed, clipKind: clipWas?.kind ?? null, savedGm, connectedText }),
    );
    const inputsGone = await evaluate(`!document.querySelector('[data-settings-section="ai-models"] input')`);
    const keyFile = join(home, '.sunday-ide', 'provider-keys.json');
    const fileText = existsSync(keyFile) ? readFileSync(keyFile, 'utf8') : '';
    const encrypted = fileText.length > 0 && !fileText.includes(orKey) && !fileText.includes(gmKey) && !fileText.includes(orKey.slice(9));
    const pageHasKey = await evaluate(`['${orKey.slice(9)}', '${gmKey.slice(6)}'].some((k) => document.documentElement.outerHTML.includes(k))`);
    await closeSettings();
    record(
      'Settings > AI models saves a key encrypted, shows only that it is saved, and never puts it back on the page',
      opened && !!section && section.rows.join('|') === 'Sunday account|OpenRouter key|Google AI Studio key' &&
        section.inputs.every((t) => t === 'password') && savedOr && savedGm && inputsGone && encrypted && !pageHasKey,
      JSON.stringify({ opened, section, savedOr, savedGm, inputsGone, encrypted, fileBytes: fileText.length, pageHasKey }),
    );

    const groupsExpr = `(() => { const s = document.querySelector('.sunday-agent-model'); if (!s) return null;
      return [...s.querySelectorAll('optgroup')].map((g) => ({ label: g.label, ids: [...g.querySelectorAll('option')].map((o) => o.value) })); })()`;
    const listed = await waitFor(`(() => { const g = ${groupsExpr}; return !!g && g.some((x) => x.label.startsWith('Your OpenRouter key')) && g.some((x) => x.label.startsWith('Your Google AI Studio key')); })()`, 15000);
    const groups = await evaluate(groupsExpr);
    const orGroup = groups?.find((g) => g.label.startsWith('Your OpenRouter key'));
    const gmGroup = groups?.find((g) => g.label.startsWith('Your Google AI Studio key'));
    record(
      "with the keys saved, the agent's model list gains 18 paid OpenRouter models and the Gemini chat models Google lists",
      listed && orGroup?.ids.length === 18 && orGroup.ids.includes('openrouter:anthropic/claude-sonnet-5.6') &&
        orGroup.ids.includes('openrouter:nvidia/nemotron-3.5-super-vl') && !!groups?.[0]?.ids.includes('nemotron-3.5-super-vl-free') &&
        JSON.stringify([...(gmGroup?.ids ?? [])].sort()) === JSON.stringify(['gemini:gemini-4-neon', 'gemini:gemini-helium']) &&
        groups?.[0]?.label === 'Free (Sunday account)',
      JSON.stringify(groups?.map((g) => [g.label, g.ids.length, g.ids.slice(0, 3)])),
    );

    const pickAndSend = async (value, marker) => {
      const picked = await evaluate(`(() => { const s = document.querySelector('.sunday-agent-model'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()`);
      const hello = `[...document.querySelectorAll('.sunday-agent-msg.assistant')].filter((m) => (m.textContent || '').includes('FAKE_AGENT_HELLO')).length`;
      const before = (await evaluate(hello)) || 0;
      await clickAt('.sunday-agent-input');
      await page.send('Input.insertText', { text: `${marker} hello` });
      await key('Enter', 'Enter', 13, 0, '\r');
      const answered = await waitFor(`${hello} > ${before}`, 60000);
      const calls = existsSync(gatewayLog) ? readFileSync(gatewayLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
      const call = calls.find((c) => c.lastRole === 'user' && c.lastText.includes(marker));
      return { picked, answered, route: call?.route, model: call?.model, keyKind: call?.auth?.slice(0, 9) };
    };
    const paid = await pickAndSend('openrouter:anthropic/claude-sonnet-5.6', 'FC_PAID');
    record(
      "a paid model picked in the agent panel goes to OpenRouter on the user's own key, as that model",
      paid.picked === 'openrouter:anthropic/claude-sonnet-5.6' && !!paid.answered && paid.route === 'openrouter' &&
        paid.model === 'anthropic/claude-sonnet-5.6' && paid.keyKind === 'sk-or-fc-',
      JSON.stringify(paid),
    );
    const gem = await pickAndSend('gemini:gemini-4-neon', 'FC_GEMINI');
    record(
      "a Gemini model picked in the agent panel goes to Google on the user's own key, as that model",
      gem.picked === 'gemini:gemini-4-neon' && !!gem.answered && gem.route === 'gemini' && gem.model === 'gemini-4-neon' && gem.keyKind?.startsWith('gm-fc-'),
      JSON.stringify(gem),
    );

    await openSettings();
    await waitFor(`['openrouter', 'gemini'].every((p) => [...document.querySelectorAll('[data-key-provider="' + p + '"] button')].some((x) => x.textContent === 'Remove'))`, 10000);
    const removeKey = (p) => evaluate(`(() => { const b = [...document.querySelectorAll('[data-key-provider="${p}"] button')].find((x) => x.textContent === 'Remove');
      if (!b) return 'no remove'; b.click(); return 'clicked'; })()`);
    const removedOr = (await removeKey('openrouter')) === 'clicked' && (await waitFor(`!!document.querySelector('[data-key-provider="openrouter"] input')`, 8000));
    const removedGm = (await removeKey('gemini')) === 'clicked' && (await waitFor(`!!document.querySelector('[data-key-provider="gemini"] .sunday-key-connect') && !document.querySelector('[data-key-provider="gemini"] .sunday-key-ok')`, 8000));
    await closeSettings();
    const back = await waitFor(`(() => { const s = document.querySelector('.sunday-agent-model');
      return !!s && ![...s.querySelectorAll('optgroup')].some((g) => g.label.startsWith('Your ')) && s.value === 'auto'; })()`, 15000);
    const fileAfter = existsSync(keyFile) ? readFileSync(keyFile, 'utf8') : '';
    record(
      'removing the keys takes their models out of the list, and a removed model falls back to Recommended',
      removedOr && removedGm && back && !/"openrouter"|"gemini"/.test(fileAfter.replace(/"version"[^,}]*/, '')),
      JSON.stringify({ removedOr, removedGm, back, value: await evaluate(`(document.querySelector('.sunday-agent-model') || {}).value`), fileAfter: fileAfter.slice(0, 80) }),
    );
  }

  // 11d. The agent's recall_memory in the real daemon, with the shipped model:
  // a question that shares no words with the saved note still finds it.
  {
    const doneCount = `[...document.querySelectorAll('.sunday-agent-msg.assistant')].filter((m) => (m.textContent || '').includes('FAKE_AGENT_DONE')).length`;
    const before = (await evaluate(doneCount)) || 0;
    await clickAt('.sunday-agent-input');
    await page.send('Input.insertText', { text: 'FC_RECALL how do we ship containers to the test server?' });
    await key('Enter', 'Enter', 13, 0, '\r');
    const answered = await waitFor(`${doneCount} > ${before}`, 90000);
    const calls = existsSync(gatewayLog) ? readFileSync(gatewayLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    const result = calls.filter((c) => c.lastRole === 'tool').map((c) => c.lastText).find((t) => t.includes('saved note')) ?? '';
    record(
      "the agent's recall_memory finds a saved note by meaning in the real daemon",
      !!answered && result.includes('Docker Compose') && result.includes('(related by meaning)'),
      JSON.stringify(result.slice(0, 260)),
    );
  }

  // 11d2. Voice input in the agent panel: the microphone button records the
  // fake microphone (Windows text-to-speech), whisper-tiny turns it into text
  // on this computer, and the words land in the message box. Nothing reaches
  // the model gateway. Esc cancels a recording; the camera stays refused.
  if (voiceWav) {
    const gatewayCalls = () => (existsSync(gatewayLog) ? readFileSync(gatewayLog, 'utf8').trim().split('\n').filter(Boolean).length : 0);
    // Parenthesized: `===` binds tighter than `||`, so an unwrapped state would make every comparison truthy.
    const state = `((document.querySelector('.sunday-agent-input-row .sunday-mic') || {}).dataset?.voiceState || '')`;
    const hint = `(document.querySelector('.sunday-agent-hint') || {}).textContent || ''`;
    const value = `(document.querySelector('.sunday-agent-input') || {}).value || ''`;
    const micShown = await waitFor(`!!document.querySelector('.sunday-agent-input-row .sunday-mic')`, 10000);
    await evaluate(`(() => { const i = document.querySelector('.sunday-agent-input'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(i, 'Please'); i.dispatchEvent(new Event('input', { bubbles: true })); i.setSelectionRange(6, 6); return true; })()`);
    const callsBefore = gatewayCalls();
    let info = { micShown: !!micShown };
    if (micShown) {
      await clickAt('.sunday-agent-input-row .sunday-mic');
      const recording = await waitFor(`${state} === 'recording'`, 10000);
      const listening = await evaluate(hint);
      await sleep(6500);
      await clickAt('.sunday-agent-input-row .sunday-mic');
      const done = await waitFor(`${state} === 'idle' && (${value}).length > 'Please'.length`, 90000);
      const text = await evaluate(value);
      const focused = await evaluate(`document.activeElement === document.querySelector('.sunday-agent-input')`);
      await snap('06h-voice-agent');
      info = { ...info, recording: !!recording, listening, done: !!done, text, focused, gatewayCallsDuring: gatewayCalls() - callsBefore };
    }
    const words = String(info.text || '').toLowerCase();
    record(
      'the microphone button in the agent panel turns a spoken sentence into text at the cursor, on this computer: nothing goes to the model gateway',
      !!info.recording && /^Listening 0:0\d/.test(String(info.listening)) && !!info.done && words.startsWith('please ')
        && words.includes('contact form') && words.includes('portfolio') && info.focused === true && info.gatewayCallsDuring === 0,
      JSON.stringify(info),
    );

    // Esc cancels: the box keeps what it had, and the hint says so.
    const before = await evaluate(value);
    await clickAt('.sunday-agent-input-row .sunday-mic');
    const rec2 = await waitFor(`${state} === 'recording'`, 10000);
    await sleep(800);
    await key('Escape', 'Escape', 27);
    const cancelled = await waitFor(`${state} === 'idle' && (${hint}).includes('Recording cancelled')`, 5000);
    const after = await evaluate(value);
    // The camera is never allowed, even to Sunday's own page.
    const camera = await evaluate(`navigator.mediaDevices.getUserMedia({ video: true }).then((s) => { for (const t of s.getTracks()) t.stop(); return 'allowed'; }, (e) => e.name)`);
    record(
      "Esc cancels a voice recording and keeps the message box as it was; the camera is refused even to Sunday's own window",
      !!rec2 && !!cancelled && after === before && camera === 'NotAllowedError',
      JSON.stringify({ recording: !!rec2, cancelled: !!cancelled, unchanged: after === before, camera }),
    );

    // Settings > Voice input off removes the button; on brings it back.
    await evaluate('window.sunday.settings.set({ voiceInput: false })');
    const hidden = await waitFor(`!document.querySelector('.sunday-agent-input-row .sunday-mic')`, 5000);
    await evaluate('window.sunday.settings.set({ voiceInput: true })');
    const back = await waitFor(`!!document.querySelector('.sunday-agent-input-row .sunday-mic')`, 5000);
    record('turning Voice input off in Settings removes the microphone button, and on brings it back', !!hidden && !!back, JSON.stringify({ hidden: !!hidden, back: !!back }));
    await evaluate(`(() => { const i = document.querySelector('.sunday-agent-input'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  } else {
    console.log('voice checks skipped: no Windows text-to-speech voice (or --smoke)');
  }

  // 11e. Signed out with no key: the agent panel offers Sign in itself. No
  // setup steps, no environment variables. (The token is taken away in the
  // main process only; the running daemon keeps its own copy.)
  if (!SMOKE) {
    const mEval = async (expression) => (await main.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
    await mEval(`(() => { globalThis.__fcToken = process.env.SUNDAY_API_TOKEN; delete process.env.SUNDAY_API_TOKEN; return true; })()`);
    await evaluate(`window.dispatchEvent(new CustomEvent('sunday:account:changed'))`);
    const card = `(() => { const c = document.querySelector('.sunday-signin-card'); return c ? (c.textContent || '') : ''; })()`;
    const shown = await waitFor(`(${card}).includes('Sign in to use Sunday')`, 5000);
    const text = String(await evaluate(card));
    await snap('04b-agent-sign-in');
    await mEval(`(() => { process.env.SUNDAY_API_TOKEN = globalThis.__fcToken; return true; })()`);
    await evaluate(`window.dispatchEvent(new CustomEvent('sunday:account:changed'))`);
    const gone = await waitFor(`!document.querySelector('.sunday-signin-card')`, 5000);
    record('signed out with no key, the agent panel offers Sign in itself, with no setup steps',
      shown && !/API_KEY|SUNDAY_|pnpm|env/i.test(text) && gone, JSON.stringify({ text: text.slice(0, 160), gone }));
  }

  // 11f. Sunday Chat: the title-bar Chat button opens a separate window for
  // plain conversation, built in (no setup). The window cannot reach the IDE,
  // and the model gets no tools: the FC_AGENT word, which makes the stand-in
  // gateway ask for write_file whenever that tool is offered, writes nothing.
  if (!SMOKE) {
    await key('Escape', 'Escape', 27);
    const chatBtn = await clickAt('.sunday-chat-open');
    let chatTarget = null;
    try {
      chatTarget = await findTarget(RENDERER_PORT, (t) => t.type === 'page' && /chat\.html/.test(t.url));
    } catch { /* recorded below */ }
    let chatInfo = { chatBtn: chatBtn !== false, target: !!chatTarget };
    let chatOk = false;
    let chatVoice = null;
    let chatHome = null;
    let chatSaved = null;
    if (chatTarget) {
      const ide = page;
      const chat = await connect(chatTarget.webSocketDebuggerUrl);
      page = chat; // evaluate, key and snap act on the chat window
      try {
        await chat.send('Emulation.setFocusEmulationEnabled', { enabled: true });
        const ready = await waitFor(`!!document.querySelector('.sunday-chat-input')`, 15000);
        const iso = await evaluate(`({ ide: typeof window.sunday, chat: typeof window.sundayChat })`);
        chatHome = await evaluate(`({
          greeting: (document.querySelector('.sunday-chat-greeting') || {}).textContent || '',
          homeBox: !!document.querySelector('.sunday-chat-box.home'),
          side: !!document.querySelector('.sunday-chat-side'),
          recents: (document.querySelector('.sunday-chat-side-list') || {}).textContent || '',
          account: (document.querySelector('.sunday-chat-account') || {}).textContent || '',
        })`);
        await snap('04b-sunday-chat-home');
        const logLines = () => (existsSync(gatewayLog) ? readFileSync(gatewayLog, 'utf8').trim().split('\n').filter(Boolean) : []);
        const before = logLines().length;
        const filesBefore = existsSync(join(ws, 'agent-made.txt')) ? readFileSync(join(ws, 'agent-made.txt'), 'utf8') : null;
        rmSync(join(ws, 'agent-made.txt'), { force: true });
        await evaluate(`document.querySelector('.sunday-chat-input').focus()`);
        await page.send('Input.insertText', { text: 'FC_AGENT hello from Sunday Chat' });
        await key('Enter', 'Enter', 13, 0, '\r');
        const answered = await waitFor(`[...document.querySelectorAll('.sunday-chat-msg.assistant')].some((m) => (m.textContent || '').includes('FAKE_AGENT_HELLO'))`, 30000);
        const call = logLines().slice(before).map((l) => JSON.parse(l)).find((c) => c.lastRole === 'user' && c.lastText.includes('hello from Sunday Chat'));
        const wrote = existsSync(join(ws, 'agent-made.txt'));
        if (filesBefore !== null) writeFileSync(join(ws, 'agent-made.txt'), filesBefore);
        await snap('04c-sunday-chat');
        if (voiceWav) {
          // Voice input in Sunday Chat: the same local speech model, through the chat window's own bridge.
          const st = `((document.querySelector('.sunday-chat-box .sunday-mic') || {}).dataset?.voiceState || '')`;
          const mic = await waitFor(`!!document.querySelector('.sunday-chat-box .sunday-mic')`, 10000);
          let v = { mic: !!mic };
          if (mic) {
            await clickAt('.sunday-chat-box .sunday-mic');
            const rec = await waitFor(`${st} === 'recording'`, 10000);
            await sleep(6500);
            await clickAt('.sunday-chat-box .sunday-mic');
            const got = await waitFor(`${st} === 'idle' && ((document.querySelector('.sunday-chat-input') || {}).value || '').length > 0`, 90000);
            v = { ...v, rec: !!rec, got: !!got, text: await evaluate(`(document.querySelector('.sunday-chat-input') || {}).value || ''`) };
            await snap('04d-sunday-chat-voice');
          }
          chatVoice = v;
        }
        {
          const chatsDir = join(home, '.sunday-ide', 'chats');
          const files = () => (existsSync(chatsDir) ? readdirSync(chatsDir).filter((n) => n.endsWith('.json')) : []);
          const saved = () => files().map((n) => JSON.parse(readFileSync(join(chatsDir, n), 'utf8')));
          const doneReplies = `document.querySelectorAll('.sunday-chat-msg.assistant.done').length`;
          const sendChat = async (text) => {
            const before = Number(await evaluate(doneReplies)) || 0;
            await evaluate(`(() => { const el = document.querySelector('.sunday-chat-input'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); el.focus(); return true; })()`);
            await page.send('Input.insertText', { text });
            await key('Enter', 'Enter', 13, 0, '\r');
            return !!(await waitFor(`${doneReplies} > ${before}`, 30000));
          };
          const rows = async () => (await evaluate(`JSON.stringify([...document.querySelectorAll('.sunday-chat-row')].map((r) => ({ title: (r.querySelector('.sunday-chat-row-open') || {}).textContent || '', current: r.classList.contains('current') })))`)) || '[]';
          const rowSel = (t) => `[...document.querySelectorAll('.sunday-chat-row')].find((r) => ((r.querySelector('.sunday-chat-row-open') || {}).textContent || '').includes(${JSON.stringify(t)}))`;
          const clickJs = (expr) => evaluate(`(() => { const el = ${expr}; if (!el) return false; el.click(); return true; })()`);
          const menuItem = (label) => `[...document.querySelectorAll('.sunday-chat-menu .sunday-chat-menu-item')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
          const callFor = (word) => logLines().map((l) => JSON.parse(l)).reverse().find((c) => c.lastRole === 'user' && c.lastText.includes(word));
          const info = {};
          // The first conversation was saved after its reply, titled by its first message.
          info.firstRow = !!(await waitFor(`!!(${rowSel('hello from Sunday Chat')})`, 10000));
          info.filesAfterFirst = files().length;
          // A second message in the same chat: the model sees both turns.
          info.second = await sendChat('FC_CHAT second question');
          info.secondTurns = callFor('second question')?.userTurns ?? 0;
          // New chat: the home screen again, and a second saved chat once it has a reply.
          info.newChat = await clickJs(`document.querySelector('.sunday-chat-side .sunday-chat-new')`);
          info.homeAgain = !!(await waitFor(`!!document.querySelector('.sunday-chat-greeting') && !document.querySelector('.sunday-chat-msg')`, 10000));
          info.other = await sendChat('FC_CHAT another topic entirely');
          info.otherTurns = callFor('another topic entirely')?.userTurns ?? 0;
          info.twoRows = !!(await waitFor(`document.querySelectorAll('.sunday-chat-row').length >= 2`, 10000));
          // Reopening the first chat shows its messages and continues its own conversation.
          info.reopen = await clickJs(`(${rowSel('hello from Sunday Chat')} || {}).querySelector?.('.sunday-chat-row-open')`);
          info.reloaded = !!(await waitFor(`[...document.querySelectorAll('.sunday-chat-msg.user')].some((m) => m.textContent.includes('second question'))`, 10000));
          info.third = await sendChat('FC_CHAT third question');
          const third = callFor('third question');
          info.thirdTexts = third?.userTexts ?? [];
          info.continued = info.thirdTexts.some((t) => t.includes('hello from Sunday Chat')) && info.thirdTexts.some((t) => t.includes('second question')) && !info.thirdTexts.some((t) => t.includes('another topic'));
          // Pin from the row's menu: it moves to Pinned.
          await clickJs(`(${rowSel('hello from Sunday Chat')} || {}).querySelector?.('.sunday-chat-row-more')`);
          info.pinClick = await clickJs(menuItem('Pin'));
          info.pinned = !!(await waitFor(`[...document.querySelectorAll('.sunday-chat-side-label')].some((h) => h.textContent === 'Pinned')`, 5000));
          // Rename from the conversation's title menu.
          await clickJs(`document.querySelector('.sunday-chat-title')`);
          info.renameClick = await clickJs(menuItem('Rename'));
          const box = await waitFor(`!!document.querySelector('.sunday-chat-rename.head')`, 5000);
          if (box) {
            await evaluate(`(() => { const el = document.querySelector('.sunday-chat-rename.head'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, 'FC renamed chat'); el.dispatchEvent(new Event('input', { bubbles: true })); el.focus(); return true; })()`);
            await key('Enter', 'Enter', 13, 0, '\r');
          }
          info.renamed = !!(await waitFor(`!!(${rowSel('FC renamed chat')}) && ((document.querySelector('.sunday-chat-title-text') || {}).textContent || '') === 'FC renamed chat'`, 5000));
          await snap('04e-sunday-chat-saved');
          // Search finds the other chat by words in its messages.
          await clickJs(`document.querySelector('.sunday-chat-search-open')`);
          if (await waitFor(`!!document.querySelector('.sunday-chat-search-input')`, 5000)) await page.send('Input.insertText', { text: 'another topic' });
          info.searchHit = !!(await waitFor(`[...document.querySelectorAll('.sunday-chat-hit')].some((h) => h.textContent.includes('another topic'))`, 5000));
          await snap('04f-sunday-chat-search');
          await clickJs(`document.querySelector('.sunday-chat-search [aria-label="Close search"]')`);
          // Delete the other chat (with the confirm step): its row and file go.
          await waitFor(`!!(${rowSel('another topic')})`, 5000);
          await clickJs(`(${rowSel('another topic')} || {}).querySelector?.('.sunday-chat-row-more')`);
          info.deleteClick = await clickJs(menuItem('Delete'));
          info.confirmShown = !!(await waitFor(`!!document.querySelector('.sunday-chat-confirm')`, 3000));
          await clickJs(`document.querySelector('.sunday-chat-menu-btn.danger')`);
          info.rowGone = !!(await waitFor(`!(${rowSel('another topic')})`, 5000));
          const onDisk = saved();
          info.files = onDisk.length;
          info.disk = onDisk.map((c) => ({ title: c.title, pinned: c.pinned, msgs: c.messages.length, session: !!c.sessionId }));
          info.rows = JSON.parse(await rows());
          chatSaved = info;
        }
        const wins = await main.send('Runtime.evaluate', { expression: `JSON.stringify(process.mainModule.require('electron').BrowserWindow.getAllWindows().map((w) => w.getTitle()))`, returnByValue: true });
        const titles = String(wins.result?.result?.value ?? '');
        chatOk = ready && iso.ide === 'undefined' && iso.chat === 'object' && /Sunday Chat/.test(titles) && answered && !!call
          && call.tools.length === 0 && call.chatPrompt === true && !wrote;
        chatInfo = { ...chatInfo, ready, iso, titles, answered, wrote, tools: call?.tools, chatPrompt: call?.chatPrompt };
      } finally {
        page = ide;
        try { chat.close(); } catch { /* gone */ }
        await main.send('Runtime.evaluate', { expression: `(() => { for (const w of process.mainModule.require('electron').BrowserWindow.getAllWindows()) if (!w.isDestroyed() && /Sunday Chat/.test(w.getTitle())) w.close(); return true; })()`, returnByValue: true });
      }
    }
    record('the title-bar Chat button opens Sunday Chat, a separate window with no IDE access, whose model gets no tools', chatOk, JSON.stringify(chatInfo));
    record('Sunday Chat opens on a home screen: a greeting, a large message box and a sidebar of chats',
      !!chatHome && /^Good (morning|afternoon|evening)/.test(chatHome.greeting) && chatHome.homeBox && chatHome.side, JSON.stringify(chatHome));
    {
      const c = chatSaved || {};
      record('Sunday Chat saves each conversation after a reply, titled by its first message, and New chat starts another',
        !!c.firstRow && c.filesAfterFirst === 1 && c.second && c.secondTurns >= 2 && c.newChat && c.homeAgain && c.other && c.otherTurns === 1 && c.twoRows, JSON.stringify(c));
      record('a reopened chat shows its messages and continues the same conversation (the model sees its earlier turns, not those of another chat)',
        !!c.reopen && c.reloaded && c.third && c.continued, JSON.stringify({ reopen: c.reopen, reloaded: c.reloaded, thirdTexts: c.thirdTexts }));
      const kept = (c.disk || []).find((d) => d.title === 'FC renamed chat');
      record('a chat can be pinned, renamed, found by search and deleted (with a confirm step), and that is kept on disk',
        !!c.pinned && c.renamed && c.searchHit && c.confirmShown && c.rowGone && c.files === 1 && !!kept && kept.pinned && kept.msgs === 6 && kept.session,
        JSON.stringify({ pinned: c.pinned, renamed: c.renamed, searchHit: c.searchHit, confirmShown: c.confirmShown, rowGone: c.rowGone, disk: c.disk, rows: c.rows }));
    }
    if (voiceWav) {
      const t = String(chatVoice?.text || '').toLowerCase();
      record('the microphone in Sunday Chat puts the spoken sentence in its message box', !!chatVoice?.rec && !!chatVoice?.got && t.includes('portfolio'), JSON.stringify(chatVoice));
    }
  }

  rest: {
  if (SMOKE) break rest;

  // Quest and badge notices: after the agent turn, a passing test task earns
  // Test pilot and says so. Earlier notices are dismissed the way a user would.
  {
    const unit = await evaluate(`(async () => { const l = await window.sunday.tasks.list(${JSON.stringify(ws)});
      const t = (l.tasks || []).find((x) => x.label === 'Unit tests'); if (!t) return { ok: false, error: 'no Unit tests task' };
      return window.sunday.tasks.run(${JSON.stringify(ws)}, t.id); })()`);
    let seen = '';
    const until = Date.now() + 40000;
    while (Date.now() < until) {
      const text = await evaluate(`(document.querySelector('[data-progress-notice]') || {}).textContent || ''`);
      if (text.includes('Test pilot')) { seen = text; break; }
      if (text) await clickAt('[data-progress-notice] [aria-label="Dismiss"]');
      await sleep(300);
    }
    record('after the agent is used, a passing test task shows a "Test pilot" badge notice', !!seen, seen || JSON.stringify(unit));
    if (seen) await clickAt('[data-progress-notice] [aria-label="Dismiss"]');
  }

  // 12. Safety policy: destructive command denied, harmless one not denied
  const pol = await evaluate(`(async () => { const p = window.sunday.policy;
    const bad = await p.evaluate('rm -rf /', ${JSON.stringify(ws)}); const ok = await p.evaluate('git status', ${JSON.stringify(ws)});
    return { bad: bad.decision, badTier: bad.tier, ok: ok.decision }; })()`);
  record('policy denies rm -rf / and allows git status', pol?.bad === 'deny' && pol?.ok !== 'deny', JSON.stringify(pol));

  // 12b. Workbench: menus, shortcuts and dialogs, driven like a user.
  {
    const activeTab = `(document.querySelector('.sunday-tab.active') || {}).textContent || ''`;
    const tabCount = `document.querySelectorAll('.sunday-tab').length`;
    const menu = async (top, item) => {
      await evaluate(`[...document.querySelectorAll('.sunday-menu-item > button')].find((b) => b.textContent === ${JSON.stringify(top)})?.click()`);
      await waitFor(`!!document.querySelector('[data-menu-label=${JSON.stringify(JSON.stringify(item)).slice(1, -1)}]')`, 3000);
      return evaluate(`(() => { const b = document.querySelector('[data-menu-label=${JSON.stringify(JSON.stringify(item)).slice(1, -1)}]'); if (!b) return false; b.click(); return true; })()`);
    };
    const pickInput = `document.querySelector('.sunday-quick-pick input')`;
    const focusInfo = `(() => { const a = document.activeElement; return { active: a ? a.tagName + '.' + String(a.className).slice(0, 60) : null, pick: !!document.querySelector('.sunday-quick-pick'), editors: document.querySelectorAll('.monaco-editor').length, tab: (document.querySelector('.sunday-tab.active') || {}).textContent }; })()`;
    const typeEditor = async (text) => {
      // A click during a tab switch (right after Save As) can be lost while the
      // editor swaps its model: wait until the keyboard is really in the editor.
      const inEditor = `!!document.activeElement && !!document.activeElement.closest('.monaco-editor')`;
      for (let attempt = 1; attempt <= 3; attempt++) {
        await clickAt('.monaco-editor .view-lines');
        if (await waitFor(inEditor, 1500)) break;
        console.log(`NOTE  typeEditor: click ${attempt} left focus on ${JSON.stringify(await evaluate(focusInfo))}`);
      }
      await key('End', 'End', 35, CTRL);
      await page.send('Input.insertText', { text });
      const firstLine = text.split('\n').filter(Boolean)[0];
      const shown = await waitFor(`[...document.querySelectorAll('.monaco-editor .view-line')].some((l) => (l.textContent || '').includes(${JSON.stringify(firstLine)}))`, 2000);
      if (!shown) console.log('typeEditor: text not shown', JSON.stringify(await evaluate(focusInfo)), String(await evaluate(`(() => { const el = document.querySelector('.monaco-editor .view-lines'); if (!el) return 'no editor'; const r = el.getBoundingClientRect(); const h = document.elementFromPoint(r.x + r.width / 2, r.y + Math.min(r.height / 2, 20)); return 'at click point: ' + (h ? h.tagName + '.' + String(h.className).slice(0, 60) : 'none') + ' rect=' + [r.x, r.y, r.width, r.height].map(Math.round).join(','); })()`)));
      return shown;
    };

    // Ctrl+P: Go to File
    await key('p', 'KeyP', 80, CTRL);
    if (!(await waitFor(`document.activeElement === ${pickInput}`, 5000))) console.log('Ctrl+P: picker not focused', JSON.stringify(await evaluate(focusInfo)));
    // "calcpy" is a fuzzy match for calc.py only (calc.js has no p or y).
    await page.send('Input.insertText', { text: 'calcpy' });
    await waitFor(`(document.querySelector('.sunday-quick-pick [data-pick-id]') || {}).textContent?.startsWith('calc.py')`, 8000);
    await key('Enter', 'Enter', 13, 0, '\r');
    const went = await waitFor(`(${activeTab}).includes('calc.py')`, 5000);
    record('Ctrl+P goes to a file by part of its name', went, went ? '' : JSON.stringify(await evaluate(focusInfo)));

    // Keys typed straight after Ctrl+P or Ctrl+Shift+P belong in the picker, so its
    // box must hold the keyboard before the next event runs (one microtask later),
    // not a timer later. A real key press here would race a timer only sometimes.
    const MOD = process.platform === 'darwin' ? 'metaKey' : 'ctrlKey';
    const focusedAtOnce = (k, shift, sel) => evaluate(`(async () => {
      const t = document.activeElement || document.body;
      t.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, code: 'KeyP', ${MOD}: true, shiftKey: ${shift}, bubbles: true, cancelable: true }));
      await Promise.resolve();
      const box = document.querySelector(${JSON.stringify(sel)});
      return !!box && document.activeElement === box;
    })()`);
    const boxValue = (sel) => evaluate(`(document.querySelector(${JSON.stringify(sel)}) || {}).value || ''`);
    // Leave a search in the palette first: typed straight after it opens, the new
    // text must replace it, not follow it.
    await key('P', 'KeyP', 80, CTRL | 8);
    await waitFor(`document.activeElement === document.querySelector('.sunday-palette input')`, 5000);
    await page.send('Input.insertText', { text: 'zz old search' });
    await key('Escape', 'Escape', 27);
    await waitFor(`!document.querySelector('.sunday-palette')`, 3000);
    const pickAtOnce = await focusedAtOnce('p', false, '.sunday-quick-pick input');
    await page.send('Input.insertText', { text: 'calcjs' });
    const pickTyped = await boxValue('.sunday-quick-pick input');
    await key('Escape', 'Escape', 27);
    await waitFor(`!document.querySelector('.sunday-quick-pick')`, 3000);
    const palAtOnce = await focusedAtOnce('P', true, '.sunday-palette input');
    await page.send('Input.insertText', { text: 'Save All' });
    const palTyped = await boxValue('.sunday-palette input');
    await key('Escape', 'Escape', 27);
    await waitFor(`!document.querySelector('.sunday-palette')`, 3000);
    const atOnce = pickAtOnce && pickTyped === 'calcjs' && palAtOnce && palTyped === 'Save All';
    record('keys typed straight after Ctrl+P and Ctrl+Shift+P go into the picker', atOnce,
      atOnce ? '' : JSON.stringify({ pickAtOnce, pickTyped, palAtOnce, palTyped, now: await evaluate(focusInfo) }));

    // Ctrl+W closes the editor tab, not the window
    const before = await evaluate(tabCount);
    await clickAt('.monaco-editor .view-lines');
    await key('w', 'KeyW', 87, CTRL);
    const closedTab = await waitFor(`${tabCount} === ${before - 1} && ![...document.querySelectorAll('.sunday-tab')].some((t) => (t.textContent || '').includes('calc.py'))`, 5000);
    record('Ctrl+W closes the editor tab and keeps the window', closedTab && (await evaluate('1 + 1')) === 2, `tabs ${before} -> ${await evaluate(tabCount)}`);

    // Ctrl+R must not reload the IDE (Electron's hidden default menu did)
    await evaluate('window.__fcAlive = 42');
    await key('r', 'KeyR', 82, CTRL);
    await sleep(1500);
    record('Ctrl+R does not reload the IDE', (await evaluate('window.__fcAlive')) === 42);

    // Zoom: one step per key press, and reset
    await key('=', 'Equal', 187, CTRL);
    await sleep(300);
    const zIn = await evaluate('window.sunday.zoom.get()');
    await key('0', 'Digit0', 48, CTRL);
    await sleep(300);
    const zReset = await evaluate('window.sunday.zoom.get()');
    record('Ctrl+= zooms in one step and Ctrl+0 resets', zIn === 0.5 && zReset === 0, JSON.stringify({ zIn, zReset }));

    // File > Open File… (menu click; the dialog answer is scripted)
    const opened = (await menu('File', 'Open File…')) && (await waitFor(`(${activeTab}).includes('open-me.txt')`, 5000));
    record('File > Open File… opens the chosen file', opened, String(await evaluate(activeTab)));

    // A reveal that lands after its file loads goes to the right line but does not
    // pull the keyboard out of the agent box the user is typing in.
    {
      const railBefore = await evaluate(`(document.querySelector('.sunday-rail-btn.active') || {}).title || ''`);
      await clickRail('Sunday Agent');
      await waitFor(`!!document.querySelector('.sunday-agent-input')`, 10000);
      await evaluate(`window.dispatchEvent(new CustomEvent('sunday:reveal-line', { detail: { filePath: ${JSON.stringify(join(ws, 'late-reveal.txt'))}, line: 3 } }))`);
      await evaluate(`document.querySelector('.sunday-agent-input').focus()`);
      await sleep(600); // older than a reveal from a click
      const lateOpened = (await menu('File', 'Open File…')) && (await waitFor(`(${activeTab}).includes('late-reveal.txt') && /Ln 3,/.test(document.querySelector('.sunday-statusbar')?.textContent || '')`, 8000));
      await sleep(300);
      const keptFocus = await evaluate(`document.activeElement === document.querySelector('.sunday-agent-input')`);
      record('a late reveal goes to its line without taking the keyboard from the agent box', !!lateOpened && keptFocus === true,
        JSON.stringify({ lateOpened, keptFocus, focus: await evaluate(focusInfo), status: await evaluate(`(document.querySelector('.sunday-statusbar') || {}).textContent || ''`) }).slice(0, 400));
      // The checks below work on open-me.txt, with the side bar as it was.
      if (railBefore && railBefore !== 'Sunday Agent') await clickRail(railBefore);
      await clickText('.sunday-tab', 'open-me.txt');
      await waitFor(`(${activeTab}).includes('open-me.txt')`, 5000);
    }

    // Status bar language → Change Language Mode
    await clickAt('[title="Change language mode"]');
    await waitFor(`document.activeElement === ${pickInput}`, 5000);
    await page.send('Input.insertText', { text: 'markdown' });
    await waitFor(`!!document.querySelector('.sunday-quick-pick [data-pick-id="markdown"]')`, 5000);
    await key('Enter', 'Enter', 13, 0, '\r');
    const lang = await waitFor(`(document.querySelector('[title="Change language mode"]') || {}).textContent === 'Markdown'`, 5000); // display name, not the id
    record('the status bar changes the language mode', lang, String(await evaluate(`(document.querySelector('[title="Change language mode"]') || {}).textContent`)));

    // File > Save As…: new file gets the text; the original stays as it was on disk
    await typeEditor('\nsave-as-text');
    const savedAs = (await menu('File', 'Save As…')) && (await waitFor(`(${activeTab}).includes('saved-as.txt')`, 5000));
    const asDisk = existsSync(join(ws, 'saved-as.txt')) ? readFileSync(join(ws, 'saved-as.txt'), 'utf8') : '';
    const origDisk = readFileSync(join(ws, 'open-me.txt'), 'utf8');
    record(
      'File > Save As… writes a new file and leaves the original unchanged',
      savedAs && asDisk.includes('save-as-text') && !origDisk.includes('save-as-text') && !(await evaluate(`[...document.querySelectorAll('.sunday-tab')].some((t) => (t.textContent || '').includes('open-me.txt'))`)),
      JSON.stringify({ savedAs, asDisk: asDisk.slice(0, 60), origDisk: origDisk.slice(0, 60) }),
    );

    // Help > Keyboard Shortcuts lists the bindings
    await menu('Help', 'Keyboard Shortcuts');
    const listed = await waitFor(`document.querySelectorAll('.sunday-quick-pick [data-pick-id]').length >= 30`, 5000);
    const n = await evaluate(`document.querySelectorAll('.sunday-quick-pick [data-pick-id]').length`);
    await key('Escape', 'Escape', 27);
    record('Help > Keyboard Shortcuts lists the shortcuts', listed, `${n} shortcuts`);

    // File > Auto Save: edits reach disk without Ctrl+S. First an edit typed
    // before it is turned on (turning it on saves that too: no keystroke may
    // follow to start the timer), then one typed while it is on.
    const onDisk = async (text) => {
      for (let i = 0; i < 30; i++) {
        if (readFileSync(join(ws, 'saved-as.txt'), 'utf8').includes(text)) return true;
        await sleep(200);
      }
      return false;
    };
    await typeEditor('\nauto-before');
    await menu('File', 'Auto Save');
    const savedOnTurnOn = await onDisk('auto-before');
    await typeEditor('\nauto-saved');
    const autoSaved = await onDisk('auto-saved');
    const fileTop = `[...document.querySelectorAll('.sunday-menu-item > button')].find((b) => b.textContent === 'File')`;
    await evaluate(`${fileTop}?.click()`);
    const checkedShown = await waitFor(`document.querySelector('[data-menu-label="Auto Save"]')?.getAttribute('aria-checked') === 'true'`, 3000);
    await evaluate(`document.querySelector('[data-menu-label="Auto Save"]')?.click()`); // turn it off again
    await sleep(300);
    record(
      'File > Auto Save saves what was typed before it was turned on and after, and the menu shows it is on',
      savedOnTurnOn && autoSaved && checkedShown,
      JSON.stringify({ savedOnTurnOn, autoSaved, checkedShown }),
    );

    // Run File (Ctrl+Alt+N): compile and run with the installed toolchain in a new terminal.
    {
      const ALT = 1;
      // What the terminal tabs show: the shells, and notices above them.
      const termText = `[...document.querySelectorAll('.xterm-rows, .sunday-term-notice')].map((r) => r.textContent || '').join('\\n')`;
      // An earlier check left another side bar open: files are opened from the Explorer.
      await clickRail('Explorer');
      await waitFor(`!!document.querySelector('.sunday-tree-row')`, 5000);
      const runFile = async (name) => {
        await clickText('.sunday-tree-row', name);
        if (!(await waitFor(`(${activeTab}).includes(${JSON.stringify(name)})`, 8000))) console.log(`NOTE  Run File: ${name} did not become the active tab (${await evaluate(activeTab)})`);
        await key('n', 'KeyN', 78, CTRL | ALT);
      };
      const onPath = (bin) => (process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':').some((d) =>
        ['', '.exe', '.cmd'].some((x) => d && existsSync(join(d, bin + x)) && !/WindowsApps/i.test(d)));
      if (onPath('gcc') || onPath('clang')) {
        // The Run button at the right of the editor tabs, not the shortcut.
        await clickText('.sunday-tree-row', 'hello_run.c');
        await waitFor(`(${activeTab}).includes('hello_run.c')`, 8000);
        const runBtn = await waitFor(`document.querySelector('.sunday-editor-actions')?.dataset.runTarget === 'code' && (document.querySelector('.sunday-run-btn')?.textContent || '').trim() === 'Run'`, 5000);
        if (runBtn) await clickAt('.sunday-run-btn');
        const ranC = await waitFor(`(() => { const t = [...document.querySelectorAll('.sunday-panel-tab, [role="tab"]')].some((e) => (e.textContent || '').includes('Run: hello_run.c'));
          return t && (${termText}).includes('HELLO_FROM_C 7'); })()`, 60000);
        await snap('05-terminal-run-c');
        record('the ▶ Run button compiles and runs a C program in a new terminal', runBtn && ranC, runBtn ? String(await evaluate(termText)).slice(-300) : 'no Run button for a C file');
      } else console.log('NOTE  Run File C check skipped: no gcc or clang on PATH');
      if (onPath('python') || onPath('python3') || onPath('py')) {
        await runFile('ask.py');
        const asked = await waitFor(`(${termText}).includes('number?')`, 30000);
        // Type the answer into the terminal like a user: the program reads it.
        await evaluate(`(() => { const tas = document.querySelectorAll('.xterm-helper-textarea'); tas[tas.length - 1]?.focus(); })()`);
        await page.send('Input.insertText', { text: '21' });
        await key('Enter', 'Enter', 13, 0, '\r');
        const answered = asked && (await waitFor(`(${termText}).includes('GOT 42')`, 15000));
        record('Run File runs Python and the program reads what is typed', answered, answered ? '' : String(await evaluate(termText)).slice(-300));
      } else console.log('NOTE  Run File Python check skipped: no python on PATH');
      // Go is not installed in the check's PATH (only a stand-in gopls): Sunday says what to install.
      if (!onPath('go')) {
        await runFile('main.go');
        const hint = await waitFor(`(${termText}).includes('No go found on PATH')`, 15000);
        record('Run File explains how to install a missing toolchain', hint, hint ? '' : String(await evaluate(termText)).slice(-300));
        // One click installs it: the button types the install command (not clicked here).
        const wantInstall = process.platform === 'win32' ? 'winget install --exact --id GoLang.Go' : process.platform === 'darwin' ? 'brew install go' : 'sudo apt install golang';
        const installBtn = `(() => { const b = [...document.querySelectorAll('.sunday-term-notice-action')].pop(); return b ? (b.textContent || '').trim() + '|' + b.title : 'none'; })()`;
        const offered = await waitFor(`(${installBtn}) === ${JSON.stringify('Install|' + wantInstall)}`, 10000);
        record('a missing toolchain notice has an Install button with the exact install command', offered, offered ? '' : String(await evaluate(installBtn)));
      }

      // Go Live: the Run button on an HTML page serves the folder on 127.0.0.1
      // and shows the page in a sandboxed Sunday Preview window that reloads on save.
      {
        const mainEval = async (expression) => (await main.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
        await clickText('.sunday-tree-row', 'live.html');
        await waitFor(`(${activeTab}).includes('live.html')`, 8000);
        const pageBtn = await waitFor(`document.querySelector('.sunday-editor-actions')?.dataset.runTarget === 'page' && (document.querySelector('.sunday-run-btn')?.textContent || '').trim() === 'Go Live'`, 5000);
        if (pageBtn) await clickAt('.sunday-run-btn');
        const previewInfo = `(() => { const { BrowserWindow } = process.mainModule.require('electron');
          const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && /Sunday Preview/.test(x.getTitle()));
          if (!w) return ''; const p = w.webContents.getLastWebPreferences();
          return JSON.stringify({ url: w.webContents.getURL(), title: w.getTitle(), sandbox: p.sandbox === true, node: p.nodeIntegration === true, iso: p.contextIsolation === true }); })()`;
        let preview = null;
        for (let i = 0; i < 40 && !preview; i++) {
          const raw = await mainEval(previewInfo);
          if (raw) {
            const p = JSON.parse(raw);
            if (/LIVE_V1|Live Check/.test(p.title)) preview = p;
          }
          if (!preview) await sleep(250);
        }
        const served = !!preview && /^http:\/\/127\.0\.0\.1:\d+\/live\.html$/.test(preview.url);
        record('Go Live opens the HTML page in a sandboxed Sunday Preview window, served on 127.0.0.1',
          pageBtn && served && preview.sandbox && preview.iso && !preview.node, JSON.stringify({ pageBtn, preview }));
        await snap('05b-go-live-editor');

        // Saving the page reloads the preview with the new text.
        const inPreview = (js) => mainEval(`(() => { const { BrowserWindow } = process.mainModule.require('electron');
          const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && /Sunday Preview/.test(x.getTitle()));
          return w ? w.webContents.executeJavaScript(${JSON.stringify(js)}) : null; })()`);
        let reloaded = false;
        if (served) {
          await inPreview('(window.__fcMark = 1)');
          writeFileSync(join(ws, 'live.html'), LIVE_PAGE_V1.replace('LIVE_V1', 'LIVE_V2'));
          for (let i = 0; i < 40 && !reloaded; i++) {
            await sleep(250);
            const st = await inPreview('JSON.stringify({ mark: window.__fcMark ?? null, text: document.body ? document.body.innerText : "" })');
            if (st) { const s = JSON.parse(st); reloaded = s.mark === null && s.text.includes('LIVE_V2'); }
          }
        }
        record('saving the page reloads Sunday Preview by itself', reloaded, reloaded ? '' : String(await inPreview('document.body && document.body.innerText')));

        // The status bar says Go Live is on; a click stops the server.
        const liveItem = `(() => { const b = document.querySelector('.sb-live'); return b ? b.dataset.live + '|' + (b.textContent || '').trim() : 'none'; })()`;
        const port = served ? new URL(preview.url).port : '';
        const shownLive = await waitFor(`(${liveItem}) === ${JSON.stringify('running|Live :' + port)}`, 5000);
        if (shownLive) await clickAt('.sb-live');
        const hidden = shownLive && (await waitFor(`(${liveItem}) === 'none'`, 5000));
        const refused = served && (await mainEval(`new Promise((res) => { const r = process.mainModule.require('http').get(${JSON.stringify(preview?.url ?? '')}, () => res(false)); r.on('error', () => res(true)); r.setTimeout(3000, () => { r.destroy(); res(true); }); })`));
        record('the status bar shows Go Live with its port, and a click stops the server', shownLive && hidden && refused === true, JSON.stringify({ item: await evaluate(liveItem), refused }));
        await mainEval(`(() => { const { BrowserWindow } = process.mainModule.require('electron');
          for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && /Sunday Preview/.test(w.getTitle())) w.close(); return true; })()`);
        writeFileSync(join(ws, 'live.html'), LIVE_PAGE_V1);

        // Run Dev Server: on a page in a web project the Run button starts the
        // project's dev script in its own terminal and opens the URL it prints
        // in Sunday Preview.
        if (onPath('npm')) {
          const devRow = `[...document.querySelectorAll('.sunday-tree-row')].find((x) => (x.title || '').replace(/\\\\/g, '/').endsWith('devweb/index.html'))`;
          await clickText('.sunday-tree-row', 'devweb');
          await waitFor(`!!${devRow}`, 5000);
          await evaluate(`(() => { const r = ${devRow}; if (r) r.setAttribute('data-fc', 'devweb-index'); return !!r; })()`);
          await clickAt('[data-fc="devweb-index"]');
          await waitFor(`(${activeTab}).includes('index.html')`, 8000);
          const devBtn = await waitFor(`document.querySelector('.sunday-editor-actions')?.dataset.runTarget === 'dev-server' && (document.querySelector('.sunday-run-btn')?.textContent || '').trim() === 'Run Dev Server'`, 8000);
          const devTitle = String(await evaluate(`(document.querySelector('.sunday-run-btn') || {}).title || ''`));
          if (devBtn) await clickAt('.sunday-run-btn');
          let devPreview = null;
          for (let i = 0; i < 120 && !devPreview; i++) {
            const raw = await mainEval(previewInfo);
            if (raw) {
              const p = JSON.parse(raw);
              if (/^http:\/\/127\.0\.0\.1:\d+\/$/.test(p.url)) devPreview = p;
            }
            if (!devPreview) await sleep(250);
          }
          let devText = '';
          for (let i = 0; i < 40 && devPreview && !devText.includes('DEV_SERVER_OK'); i++) {
            devText = String((await inPreview('document.body ? document.body.innerText : ""')) ?? '');
            if (!devText.includes('DEV_SERVER_OK')) await sleep(250);
          }
          const devTab = String(await evaluate(`[...document.querySelectorAll('.sunday-panel-tab, .sunday-term-tab, [role="tab"]')].map((t) => (t.textContent || '').trim()).find((t) => t.startsWith('Dev server')) || ''`));
          await snap('05c-run-dev-server');
          record('on a page in a web project the Run button is Run Dev Server: it runs the dev script in a terminal and opens the page in Sunday Preview',
            devBtn && /npm run dev in fc-devweb/.test(devTitle) && !!devPreview && devPreview.sandbox && !devPreview.node && devText.includes('DEV_SERVER_OK') && devTab.startsWith('Dev server: fc-devweb'),
            JSON.stringify({ devBtn, devTitle: devTitle.slice(0, 90), devPreview, devText: devText.slice(0, 60), devTab }));
          await mainEval(`(() => { const { BrowserWindow } = process.mainModule.require('electron');
            for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && /Sunday Preview/.test(w.getTitle())) w.close(); return true; })()`);
        }
      }
      // C with no clangd installed: the status bar says so, and a click shows how to install it.
      if (!onPath('clangd')) {
        await clickText('.sunday-tree-row', 'hello_run.c');
        await waitFor(`(${activeTab}).includes('hello_run.c')`, 8000);
        const lspItem = `(() => { const b = document.querySelector('.sb-lsp'); return b ? b.dataset.state + '|' + b.textContent + '|' + b.title : 'none'; })()`;
        const warned = await waitFor(`(${lspItem}).startsWith('missing|⚠ No clangd|')`, 10000);
        if (warned) await clickAt('.sb-lsp');
        const want = process.platform === 'win32' ? 'winget install LLVM.LLVM' : process.platform === 'darwin' ? 'brew install llvm' : 'sudo apt install clangd';
        const shown = warned && (await waitFor(`(() => { const t = [...document.querySelectorAll('.sunday-panel-tab, [role="tab"]')].some((e) => (e.textContent || '').includes('Install clangd')); return t && (${termText}).includes(${JSON.stringify(want)}) && (${termText}).includes('so C files only'); })()`, 10000));
        record('a C file with no clangd says so, and a click shows the install command', !!shown, shown ? '' : `${await evaluate(lspItem)} | ${String(await evaluate(termText)).slice(-200)}`);
      }
      // Back to the editor for the checks below.
      await clickAt('.monaco-editor .view-lines');
    }

    // Ctrl+N with a folder open: a new-file box in the Explorer
    console.log('before Ctrl+N', JSON.stringify(await evaluate(focusInfo)));
    await key('n', 'KeyN', 78, CTRL);
    const newBox = await waitFor(`!!document.querySelector('.sunday-tree-rename') && document.activeElement === document.querySelector('.sunday-tree-rename')`, 5000);
    await key('Escape', 'Escape', 27);
    record('Ctrl+N starts a new file in the Explorer', newBox, newBox ? '' : JSON.stringify(await evaluate(focusInfo)));

    // The updater only downloads what it found itself, from Sunday's releases.
    const evil = await evaluate(`window.sunday.update.download('https://evil.example.net/Sunday-Setup.exe').then(() => 'downloaded', (e) => String(e && e.message))`);
    record('the updater refuses an installer it did not find itself', /not the update Sunday found/.test(evil), evil);

    // Check for updates is a button in the title bar, next to Sign in, and only there.
    const updPlace = JSON.parse(await evaluate(`JSON.stringify((() => { const a = document.querySelector('.sunday-titlebar-actions');
      const b = a && a.querySelector('.sunday-update-button'); const acct = a && a.querySelector('.sunday-account');
      return { inTitle: !!b, beforeAccount: !!(b && acct && (b.compareDocumentPosition(acct) & Node.DOCUMENT_POSITION_FOLLOWING)),
        copies: document.querySelectorAll('.sunday-update-button, .sunday-update-pill').length, label: b ? b.getAttribute('aria-label') : '' }; })())`));
    let updDialog = false;
    if (updPlace.inTitle) {
      await clickAt('.sunday-titlebar-actions .sunday-update-button');
      updDialog = await waitFor(`!!document.querySelector('.sunday-update-modal[role="dialog"]')`, 5000);
      if (updDialog) await clickAt('.sunday-update-close');
      await waitFor(`!document.querySelector('.sunday-update-modal')`, 3000);
    }
    record('the title bar has one Check for updates button, next to Sign in, and it opens the update dialog',
      updPlace.inTitle && updPlace.beforeAccount && updPlace.copies === 1 && updDialog, JSON.stringify({ ...updPlace, updDialog }));

    // Closing with unsaved changes asks first: Cancel keeps the window and the edit.
    await clickText('.sunday-tab', 'saved-as.txt');
    await typeEditor('\nunsaved-at-close');
    await waitFor(`[...document.querySelectorAll('.sunday-tab')].some((t) => (t.textContent || '').includes('saved-as.txt') && !!t.querySelector('.dirty-dot'))`, 5000);
    void evaluate('window.sunday.window.close()').catch(() => undefined);
    await sleep(1500);
    const stillOpen = (await evaluate('1 + 1').catch(() => 0)) === 2 && app.exitCode === null;
    const stillDirty = stillOpen && (await evaluate(`[...document.querySelectorAll('.sunday-tab')].some((t) => !!t.querySelector('.dirty-dot'))`));
    record('closing with unsaved changes asks; Cancel keeps the window and the edit', stillOpen && stillDirty, JSON.stringify({ stillOpen, stillDirty }));
  }

  // 12b2. Help > Third-Party Notices opens the licences of what Sunday bundles
  // in an editor tab; a packaged app reads them (and its own LICENSE.txt) from
  // its resources folder, where the installer put them.
  {
    const label = 'Third-Party Notices';
    await evaluate(`[...document.querySelectorAll('.sunday-menu-item > button')].find((b) => b.textContent === 'Help')?.click()`);
    const shown = await waitFor(`!!document.querySelector('[data-menu-label="${label}"]')`, 3000);
    const clicked = shown && (await evaluate(`(() => { const b = document.querySelector('[data-menu-label="${label}"]'); if (!b) return false; b.click(); return true; })()`));
    const opened = clicked && (await waitFor(`((document.querySelector('.sunday-tab.active') || {}).textContent || '').includes('THIRD-PARTY-NOTICES.md')`, 8000));
    // The tab shows before the file's text arrives: wait for the title line. Monaco draws spaces as no-break spaces.
    const editorTextJs = `((document.querySelector('.monaco-editor .view-lines') || {}).textContent || '').replace(/\\u00a0/g, ' ')`;
    if (opened) await waitFor(`${editorTextJs}.includes('Third-Party Notices')`, 8000);
    const text = opened ? String(await evaluate(editorTextJs)) : '';
    const where = await evaluate(`window.sunday.app.noticesPath()`);
    // Windows and Linux keep resources next to the binary; a macOS app in Contents/Resources.
    const resDir = packaged ? (process.platform === 'darwin' ? join(dirname(packaged), '..', 'Resources') : join(dirname(packaged), 'resources')) : null;
    const inResources = !packaged || (typeof where === 'string' && resolve(where) === join(resDir, 'THIRD-PARTY-NOTICES.md') && existsSync(join(resDir, 'LICENSE.txt')));
    const licenceOk = !packaged || readFileSync(join(resDir, 'LICENSE.txt'), 'utf8').includes('Apache License');
    if (opened) { await clickAt('.monaco-editor .view-lines'); await key('w', 'KeyW', 87, CTRL); await waitFor(`![...document.querySelectorAll('.sunday-tab')].some((t) => (t.textContent || '').includes('THIRD-PARTY-NOTICES.md'))`, 5000); }
    const ok = opened && text.includes('Third-Party Notices') && inResources && licenceOk;
    record('Help > Third-Party Notices opens the licences of everything Sunday bundles (a packaged app ships them with its own LICENSE.txt)', ok,
      JSON.stringify({ shown, clicked, opened, head: text.slice(0, 40), where, inResources, licenceOk }));
  }
  // 12c. Streak: the commit made in check 8 counts. Click the flame like a user.
  {
    await waitFor(`Number((document.querySelector('[data-streak-pill]') || { dataset: {} }).dataset.streakPill) >= 1`, 10000);
    await clickAt('[data-streak-pill]');
    const opened = await waitFor(`!!document.querySelector('.sunday-streak-panel [data-streak-current]') && document.querySelectorAll('.sunday-streak-heatmap .cell').length > 0`, 8000);
    await snap('06-streak-panel');
    // Where the tab bar sits: switching tabs must not move it (one panel size for every tab).
    const tabBarTop = () => evaluate(`Math.round((document.querySelector('.sunday-streak-panel .sunday-progress-tabs') || { getBoundingClientRect: () => ({ top: -1 }) }).getBoundingClientRect().top)`);
    const tabTops = [await tabBarTop()];
    const readPanel = () => evaluate(`(() => { const p = document.querySelector('.sunday-streak-panel'); if (!p) return null;
      const today = p.querySelector('.sunday-streak-heatmap .cell.today');
      const n = (sel, key) => { const el = p.querySelector(sel); return el ? Number(el.dataset[key]) : null; };
      return { current: n('[data-streak-current]', 'streakCurrent'), cells: p.querySelectorAll('.sunday-streak-heatmap .cell').length,
        todayLevel: today ? Number(today.dataset.level) : -1, vacationLeft: n('[data-streak-vacation-left]', 'streakVacationLeft') }; })()`);
    const before = await readPanel();
    record(
      'the streak flame opens the streak panel and the heatmap shows the commit made today',
      opened && !!before && before.current >= 1 && before.cells >= 84 && before.todayLevel > 0,
      JSON.stringify(before),
    );
    await clickAt('[data-vacation-days="1"]');
    const vac = await waitFor(`Number((document.querySelector('.sunday-streak-panel [data-streak-vacation-left]') || { dataset: {} }).dataset.streakVacationLeft) === ${(before?.vacationLeft ?? 14) - 1}`, 8000);
    const after = await readPanel();
    record('a 1-day vacation is saved and uses one vacation day', vac, JSON.stringify({ before, after }));
    // Quests and Badges tabs read the same activity: today's commit, agent task and test run.
    await clickAt('[data-progress-tab="quests"]');
    const questsShown = await waitFor(`document.querySelectorAll('.sunday-streak-panel [data-quest]').length === 3`, 5000);
    const quests = await evaluate(`(() => { const p = document.querySelector('.sunday-streak-panel');
      const n = (sel, key) => { const el = p.querySelector(sel); return el ? Number(el.dataset[key]) : -1; };
      return { today: n('[data-xp-today]', 'xpToday'), total: n('[data-xp-total]', 'xpTotal'),
        quests: [...p.querySelectorAll('[data-quest]')].map((q) => q.dataset.quest + ':' + q.dataset.done) }; })()`);
    tabTops.push(await tabBarTop());
    await snap('06b-quests');
    record('the Quests tab lists three quests and the XP earned today', questsShown && quests.today > 0 && quests.total >= quests.today, JSON.stringify(quests));
    await clickAt('[data-progress-tab="badges"]');
    await waitFor(`!!document.querySelector('.sunday-streak-panel [data-badge]')`, 5000);
    const badges = await evaluate(`[...document.querySelectorAll('.sunday-streak-panel [data-badge][data-earned="true"]')].map((b) => b.dataset.badge)`);
    tabTops.push(await tabBarTop());
    await snap('06c-badges');
    record('the Badges tab shows First commit, Hello agent and Test pilot as earned',
      ['first-commit', 'hello-agent', 'test-pilot'].every((id) => badges.includes(id)), JSON.stringify(badges));
    // Rank: points from the Testing view's runs (8e), none without them.
    await clickAt('[data-progress-tab="rank"]');
    await waitFor(`!!document.querySelector('.sunday-streak-panel [data-rank]')`, 5000);
    const rank = await evaluate(`(() => { const p = document.querySelector('.sunday-streak-panel'); const r = p.querySelector('[data-rank]');
      return { rank: r ? r.dataset.rank : null, text: (r ? r.textContent : '').trim(), toNext: Number((p.querySelector('[data-rank-next]') || { dataset: {} }).dataset.rankNext),
        events: [...p.querySelectorAll('[data-rank-event]')].map((e) => e.dataset.rankEvent + ':' + ((e.querySelector('.test') || {}).textContent || '')) }; })()`);
    tabTops.push(await tabBarTop());
    await snap('06d-rank');
    // League (E.4): opt-in, against the real hosted gateway. Signed out first.
    await clickAt('[data-progress-tab="league"]');
    const leagueState = () => evaluate(`(document.querySelector('.sunday-streak-panel [data-league-state]') || { dataset: {} }).dataset.leagueState || ''`);
    const leagueAsked = () => (existsSync(hostedAudit) ? readFileSync(hostedAudit, 'utf8').split('\n').filter((l) => /"path":"\/(leagues|squads)\//.test(l)).length : 0);
    await waitFor(`!!document.querySelector('.sunday-streak-panel [data-league-state]')`, 8000);
    const signedOutState = await leagueState();
    const signedOutText = await evaluate(`(document.querySelector('.sunday-streak-panel [data-league-state]') || {}).textContent || ''`);
    tabTops.push(await tabBarTop());
    await snap('06e-league-signed-out');
    record(
      'signed out, the League tab says a Sunday account is needed and what joining would share, and asks the server nothing',
      !!hostedUrl && signedOutState === 'signed-out' && signedOutText.includes('need a Sunday account') && signedOutText.includes('the display name you choose') && leagueAsked() === 0,
      JSON.stringify({ hostedUrl: !!hostedUrl || `not started (${existsSync(hostedCli) ? 'start failed' : 'build packages/hosted-gateway first'})`, signedOutState, asked: leagueAsked() }),
    );
    // Sign in the way the gateway would (a session it issues), then reopen the tab.
    const sessionFile = join(home, '.sunday-ide', 'session.json');
    const leagueUser = 'fc-league-user';
    const leagueFile = () => { try { return JSON.parse(readFileSync(join(hostedData, 'leagues.json'), 'utf8')); } catch { return null; } };
    const reopenLeague = async () => {
      await clickAt('[data-progress-tab="rank"]');
      await waitFor(`!document.querySelector('.sunday-streak-panel [data-league-state]')`, 3000);
      await clickAt('[data-progress-tab="league"]');
    };
    if (hostedUrl) {
      mkdirSync(dirname(sessionFile), { recursive: true });
      writeFileSync(sessionFile, JSON.stringify({
        session_token: mintSession(leagueUser), refresh_token: 'fc-refresh', plan: 'free', updated_at: new Date().toISOString(),
        user: { id: leagueUser, email: '', display_name: 'Checker', avatar_url: '' },
      }));
    }
    await reopenLeague();
    const notJoined = await waitFor(`(document.querySelector('.sunday-streak-panel [data-league-state]') || { dataset: {} }).dataset.leagueState === 'not-joined'`, 8000);
    await clickAt('[data-league-name]');
    await page.send('Input.insertText', { text: 'Fc Checker' });
    await clickAt('[data-league-join]');
    const joinedNow = await waitFor(`(document.querySelector('.sunday-streak-panel [data-league-state]') || { dataset: {} }).dataset.leagueState === 'joined'`, 10000);
    const readLeague = () => evaluate(`(() => { const p = document.querySelector('.sunday-streak-panel'); const t = p.querySelector('[data-league-tier]');
      return { tier: t ? t.dataset.leagueTier : null, xp: Number(((t && t.querySelector('.unit')) || {}).textContent?.match(/\\d+/)?.[0] ?? -1),
        rows: [...p.querySelectorAll('[data-league-row]')].map((r) => r.dataset.leagueRow + ':' + ((r.querySelector('.name') || {}).textContent || '') + ':' + ((r.querySelector('.xp') || {}).textContent || '')),
        squad: (p.querySelector('[data-squad]') || { dataset: {} }).dataset.squad || '', code: (p.querySelector('[data-squad-code]') || { dataset: {} }).dataset.squadCode || '',
        squadXp: Number((p.querySelector('[data-squad-xp]') || { dataset: {} }).dataset.squadXp ?? -1),
        squadText: ((p.querySelector('[data-squad-xp]') || {}).textContent || ''),
        cheers: [...p.querySelectorAll('[data-squad-cheer]')].map((c) => c.textContent),
        error: ((p.querySelector('[data-league-error]') || {}).textContent || '') }; })()`);
    const joined = await readLeague();
    const stored = leagueFile()?.members?.[leagueUser] ?? null;
    await snap('06f-league-joined');
    record(
      "joining the league sends only the display name and this week's XP: the server keeps the name, the tier and the same XP the tab shows",
      notJoined && joinedNow && joined.tier === 'Bronze' && joined.xp > 0 && JSON.stringify(joined.rows) === JSON.stringify([`you:Fc Checkeryou:${joined.xp} XP`])
        && !!stored && stored.name === 'Fc Checker' && stored.xp === joined.xp && JSON.stringify(Object.keys(stored).sort()) === JSON.stringify(['name', 'order', 'squad', 'tier', 'week', 'xp']),
      JSON.stringify({ notJoined, joinedNow, joined, stored }),
    );
    // A squad: made in the tab, joined by a friend with the invite code typed in lower case.
    await clickAt('[data-squad-name]');
    await page.send('Input.insertText', { text: 'Night owls' });
    await clickAt('[data-squad-create]');
    await waitFor(`!!document.querySelector('.sunday-streak-panel [data-squad-code]')`, 8000);
    const made = await readLeague();
    let friendOk = false;
    if (hostedUrl && made.code) {
      const friend = mintSession('fc-friend');
      const post = (path, body) => fetch(`${hostedUrl}${path}`, { method: 'POST', headers: { authorization: `Bearer ${friend}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status);
      const week = leagueFile()?.week;
      friendOk = (await post('/leagues/join', { name: 'Asha' })) === 200 && (await post('/leagues/xp', { week, xp: 120 })) === 200 && (await post('/squads/join', { code: made.code.toLowerCase() })) === 200;
    }
    await reopenLeague();
    await waitFor(`document.querySelectorAll('.sunday-streak-panel [data-league-row]').length === 2`, 8000);
    const together = await readLeague();
    await snap('06g-league-squad');
    const wantRows = [`you:Fc Checkeryou:${joined.xp} XP`, 'other:Asha:120 XP'].sort((a, b) => Number(b.split(':')[2].split(' ')[0]) - Number(a.split(':')[2].split(' ')[0]));
    record(
      'a squad made in the tab shows an invite code; a friend who joins with it typed in lower case shows in the group and the squad, with the combined XP and their 100 XP milestone',
      /^[A-HJ-NP-Z2-9]{8}$/.test(made.code) && friendOk && together.squad === 'in' && JSON.stringify(together.rows) === JSON.stringify(wantRows)
        && together.squadXp === joined.xp + 120 && together.squadText.includes('Fc Checker, Asha') && JSON.stringify(together.cheers).includes('Asha passed 100 XP this week'),
      JSON.stringify({ code: made.code, friendOk, together }),
    );
    // Leave the squad; a wrong invite code shows the server's reason.
    await evaluate(`[...document.querySelectorAll('.sunday-streak-panel button')].find((b) => b.textContent.trim() === 'Leave squad')?.click()`);
    const leftSquad = await waitFor(`(document.querySelector('.sunday-streak-panel [data-squad]') || { dataset: {} }).dataset.squad === 'none'`, 8000);
    await clickAt('[data-squad-join-code]');
    await page.send('Input.insertText', { text: 'zzzz2222' });
    await clickAt('[data-squad-join]');
    const shownError = await waitFor(`((document.querySelector('.sunday-streak-panel [data-league-error]') || {}).textContent || '').includes('no squad has that invite code')`, 8000);
    record("leaving the squad works, and a wrong invite code shows the server's reason", leftSquad && shownError, JSON.stringify(await readLeague()));
    // Leave the league: one more click to confirm, then the record is gone from the server.
    await clickAt('[data-league-leave]');
    const asked = await waitFor(`(document.querySelector('.sunday-streak-panel [data-league-leave]') || { dataset: {} }).dataset.leagueLeave === 'confirm'`, 3000);
    const confirmText = await evaluate(`((document.querySelector('.sunday-streak-panel [data-league-leave]') || {}).textContent || '').trim()`);
    await clickAt('[data-league-leave]');
    const leftLeague = await waitFor(`(document.querySelector('.sunday-streak-panel [data-league-state]') || { dataset: {} }).dataset.leagueState === 'not-joined'`, 8000);
    const afterLeave = leagueFile();
    record(
      'Leave league asks once more, then the server deletes the record',
      asked && confirmText === 'Leave and delete my record' && leftLeague && !!afterLeave && !(leagueUser in (afterLeave.members || {})) && ('fc-friend' in (afterLeave.members || {})),
      JSON.stringify({ asked, confirmText, leftLeague, members: Object.keys(afterLeave?.members || {}) }),
    );
    // Signed out again for the checks that follow.
    rmSync(sessionFile, { force: true });
    const wantPoints = rankRunDone ? 30 : 0;
    const wantEvents = rankRunDone ? ['first-pass:test_tax_free', 'bug-fixed:test_discount_on_purpose'] : [];
    record(
      'the Rank tab shows the points from the Testing view: +20 for the fixed test, +10 for the new one, and how far the next rank is',
      rank.rank === 'novice' && rank.text === `Novice${wantPoints} points` && rank.toNext === 100 - wantPoints && JSON.stringify(rank.events) === JSON.stringify(wantEvents),
      JSON.stringify({ ...rank, rankRunDone }),
    );
    record('switching Streak, Quests, Badges, Rank and League keeps the tab bar in place', tabTops.length === 5 && tabTops[0] > 0 && tabTops.every((t) => t === tabTops[0]), JSON.stringify(tabTops));
    await key('Escape', 'Escape', 27);
    const closed = await waitFor(`!document.querySelector('.sunday-streak-panel')`, 3000);
    record('Esc closes the streak panel', closed);
  }

  // Session sync (D3), from the account menu, against the real hosted gateway
  // started above. The first sync asks for the passphrase twice; the server
  // holds only ciphertext; a memory another computer uploaded arrives here
  // while this computer's memory keeps its full text; a wrong passphrase
  // changes nothing, here or on the server.
  {
    const syncUser = 'fc-sync';
    const sessionFile = join(home, '.sunday-ide', 'session.json');
    const memFile = join(home, '.sunday', 'memory', 'memories.jsonl');
    const mark = `fc-sync-${randomBytes(4).toString('hex')}`;
    const localMem = { id: 'fc-sync-local', text: `Deploys go through the ${mark} pipeline`, timestamp: new Date().toISOString(), project: '', tags: ['deploy'], source: 'manual' };
    const otherMem = { id: 'fc-sync-other', text: `Release notes live in ${mark}-notes.md`, timestamp: new Date().toISOString(), project: '', tags: [], source: 'manual' };
    const memLines = () => (existsSync(memFile) ? readFileSync(memFile, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
    const token = hostedUrl ? mintSession(syncUser) : '';
    const pass = 'correct horse battery';
    const info = {};
    const pwInputs = `document.querySelectorAll('.sunday-sync-dialog input[type=password]')`;
    const typeAt = async (i, text) => {
      const found = await evaluate(`(() => { const el = ${pwInputs}[${i}]; if (!el) return false; el.focus(); el.select(); return true; })()`);
      if (found) await page.send('Input.insertText', { text });
    };
    const syncState = () => evaluate(`(document.querySelector('.sunday-sync-state') || { dataset: {} }).dataset.syncState || ''`);
    const syncResult = () => evaluate(`(() => { const r = document.querySelector('.sunday-sync-result'); return r ? { ok: r.classList.contains('ok'), text: r.textContent.trim() } : null; })()`);
    const openSync = async (want) => {
      await evaluate(`window.dispatchEvent(new CustomEvent('sunday:account:changed'))`);
      await waitFor(`!!document.querySelector('.sunday-account-chip')`, 8000);
      await clickAt('.sunday-account-chip');
      await waitFor(`!!document.querySelector('.sunday-account-menu .acct-sync')`, 3000);
      await clickAt('.sunday-account-menu .acct-sync');
      return waitFor(`(document.querySelector('.sunday-sync-state') || { dataset: {} }).dataset.syncState === ${JSON.stringify(want)}`, 10000);
    };
    // A second sync replaces the first result: wait until the button no
    // longer says "Syncing…" and a result is shown.
    const syncNowAndWait = async () => {
      await clickAt('.sunday-sync-go');
      await sleep(300);
      await waitFor(`(() => { const b = document.querySelector('.sunday-sync-go'); return !!document.querySelector('.sunday-sync-result') && (!b || b.textContent.trim() === 'Sync now'); })()`, 60000);
      return syncResult();
    };
    const closeSync = async () => {
      await clickAt('.sunday-sync-cancel');
      await waitFor(`!document.querySelector('.sunday-sync-dialog')`, 3000);
    };
    const serverCopy = async () => {
      const r = await fetch(`${hostedUrl}/sync/sessions`, { headers: { authorization: `Bearer ${token}` } });
      return r.status === 200 ? r.json() : { status: r.status };
    };
    // Later checks count the memories: put the folder back as it was.
    const memDir = dirname(memFile);
    const memBefore = existsSync(memFile) ? readFileSync(memFile, 'utf8') : null;
    const memDirBefore = new Set(existsSync(memDir) ? readdirSync(memDir) : []);
    try {
      if (hostedUrl) {
        mkdirSync(dirname(memFile), { recursive: true });
        writeFileSync(memFile, memLines().filter((m) => !String(m.id).startsWith('fc-sync-')).map((m) => JSON.stringify(m)).concat(JSON.stringify(localMem)).join('\n') + '\n');
        mkdirSync(dirname(sessionFile), { recursive: true });
        writeFileSync(sessionFile, JSON.stringify({
          session_token: token, refresh_token: 'fc-refresh', plan: 'free', updated_at: new Date().toISOString(),
          user: { id: syncUser, email: '', display_name: 'Checker', avatar_url: '' },
        }));
        // 1. First sync: two passphrase fields; the server gets ciphertext only.
        info.first = await openSync('no-copy');
        info.fields = await evaluate(`${pwInputs}.length`);
        await typeAt(0, pass);
        await typeAt(1, pass);
        await snap('09a-sync-first');
        info.firstResult = await syncNowAndWait();
        await snap('09b-sync-uploaded');
        const copy1 = await serverCopy();
        info.uploaded = typeof copy1.blob === 'string' && copy1.blob.length > 0;
        info.plainOnServer = JSON.stringify(copy1).includes(mark);
        await closeSync();
        // 2. Another computer adds a memory to the account's copy.
        const sync = await import(pathToFileURL(join(IDE, '..', 'context', 'dist', 'session-sync.js')).href);
        const payload = sync.readSyncPayload(await sync.decryptSyncBlob(copy1.blob, pass));
        info.firstHadText = payload.memories.some((m) => m.id === localMem.id && m.text === localMem.text);
        const other = { version: 2, exportedAt: new Date().toISOString(), memories: [...payload.memories, otherMem], rules: payload.rules, sessions: [], sessionsLeftOut: 0 };
        const blob2 = await sync.encryptSyncBlob(other, pass, sync.SYNC_MIN_ITERATIONS);
        const put = await fetch(`${hostedUrl}/sync/sessions`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ blob: blob2, updated_at: new Date(Date.now() + 1000).toISOString(), base_updated_at: copy1.updated_at }),
        });
        info.otherUploaded = put.status === 200;
        // 3. A wrong passphrase: an error, and nothing changes here or there.
        const before = readFileSync(memFile, 'utf8');
        const copyBefore = await serverCopy();
        info.second = await openSync('copy');
        info.fields2 = await evaluate(`${pwInputs}.length`);
        await typeAt(0, 'not the passphrase');
        info.wrongResult = await syncNowAndWait();
        await snap('09c-sync-wrong-passphrase');
        info.localUnchanged = readFileSync(memFile, 'utf8') === before;
        info.serverUnchanged = (await serverCopy()).updated_at === copyBefore.updated_at;
        // 4. The right passphrase: the other computer's memory arrives, ours keeps its text.
        await typeAt(0, pass);
        info.rightResult = await syncNowAndWait();
        await snap('09d-sync-added');
        const mems = memLines();
        info.gotOther = mems.some((m) => m.id === otherMem.id && m.text === otherMem.text);
        info.keptLocal = mems.some((m) => m.id === localMem.id && m.text === localMem.text);
        await closeSync();
      }
    } catch (e) {
      // A step that broke fails the checks below with its reason, not the run.
      info.error = String(e?.message ?? e).slice(0, 200);
    } finally {
      rmSync(sessionFile, { force: true });
      if (memBefore === null) rmSync(memFile, { force: true });
      else writeFileSync(memFile, memBefore);
      if (existsSync(memDir)) {
        for (const f of readdirSync(memDir)) if (!memDirBefore.has(f)) rmSync(join(memDir, f), { recursive: true, force: true });
      }
      await evaluate(`window.dispatchEvent(new CustomEvent('sunday:account:changed'))`).catch(() => undefined);
    }
    record(
      'Sync with your account: the first sync asks for the passphrase twice, and the server stores only ciphertext',
      !!hostedUrl && !!info.first && info.fields === 2 && info.firstResult?.ok === true && info.uploaded && !info.plainOnServer && info.firstHadText,
      JSON.stringify({ hostedUrl: !!hostedUrl, first: info.first, fields: info.fields, result: info.firstResult, uploaded: info.uploaded, plainOnServer: info.plainOnServer, firstHadText: info.firstHadText, error: info.error }),
    );
    record(
      'a wrong sync passphrase shows an error and changes nothing on this computer or on the server',
      !!info.second && info.fields2 === 1 && info.wrongResult?.ok === false && /passphrase/i.test(info.wrongResult?.text || '') && info.localUnchanged && info.serverUnchanged,
      JSON.stringify({ second: info.second, fields: info.fields2, result: info.wrongResult, localUnchanged: info.localUnchanged, serverUnchanged: info.serverUnchanged, error: info.error }),
    );
    record(
      "syncing again brings in a memory another computer uploaded, and this computer's memory keeps its full text",
      info.otherUploaded && info.rightResult?.ok === true && info.gotOther && info.keptLocal,
      JSON.stringify({ otherUploaded: info.otherUploaded, result: info.rightResult, gotOther: info.gotOther, keptLocal: info.keptLocal, error: info.error }),
    );
  }

  // Sunday Ops: tabs carry no fake shortcut labels, and the palette opens the named tab.
  {
    await key('P', 'KeyP', 80, CTRL | 8 /* Shift */);
    await waitFor(`document.activeElement === document.querySelector('.sunday-palette input')`, 5000);
    await page.send('Input.insertText', { text: 'Sunday Ops: Security' });
    await sleep(200);
    await key('Enter', 'Enter', 13, 0, '\r');
    const onSecurity = await waitFor(`(document.querySelector('.ops-tab.active')?.textContent || '').trim() === 'Security'`, 8000);
    const labels = await evaluate(`[...document.querySelectorAll('.ops-tab')].map((t) => (t.textContent || '').trim())`);
    const clean = Array.isArray(labels) && labels.length === 10 && new Set(labels).size === 10 && labels.every((l) => !/\bF\d+\b|Brain/.test(l));
    record('the Ops palette command opens its own tab, and tab names carry no fake shortcuts', onSecurity && clean, JSON.stringify(labels));
  }

  // Memory: the built-in model finds a note that shares no words with the
  // search, and marks it; a plain word match carries no such mark.
  {
    await evaluate(`[...document.querySelectorAll('.ops-tab')].find((t) => (t.textContent || '').trim() === 'Memory')?.click()`);
    const listed = await waitFor(`document.querySelectorAll('.ops-result').length === 2`, 8000);
    const search = async (q) => {
      await evaluate(`(() => { const i = document.querySelector('input[aria-label="Search memories"]'); i.focus(); i.select(); })()`);
      await page.send('Input.insertText', { text: q });
    };
    const rows = () => evaluate(`[...document.querySelectorAll('.ops-result')].map((r) => [r.dataset.matchedBy, (r.textContent || '').slice(0, 40), (r.textContent || '').includes('similar meaning')])`);
    await search('ship containers to the test server');
    const byMeaning = await waitFor(
      `(() => { const r = [...document.querySelectorAll('.ops-result')]; return r.length === 1 && r[0].dataset.matchedBy === 'meaning' && r[0].textContent.includes('Docker Compose') && r[0].textContent.includes('similar meaning'); })()`,
      30000,
    );
    await snap('memory-search-by-meaning');
    record('Memory search finds a note by meaning alone and marks it', listed && byMeaning, JSON.stringify(await rows()));
    await search('tabs');
    const byWords = await waitFor(
      `(() => { const r = [...document.querySelectorAll('.ops-result')]; return r.length === 1 && r[0].textContent.includes('tabs over spaces') && r[0].dataset.matchedBy !== 'meaning' && !r[0].textContent.includes('similar meaning'); })()`,
      15000,
    );
    record('a word match in Memory search carries no meaning mark', byWords, JSON.stringify(await rows()));
  }

  // Agent browser, from the Ops view's Browser tab, as a user would: it is
  // off until turned on (the tab says so, and one click turns it on); then a
  // page on this computer opens in the Chrome or Edge already installed
  // (Sunday downloads no browser), the axe scan finds the page's unlabelled
  // button and image, and two captures of the same page diff as unchanged.
  // Turned off again, the tab says it is off.
  {
    const { createServer: createHttpServer } = await import('node:http');
    const site = createHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><html lang="en"><title>Sunday browser check</title><main><h1>Agent browser</h1><img src="data:,"><button></button></main></html>');
    });
    await new Promise((r) => site.listen(0, '127.0.0.1', r));
    const siteUrl = `http://127.0.0.1:${site.address().port}/`;
    const opsButton = (label) => `[...document.querySelectorAll('.ops-panel button')].find((b) => (b.textContent || '').trim().startsWith(${JSON.stringify(label)}))`;
    const clickOps = (label) => evaluate(`(() => { const b = ${opsButton(label)}; if (!b) return false; b.click(); return true; })()`);
    const offShown = `!!document.querySelector('.ops-browser-off')`;
    const info = {};
    try {
      await evaluate(`[...document.querySelectorAll('.ops-tab')].find((t) => (t.textContent || '').trim() === 'Browser')?.click()`);
      info.tab = await waitFor(`!!document.querySelector('.ops-panel .ops-input')`, 8000);
      await evaluate(`(() => { const i = document.querySelector('.ops-panel .ops-input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(siteUrl)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await clickOps('Open');
      info.offFirst = await waitFor(offShown, 30000);
      info.offText = await evaluate(`(document.querySelector('.ops-browser-off') || {}).textContent || ''`);
      await clickOps('Turn it on');
      info.offGone = await waitFor(`!(${offShown})`, 8000);
      info.saved = (await evaluate('window.sunday.settings.get()'))?.agentBrowser === true;
      await clickOps('Open');
      info.opened = await waitFor(`((document.querySelector('.ops-browser-opened') || {}).textContent || '').includes('Sunday browser check')`, 90000);
      info.openedText = await evaluate(`(document.querySelector('.ops-browser-opened') || {}).textContent || ''`);
      info.error = await evaluate(`(document.querySelector('.ops-panel .ops-error, .ops-panel .error') || {}).textContent || ''`);
      await clickOps('Run axe-core scan');
      info.scanned = await waitFor(`(() => { const ids = [...document.querySelectorAll('.ops-panel .ops-table td.mono')].map((c) => c.textContent); return ids.includes('button-name') && ids.includes('image-alt'); })()`, 60000);
      info.rules = await evaluate(`[...document.querySelectorAll('.ops-panel .ops-table td.mono')].map((c) => c.textContent).filter((t) => !t.startsWith('×'))`);
      await clickOps('Capture A');
      await waitFor(`!!(${opsButton('Diff (1 captured)')})`, 30000);
      await clickOps('Capture B');
      await waitFor(`!!(${opsButton('Diff (2 captured)')})`, 30000);
      await clickOps('Diff (2 captured)');
      info.diff = await waitFor(`[...document.querySelectorAll('.ops-panel .ops-result.mono')].some((r) => / pixels differ /.test(r.textContent || ''))`, 30000);
      info.diffText = await evaluate(`([...document.querySelectorAll('.ops-panel .ops-result.mono')].find((r) => / pixels differ /.test(r.textContent || '')) || {}).textContent || ''`);
      await snap('ops-agent-browser');
      // Off again: the daemon closes the browser, and the tab says it is off.
      await evaluate('window.sunday.settings.set({ agentBrowser: false })');
      await clickOps('Open');
      info.offAgain = await waitFor(offShown, 30000);
    } finally {
      site.close();
      await evaluate('window.sunday.settings.set({ agentBrowser: false })').catch(() => undefined);
    }
    const unchanged = /^0\//.test(String(info.diffText).trim());
    record(
      'the Ops Browser tab says the agent browser is off, one click turns it on, and it is off again when turned off in Settings',
      !!info.tab && !!info.offFirst && /The agent browser is off/.test(String(info.offText)) && !!info.offGone && info.saved && !!info.offAgain,
      JSON.stringify({ offFirst: info.offFirst, offText: info.offText, offGone: info.offGone, saved: info.saved, offAgain: info.offAgain }),
    );
    record(
      'the agent browser opens a page on this computer in the installed Chrome or Edge, and its axe scan finds the unlabelled button and image',
      !!info.opened && !!info.scanned,
      JSON.stringify({ opened: info.opened, openedText: info.openedText, error: info.error, rules: info.rules }),
    );
    record(
      'two screenshots of the same page in the agent browser diff as unchanged',
      !!info.diff && unchanged,
      JSON.stringify({ diff: info.diff, diffText: info.diffText }),
    );
  }

  // 12d. Multi-root workspace, driven like a user: File > Add Folder to
  // Workspace shows both folders as roots; Save Workspace As writes a
  // .code-workspace file with paths relative to it; the Explorer's context
  // menu on a folder root offers Remove Folder from Workspace (and no Delete),
  // which leaves one folder and updates the file; Open Workspace from File
  // reads a hand-written file (comments, trailing commas, a relative path, a
  // name). Open Folder then makes it one folder again.
  {
    const ws2 = mkdtempSync(join(tmpdir(), 'sunday-fc-ws2-'));
    const wsDir = mkdtempSync(join(tmpdir(), 'sunday-fc-wsfile-'));
    extraTemp.push(ws2, wsDir);
    writeFileSync(join(ws2, 'lib-only.txt'), 'only in the second folder\n');
    writeFileSync(join(ws2, 'test_lib.py'), "import os\n\ndef test_lib_runs_in_its_folder():\n    assert os.path.exists('lib-only.txt')\n");
    const git2 = (...args) =>
      execFileSync('git', ['-c', 'user.name=feature-check', '-c', 'user.email=fc@example.invalid', ...args], { cwd: ws2, stdio: 'pipe' }).toString();
    git2('init', '-q', '-b', 'main');
    git2('add', '-A');
    git2('commit', '-q', '-m', 'library fixture');
    const wsFile = join(wsDir, 'team.code-workspace');
    const eqPath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
    const stub = (expr) => main.send('Runtime.evaluate', {
      expression: `(() => { const { dialog } = process.mainModule.require('electron'); ${expr}; return true; })()`,
      returnByValue: true,
    });
    const stubOpen = (p) => stub(`dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(p)}] })`);
    const stubSave = (p) => stub(`dialog.showSaveDialog = async () => ({ canceled: false, filePath: ${JSON.stringify(p)} })`);
    const menuItem = (item) => `document.querySelector('[data-menu-label=${JSON.stringify(JSON.stringify(item)).slice(1, -1)}]')`;
    const fileMenu = async (item) => {
      await evaluate(`[...document.querySelectorAll('.sunday-menu-item > button')].find((b) => b.textContent === 'File')?.click()`);
      await waitFor(`!!${menuItem(item)}`, 3000);
      return evaluate(`(() => { const b = ${menuItem(item)}; if (!b) return false; b.click(); return true; })()`);
    };
    const readWs = () => { try { return JSON.parse(readFileSync(wsFile, 'utf8')); } catch { return null; } };
    const name1 = basename(ws);
    const name2 = basename(ws2);
    const roots = `[...document.querySelectorAll('.sunday-tree-row.root .name')].map((e) => e.textContent)`;
    const rowNames = `[...document.querySelectorAll('.sunday-tree-row .name')].map((e) => e.textContent)`;
    const title = `(document.querySelector('.sunday-titlebar .folder-name') || {}).textContent || ''`;
    const state = async () => JSON.stringify({ roots: await evaluate(roots), title: await evaluate(title) });
    await clickRail('Explorer');

    // Language servers: Pyright takes folder changes; the stand-in gopls reads
    // folders only when it starts, so Sunday must start it again. Both run
    // (their errors are shown) before the folder is added.
    const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(200); } return !!fn(); };
    const fakeLsEntries = () => { try { return readFileSync(fakeLsLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
    const fakeInits = () => fakeLsEntries().filter((e) => e.event === 'initialize');
    // Each server answers a hover on its own error, so it is running. The
    // Explorer has just been shown: wait for its rows before clicking.
    const activeTabText = `((document.querySelector('.sunday-tab.active') || {}).textContent || '')`;
    const openFromExplorer = async (name, text) => {
      await waitFor(`[...document.querySelectorAll('.sunday-tree-row')].some((r) => (r.textContent || '').trim().endsWith(${JSON.stringify(name)}))`, 8000);
      const clicked = await clickText('.sunday-tree-row', name);
      const shown = await waitFor(`(${activeTabText}).includes(${JSON.stringify(name)}) && (() => { const l = document.querySelector('.monaco-editor .view-lines'); return !!l && l.textContent.includes(${JSON.stringify(text)}); })()`, 12000);
      return { clicked, shown, active: await evaluate(activeTabText) };
    };
    const pyOpen = await openFromExplorer('calc.py', 'add(1, 2)');
    const pyHover = await hoverErrorUntil('is not assignable to declared type "str"');
    const pyUp = pyHover.ok;
    if (!pyUp) await snap('workspace-lsp-python-hover');
    const goOpen = await openFromExplorer('main.go', 'func main');
    const goHover = await hoverErrorUntil('FAKE_LS_HOVER', 30000);
    const goUp = goHover.ok;
    if (!goUp) await snap('workspace-lsp-go-hover');
    const initsBefore = fakeInits().length;
    const lspLogFrom = lspWarnings.length;
    const folderLines = () => lspWarnings.slice(lspLogFrom).filter((l) => l.includes('workspace folders'));
    const reopenedAfterLastStart = () => { const e = fakeLsEntries(); const i = e.map((x) => x.event).lastIndexOf('initialize'); return i >= 0 && e.slice(i + 1).some((x) => x.event === 'open' && x.file === 'main.go'); };

    await stubOpen(ws2);
    await fileMenu('Add Folder to Workspace…');
    const added = await waitFor(`(() => { const r = ${roots}; return r.length === 2 && r[0] === ${JSON.stringify(name1)} && r[1] === ${JSON.stringify(name2)}
      && (${rowNames}).includes('lib-only.txt') && (${title}) === 'Untitled (Workspace)'; })()`, 10000);
    await snap('workspace-two-folders');
    record('File > Add Folder to Workspace shows both folders as roots in the Explorer', added, await state());
    {
      const both = `${name1}, ${name2}`;
      const pyTold = await until(() => folderLines().includes(`[lsp] builtin:python workspace folders: ${both} (sent to the server)`), 10000);
      const goRestarted = await until(() => { const s = fakeInits(); return s.length === initsBefore + 1 && JSON.stringify(s.at(-1).folders) === JSON.stringify([name1, name2]); }, 20000);
      const goReopened = await until(reopenedAfterLastStart, 20000);
      const othersLeft = !folderLines().some((l) => /^\[lsp\] builtin:(typescript|css|html|json) /.test(l));
      record(
        'Language servers get the added folder: Pyright is told, a server that reads folders only at start is started again with both and gets its open file back, the others are left alone',
        pyUp && goUp && pyTold && goRestarted && goReopened && othersLeft,
        JSON.stringify({ pyUp, goUp, pyTold, goRestarted, goReopened, othersLeft, ...(pyUp ? {} : { pyHover: pyHover.last, pyOpen }), ...(goUp ? {} : { goHover: goHover.last, goOpen }), lines: folderLines(), fake: fakeLsEntries().slice(-3) }),
      );
    }

    // Search and Ctrl+P cover every folder, each result under its folder's name.
    writeFileSync(join(ws, 'ws-needle.txt'), 'wsneedle7 in the first folder\n');
    writeFileSync(join(ws2, 'lib-needle.txt'), 'wsneedle7 in the second folder\n');
    await clickRail('Search');
    await waitFor(`!!document.querySelector('.sunday-search-input')`, 5000);
    await clickAt('.sunday-search-input');
    await key('a', 'KeyA', 65, CTRL);
    await page.send('Input.insertText', { text: 'wsneedle7' });
    const files = `[...document.querySelectorAll('.sunday-search-file-header')].map((h) => (h.textContent || '').trim())`;
    const both = await waitFor(`(() => { const f = ${files};
      return f.some((t) => t.includes('ws-needle.txt') && t.includes(${JSON.stringify(name1)})) && f.some((t) => t.includes('lib-needle.txt') && t.includes(${JSON.stringify(name2)})); })()`, 10000);
    await snap('workspace-search');
    record('Search finds matches in every workspace folder, each under its folder name', both, JSON.stringify(await evaluate(files)));
    await key('p', 'KeyP', 80, CTRL);
    await waitFor(`!!document.querySelector('.sunday-quick-pick input')`, 5000);
    await page.send('Input.insertText', { text: 'libonly' });
    const pick = `((document.querySelector('.sunday-quick-pick [data-pick-id]') || {}).textContent || '')`;
    const picked = await waitFor(`(${pick}).startsWith('lib-only.txt') && (${pick}).includes(${JSON.stringify(name2)})`, 8000);
    record('Ctrl+P lists files of every workspace folder, with the folder name', picked, String(await evaluate(pick)));
    await key('Escape', 'Escape', 27);
    rmSync(join(ws, 'ws-needle.txt'), { force: true });

    // Source Control: one section per repository, each with its name and
    // branch; staging a file in the second folder runs git there.
    {
      writeFileSync(join(ws2, 'lib-only.txt'), 'only in the second folder\nchanged for source control\n');
      await clickRail('Source Control');
      const repoSel = (n) => `.sunday-sc-repo[data-repo=${JSON.stringify(JSON.stringify(n)).slice(1, -1)}]`;
      const repoText = (n) => `((document.querySelector('${repoSel(n)}') || {}).textContent || '')`;
      const headerOf = (n) => `((document.querySelector('${repoSel(n)} .sunday-sc-repo-header') || {}).textContent || '')`;
      const sections = await waitFor(`document.querySelectorAll('.sunday-sc-repo').length === 2
        && (${headerOf(name1)}).includes('main') && (${headerOf(name2)}).includes('main')
        && (${repoText(name2)}).includes('lib-only.txt') && !(${repoText(name1)}).includes('lib-only.txt')
        && !((document.querySelector('.sunday-sc-root .sunday-sidebar-header .title') || {}).textContent || '').includes('—')`, 10000);
      await snap('workspace-scm');
      record(
        'Source Control shows each repository of the workspace in its own section, with its name and branch',
        sections,
        JSON.stringify({ repos: await evaluate(`[...document.querySelectorAll('.sunday-sc-repo')].map((r) => r.dataset.repo)`), second: String(await evaluate(repoText(name2))).slice(0, 160) }),
      );
      const staged = await evaluate(`(() => { const row = [...document.querySelectorAll('${repoSel(name2)} .sunday-sc-row')].find((r) => r.title === 'lib-only.txt');
        const b = row && [...row.querySelectorAll('.sunday-sc-mini')].find((x) => x.title === 'Stage'); if (!b) return false; b.click(); return true; })()`);
      const shown = await waitFor(`(() => { const g = [...document.querySelectorAll('${repoSel(name2)} .sunday-sc-group')].find((x) => (x.textContent || '').startsWith('STAGED'));
        return !!g && (g.textContent || '').includes('lib-only.txt'); })()`, 8000);
      const cached = git2('diff', '--cached', '--name-only').trim();
      const header1 = `document.querySelector('${repoSel(name1)} .sunday-sc-repo-header')`;
      await evaluate(`${header1}?.click()`);
      const folded = await waitFor(`${header1}?.getAttribute('aria-expanded') === 'false' && !document.querySelector('${repoSel(name1)} .sunday-sc-row')
        && !!document.querySelector('${repoSel(name2)} .sunday-sc-row')`, 3000);
      await snap('workspace-scm-folded');
      await evaluate(`${header1}?.click()`);
      const unfolded = await waitFor(`${header1}?.getAttribute('aria-expanded') === 'true' && !!document.querySelector('${repoSel(name1)} .sunday-sc-row')`, 3000);
      record("A repository's section folds away and back with a click on its name", folded && unfolded, JSON.stringify({ folded, unfolded }));
      const errorShown = String(await evaluate(`(document.querySelector('.sunday-sc-error') || {}).textContent || ''`));
      record('Staging a file in the second folder runs git in that repository', staged && shown && cached === 'lib-only.txt' && !errorShown, JSON.stringify({ staged, shown, cached, errorShown }));
      // A folder inside a repository: git status names the repository's top
      // folder, so Stage, Diff and Open use paths from there.
      const sub = await evaluate(`window.sunday.git.status(${JSON.stringify(join(ws, 'src'))})`);
      // A new file, so no open editor sees a change on disk.
      writeFileSync(join(ws, 'src', 'sub-status.txt'), 'seen from a subfolder\n');
      const sub2 = await evaluate(`window.sunday.git.status(${JSON.stringify(join(ws, 'src'))})`);
      rmSync(join(ws, 'src', 'sub-status.txt'), { force: true });
      const subOk = !!sub?.isRepo && !!sub.root && eqPath(resolve(sub.root), resolve(ws)) && (sub2?.unstaged ?? []).some((f) => f.path === 'src/sub-status.txt');
      record("git status from a folder inside a repository names the repository's top folder", subOk, JSON.stringify({ root: sub?.root, unstaged: (sub2?.unstaged ?? []).map((f) => f.path) }));
    }

    // Testing: each folder's tests under its own heading; a test in the
    // second folder runs there.
    if (!SMOKE && pytestOnPath()) {
      await clickRail('Testing');
      const folderSel = (n) => `.sunday-test-folder[data-folder=${JSON.stringify(JSON.stringify(n)).slice(1, -1)}]`;
      const caseIn = (n, t) => `document.querySelector('${folderSel(n)} .sunday-test-case[data-name="${t}"]')`;
      const listed = await waitFor(`document.querySelectorAll('.sunday-test-folder').length === 2 && !!${caseIn(name1, 'test_discount_on_purpose')} && !!${caseIn(name2, 'test_lib_runs_in_its_folder')}`, 30000);
      await snap('workspace-testing');
      record("Testing lists every workspace folder's tests under the folder's name", listed, JSON.stringify(await evaluate(`[...document.querySelectorAll('.sunday-test-folder')].map((f) => f.dataset.folder + ': ' + [...f.querySelectorAll('.sunday-test-case')].map((c) => c.dataset.name).join(','))`)));
      const ran = await evaluate(`(() => { const b = document.querySelector('${folderSel(name2)} .sunday-test-case[data-name="test_lib_runs_in_its_folder"] .sunday-test-run'); if (!b) return false; b.click(); return true; })()`);
      const passed = await waitFor(`(${caseIn(name2, 'test_lib_runs_in_its_folder')} || {}).dataset?.status === 'passed'`, 60000);
      record('Running a test of the second folder runs it in that folder (it passes only there)', ran && passed, String(await evaluate(`(${caseIn(name2, 'test_lib_runs_in_its_folder')} || {}).dataset?.status + ' ' + ((document.querySelector('.sunday-testing-problem') || {}).textContent || '')`)));
    }
    await clickRail('Explorer');

    await stubSave(wsFile);
    await fileMenu('Save Workspace As…');
    let saved = null;
    for (let i = 0; i < 40 && !saved; i++) { saved = readWs(); if (!saved) await sleep(150); }
    const savedPaths = (saved?.folders ?? []).map((x) => resolve(wsDir, x.path));
    const titled = await waitFor(`(${title}) === 'team (Workspace)'`, 5000);
    record(
      'Save Workspace As writes both folders, relative to the file, and titles the window by it',
      savedPaths.length === 2 && eqPath(savedPaths[0], ws) && eqPath(savedPaths[1], ws2) && titled,
      JSON.stringify({ saved, titled: await evaluate(title) }),
    );

    // A team's settings in the file must survive Sunday changing its folders.
    if (saved) writeFileSync(wsFile, JSON.stringify({ ...saved, settings: { 'editor.tabSize': 3 } }, null, '\t'));
    // Right-click the second folder's root row, as a user would: the first
    // folder's files fill the Explorer, so scroll down to it first.
    const at = await evaluate(`(() => { const r = [...document.querySelectorAll('.sunday-tree-row.root')].find((e) => e.querySelector('.name')?.textContent === ${JSON.stringify(name2)});
      if (!r) return null; r.scrollIntoView({ block: 'center' }); const b = r.getBoundingClientRect(); const x = b.x + b.width / 2; const y = b.y + b.height / 2;
      const hit = document.elementFromPoint(x, y); return hit && r.contains(hit) ? { x, y } : null; })()`);
    if (!at) console.log('NOTE  workspace: the second root row is not under its own click point');
    if (at) for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'right', clickCount: 1 });
    const ctxItems = `[...document.querySelectorAll('.sunday-ctx button')].map((b) => (b.textContent || '').trim())`;
    const menuOk = await waitFor(`(() => { const m = ${ctxItems}; return m.includes('Remove Folder from Workspace') && !m.includes('Delete') && !m.includes('Rename'); })()`, 3000);
    await snap('workspace-root-menu');
    const menuSeen = await evaluate(ctxItems);
    await clickText('.sunday-ctx button', 'Remove Folder from Workspace');
    const one = await waitFor(`(() => { const n = ${rowNames}; return (${roots}).length === 0 && n.includes('README.md') && !n.includes('lib-only.txt'); })()`, 8000);
    let after = null;
    for (let i = 0; i < 40; i++) { const j = readWs(); if (j?.folders?.length === 1) { after = j; break; } await sleep(150); }
    record(
      'Remove Folder from Workspace (Explorer menu on a folder root, no Delete there) leaves one folder and updates the file, keeping its settings',
      menuOk && one && !!after && eqPath(resolve(wsDir, after.folders[0].path), ws) && after.settings?.['editor.tabSize'] === 3,
      JSON.stringify({ menuSeen, after, ...JSON.parse(await state()) }),
    );
    {
      const pyTold = await until(() => folderLines().includes(`[lsp] builtin:python workspace folders: ${name1} (sent to the server)`), 10000);
      const goRestarted = await until(() => { const s = fakeInits(); return s.length === initsBefore + 2 && JSON.stringify(s.at(-1).folders) === JSON.stringify([name1]); }, 20000);
      record(
        'Removing the folder reaches the language servers too: Pyright is told, the other server starts again with one folder',
        pyTold && goRestarted,
        JSON.stringify({ pyTold, goRestarted, lines: folderLines(), fake: fakeInits().slice(-2) }),
      );
    }

    // A file written by hand, as people share them.
    const rel = relative(wsDir, ws).split(sep).join('/');
    writeFileSync(wsFile, `{\n\t// shared with the team\n\t"folders": [\n\t\t{ "path": ${JSON.stringify(rel)} },\n\t\t{ "path": ${JSON.stringify(ws2)}, "name": "Library" },\n\t],\n}\n`);
    await stubOpen(wsFile);
    await fileMenu('Open Workspace from File…');
    const opened = await waitFor(`(() => { const r = ${roots}; return r.length === 2 && r[0] === ${JSON.stringify(name1)} && r[1] === 'Library'
      && (${title}) === 'team (Workspace)' && (${rowNames}).includes('lib-only.txt'); })()`, 10000);
    const remembered = await evaluate(`localStorage.getItem('sunday.lastWorkspace') || ''`);
    await snap('workspace-opened-from-file');
    record(
      'Open Workspace from File opens its folders with their names, and is remembered for the next start',
      // The two folders: a value left from an earlier step names the file too.
      opened && remembered.includes('team.code-workspace') && (JSON.parse(remembered || '{}').folders || []).length === 2,
      JSON.stringify({ remembered, ...JSON.parse(await state()) }),
    );

    await stubOpen(ws);
    await fileMenu('Open Folder…');
    const single = await waitFor(`(${roots}).length === 0 && (${title}) === ${JSON.stringify(name1)} && localStorage.getItem('sunday.lastWorkspace') === null`, 8000);
    record('Open Folder afterwards is one folder again and forgets the workspace', single, await state());
  }

  // 12e. Jupyter notebooks, driven like a user: an .ipynb opens as cells
  // (Markdown rendered, saved outputs shown); Run All runs the code cells in
  // order in the notebook's own Python (from PATH, no Jupyter); a new cell
  // runs with Shift+Enter; an error shows only the cell's lines; saving
  // writes cells and outputs back as Jupyter does and keeps what Sunday does
  // not use; Restart clears the variables; Stop ends a running cell; Open as
  // Text shows the JSON and Open as Notebook comes back.
  {
    const nbFile = join(ws, 'analysis.ipynb');
    const nbView = `document.querySelector('.nb-view[data-notebook$="analysis.ipynb"]')`;
    const cellSel = (id) => `.nb-view[data-notebook$="analysis.ipynb"] .nb-cell[data-cell-id="${id}"]`;
    const cellText = (id, part) => `((document.querySelector(${JSON.stringify(cellSel(id) + ' ' + part)}) || {}).textContent || '')`;
    const nbState = async () => evaluate(`JSON.stringify((() => { const v = ${nbView}; if (!v) return { view: false };
      return { shown: getComputedStyle(v).display !== 'none', kernel: (v.querySelector('.nb-kernel') || {}).textContent,
        notice: (v.querySelector('.nb-notice') || {}).textContent || null,
        cells: [...v.querySelectorAll('.nb-cell')].map((c) => ({ id: c.dataset.cellId, kind: c.dataset.cellKind,
          count: (c.querySelector('.nb-count') || {}).textContent, out: (c.querySelector('.nb-outputs') || {}).textContent?.slice(0, 120) })) }; })())`);
    const textItems = `[...document.querySelectorAll('.sunday-statusbar .sb-item')].some((e) => /^Ln \\d/.test((e.textContent || '').trim()) || (e.textContent || '').trim() === 'JSON')`;
    // A real mouse click, and only on a button the user can see: el.click() would also press a hidden one.
    const nbButton = async (label) => {
      const seen = await evaluate(`(() => { document.querySelectorAll('[data-fc-target]').forEach((e) => e.removeAttribute('data-fc-target'));
        const el = [...document.querySelectorAll('.nb-view[data-notebook$="analysis.ipynb"] .nb-toolbar .nb-btn')]
          .find((e) => (e.textContent || '').trim().includes(${JSON.stringify(label)}));
        if (!el) return false; const r = el.getBoundingClientRect();
        const hit = r.width > 0 && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        if (!hit || !(hit === el || el.contains(hit))) return false;
        el.setAttribute('data-fc-target', '1'); return true; })()`);
      if (!seen) console.log(`NOTE  notebook button ${label} is not on screen`);
      return seen && clickAt('[data-fc-target="1"]');
    };

    await key('p', 'KeyP', 80, CTRL);
    await waitFor(`!!document.querySelector('.sunday-quick-pick input')`, 5000);
    await page.send('Input.insertText', { text: 'analysisipynb' });
    await waitFor(`(document.querySelector('.sunday-quick-pick [data-pick-id]') || {}).textContent?.startsWith('analysis.ipynb')`, 8000);
    await key('Enter', 'Enter', 13, 0, '\r');
    const asCells = await waitFor(`(() => { const v = ${nbView}; if (!v || getComputedStyle(v).display === 'none') return false;
      const md = v.querySelector('.nb-cell[data-cell-kind="markdown"] .sunday-md h1');
      const editors = v.querySelectorAll('.nb-cell[data-cell-kind="code"] .nb-editor .monaco-editor').length;
      const host = document.querySelector('.sunday-editor-host .monaco-host');
      return !!md && md.textContent.includes('Sales analysis') && editors === 2
        && ${cellText('code0001', '.nb-out-text')}.includes('saved output line') && ${cellText('code0001', '.nb-count')} === '[3]'
        && getComputedStyle(host).display === 'none' && !(${textItems}); })()`, 15000);
    await snap('notebook-opened');
    record('A notebook opens as cells: Markdown rendered, code in editors, saved outputs under their cell, no text cursor in the status bar', asCells, await nbState());

    let pythonHere = false;
    for (const exe of process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python']) {
      try { execFileSync(exe, ['--version'], { stdio: 'ignore', timeout: 15000, env }); pythonHere = true; break; } catch { /* next */ }
    }
    if (!pythonHere) {
      console.log('NOTE  no Python on PATH: the notebook run checks are skipped');
    } else {
      await nbButton('Run All');
      const ranAll = await waitFor(`${cellText('code0002', '.nb-outputs')}.trim() === '42' && ${cellText('code0002', '.nb-count')} === '[2]'
        && ${cellText('code0001', '.nb-out-text')}.includes('saved output line') && ${cellText('code0001', '.nb-count')} === '[1]'
        && /Python \\d+\\.\\d+/.test((${nbView}.querySelector('.nb-kernel') || {}).textContent || '')`, 60000);
      record("Run All runs the code cells in order in the notebook's Python, and a cell sees the names an earlier one made", ranAll, await nbState());

      // A new cell from the toolbar takes the keyboard; Shift+Enter runs it
      // and, at the end of the notebook, adds the next cell.
      const before = await evaluate(`${nbView}.querySelectorAll('.nb-cell').length`);
      await nbButton('Code');
      await waitFor(`${nbView}.querySelectorAll('.nb-cell').length === ${before + 1}`, 5000);
      const newId = await evaluate(`[...${nbView}.querySelectorAll('.nb-cell')].at(-1).dataset.cellId`);
      await waitFor(`document.activeElement?.closest('.nb-cell')?.dataset.cellId === ${JSON.stringify(newId)}`, 5000);
      await page.send('Input.insertText', { text: 'print("from the new cell", total, "नमस्ते ✓")' });
      await key('Enter', 'Enter', 13, 8, '\r');
      const ranNew = await waitFor(`${cellText(newId, '.nb-out-text')}.includes('from the new cell 40 नमस्ते ✓')
        && ${nbView}.querySelectorAll('.nb-cell').length === ${before + 2}
        && document.activeElement?.closest('.nb-cell') === [...${nbView}.querySelectorAll('.nb-cell')].at(-1)`, 30000);
      record('A new cell typed in runs with Shift+Enter, and the next cell is ready to type in', ranNew, await nbState());

      // An error: the cell's own lines, nothing of Sunday's kernel.
      const lastId = await evaluate(`[...${nbView}.querySelectorAll('.nb-cell')].at(-1).dataset.cellId`);
      // Typed line by line: Enter indents after "def f():", Shift+Tab takes it back.
      await page.send('Input.insertText', { text: 'def f():' });
      await key('Enter', 'Enter', 13, 0, '\r');
      await page.send('Input.insertText', { text: 'return 1 / 0' });
      await key('Enter', 'Enter', 13, 0, '\r');
      await key('Tab', 'Tab', 9, 8);
      await key('Tab', 'Tab', 9, 8);
      await page.send('Input.insertText', { text: 'f()' });
      await key('Enter', 'Enter', 13, CTRL, '\r');
      const errShown = await waitFor(`(() => { const t = ${cellText(lastId, '.nb-out-error')};
        return t.includes('ZeroDivisionError') && t.includes('in f') && !t.includes('sunday_kernel') && !t.includes('SUNDAY-KERNEL'); })()`, 30000);
      await snap('notebook-ran');
      record("An error shows the cell's own traceback, and Ctrl+Enter keeps the keyboard in the cell", errShown
        && (await evaluate(`document.activeElement?.closest('.nb-cell')?.dataset.cellId === ${JSON.stringify(lastId)}`)), await nbState());
    }

    // Save: cells and outputs as Jupyter writes them; what Sunday does not use is kept.
    await key('s', 'KeyS', 83, CTRL);
    const savedClean = await waitFor(`[...document.querySelectorAll('.sunday-tab')].some((t) => (t.textContent || '').includes('analysis.ipynb') && !t.querySelector('.dirty-dot'))`, 8000);
    let saved = null;
    try { saved = JSON.parse(readFileSync(nbFile, 'utf8')); } catch { /* checked below */ }
    const rawText = readFileSync(nbFile, 'utf8');
    const c2 = saved?.cells?.find((c) => c.id === 'code0002');
    const savedOk = !!saved && saved.metadata?.fc_custom === 'kept' && saved.nbformat === 4 && saved.nbformat_minor === 5
      && JSON.stringify(saved.cells.find((c) => c.id === 'code0001')?.metadata) === JSON.stringify({ tags: ['keep-me'] })
      && rawText.endsWith('}\n') && rawText.startsWith('{\n "cells": [')
      && (!pythonHere || (JSON.stringify(c2?.outputs?.[0]?.data?.['text/plain']) === JSON.stringify(['42']) && c2?.execution_count === 2
        && saved.cells.some((c) => (c.source || []).join('').includes('from the new cell')
          && JSON.stringify(c.outputs?.[0]?.text) === JSON.stringify(['from the new cell 40 नमस्ते ✓\n']))));
    record('Saving writes the cells and their outputs back as Jupyter does, keeping metadata Sunday does not use', savedClean && savedOk,
      JSON.stringify({ savedClean, head: rawText.slice(0, 60), code0002: c2, meta: saved?.metadata }));

    if (pythonHere) {
      // Restart: every variable goes; the next run counts from 1 again.
      await nbButton('Restart');
      await waitFor(`/Idle/.test((${nbView}.querySelector('.nb-kernel') || {}).textContent || '')`, 30000);
      await clickAt(cellSel('code0002') + ' .nb-run');
      const cleared = await waitFor(`${cellText('code0002', '.nb-out-error')}.includes("NameError") && ${cellText('code0002', '.nb-out-error')}.includes("'total'")
        && ${cellText('code0002', '.nb-count')} === '[1]'`, 30000);
      record('Restart clears every variable: a cell using an earlier name now fails, counting from 1', cleared, await nbState());

      // Stop: a long cell ends; on Windows Python is restarted, and the notebook says so.
      const lastId = await evaluate(`[...${nbView}.querySelectorAll('.nb-cell')].at(-1).dataset.cellId`);
      await clickAt(cellSel(lastId) + ' .nb-editor .view-lines');
      await key('a', 'KeyA', 65, CTRL);
      await page.send('Input.insertText', { text: 'import time\ntime.sleep(60)' });
      await key('Enter', 'Enter', 13, CTRL, '\r');
      const running = await waitFor(`${cellText(lastId, '.nb-count')} === '[*]'`, 10000);
      await sleep(1500);
      const t0 = Date.now();
      await nbButton('Stop');
      const stopped = await waitFor(`${cellText(lastId, '.nb-count')} !== '[*]' && !(${nbView}.querySelector('.nb-toolbar') || {}).textContent?.includes('Stop')`, 15000);
      const said = process.platform === 'win32'
        ? await waitFor(`((${nbView}.querySelector('.nb-notice') || {}).textContent || '').includes('stopping a cell stops Python')`, 5000)
        : await waitFor(`${cellText(lastId, '.nb-out-error')}.includes('KeyboardInterrupt')`, 5000);
      record('Stop ends a running cell (on Windows by restarting Python, which the notebook says)', running && stopped && said,
        JSON.stringify({ running, stopped, said, ms: Date.now() - t0, state: JSON.parse(await nbState()) }));
      await key('s', 'KeyS', 83, CTRL);
      await waitFor(`[...document.querySelectorAll('.sunday-tab')].some((t) => (t.textContent || '').includes('analysis.ipynb') && !t.querySelector('.dirty-dot'))`, 8000);
    }

    // A Markdown cell: double-click edits it, Escape shows it rendered again.
    await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(cellSel('md000001') + ' .nb-markdown')});
      el?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); return !!el; })()`);
    const mdEditing = await waitFor(`!!document.querySelector(${JSON.stringify(cellSel('md000001') + ' .nb-editor .monaco-editor')}) && document.activeElement?.closest('.nb-cell')?.dataset.cellId === 'md000001'`, 5000);
    await key('End', 'End', 35, CTRL);
    await page.send('Input.insertText', { text: '\n\nUpdated *here*.' });
    await key('Escape', 'Escape', 27);
    const mdRendered = await waitFor(`!document.querySelector(${JSON.stringify(cellSel('md000001') + ' .nb-editor')}) && ${cellText('md000001', '.sunday-md')}.includes('Updated here.')
      && !!document.querySelector(${JSON.stringify(cellSel('md000001') + ' .sunday-md em')})`, 5000);
    record('A Markdown cell edits on double-click and shows rendered again with Escape', mdEditing && mdRendered, await nbState());

    // Open as Text shows the JSON in the editor; Open as Notebook brings the cells back.
    await nbButton('Open as Text');
    const asText = await waitFor(`getComputedStyle(${nbView}).display === 'none' && getComputedStyle(document.querySelector('.sunday-editor-host .monaco-host')).display !== 'none'
      && [...document.querySelectorAll('.sunday-editor-host .monaco-host .view-line')].some((l) => (l.textContent || '').includes('"cell_type"')) && ${textItems}`, 8000);
    await clickText('.sunday-tabbar button', 'Open as Notebook');
    const back = await waitFor(`getComputedStyle(${nbView}).display !== 'none' && getComputedStyle(document.querySelector('.sunday-editor-host .monaco-host')).display === 'none'`, 5000);
    record("Open as Text shows the notebook's JSON, and Open as Notebook shows the cells again", asText && back, await nbState());

    // Leave it saved and closed: the closing checks below answer only their own questions.
    await key('s', 'KeyS', 83, CTRL);
    await waitFor(`[...document.querySelectorAll('.sunday-tab')].some((t) => (t.textContent || '').includes('analysis.ipynb') && !t.querySelector('.dirty-dot'))`, 8000);
    await key('w', 'KeyW', 87, CTRL);
    await waitFor(`![...document.querySelectorAll('.sunday-tab')].some((t) => (t.textContent || '').includes('analysis.ipynb'))`, 5000);
  }

  // 12f. Extensions without running their code, driven like a user: the
  // fixture extension's language opens .fcn files (status bar name, Ctrl+/
  // with its comment), its TextMate grammar colours them, its snippet
  // completes, its colour theme is listed, applied and colours the grammar's
  // tokens; the Extensions view says what it adds and that its code does not
  // run, and counts the file outside its folder that was refused; turning it
  // off takes the language away. Also: a Dockerfile opens as Dockerfile.
  {
    const extId = 'fc.fixture-lang';
    const themeId = `ext:${extId}/Fixture Night`;
    const mainLine = (text) => `[...document.querySelectorAll('.sunday-editor-host .monaco-editor .view-line')].find((l) => (l.textContent || '').replace(/\\u00a0/g, ' ').includes(${JSON.stringify(text)}))`;
    const langItem = `((document.querySelector('.sunday-statusbar .sb-lang') || {}).textContent || '').trim()`;
    const openByName = async (query, name) => {
      await key('p', 'KeyP', 80, CTRL);
      await waitFor(`!!document.querySelector('.sunday-quick-pick input')`, 5000);
      await page.send('Input.insertText', { text: query });
      const found = await waitFor(`(document.querySelector('.sunday-quick-pick [data-pick-id]') || {}).textContent?.startsWith(${JSON.stringify(name)})`, 8000);
      await key('Enter', 'Enter', 13, 0, '\r');
      return found;
    };
    // wordPoint, but only in the main editor: notebook cells are editors too.
    const clickWordIn = async (lineText, word) => {
      const p = await evaluate(`(() => { const line = ${mainLine(lineText)}; if (!line) return null;
        const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) { const i = n.textContent.indexOf(${JSON.stringify(word)}); if (i < 0) continue;
          const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + ${word.length}); const b = r.getBoundingClientRect();
          return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }
        return null; })()`);
      if (!p) return false;
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
      }
      return true;
    };
    // The colour of the token holding each word, on one line of the main editor.
    const colours = async (lineText, words) => JSON.parse(await evaluate(`JSON.stringify((() => { const line = ${mainLine(lineText)}; if (!line) return null;
      const out = {}; for (const w of ${JSON.stringify(words)}) { const span = [...line.querySelectorAll('span span')].find((s) => (s.textContent || '').replace(/\\u00a0/g, ' ').includes(w));
        out[w] = span ? getComputedStyle(span).color : null; } return out; })())`));
    const lineTexts = () => evaluate(`[...document.querySelectorAll('.sunday-editor-host .monaco-editor .view-line')].map((l) => (l.textContent || '').replace(/\\u00a0/g, ' ')).join(' / ')`);

    await openByName('hellofcn', 'hello.fcn');
    const opened = await waitFor(`!!(${mainLine('proc greet()')}) && ${langItem} === 'Fixture Nim'`, 15000);
    record('a language from an extension opens its files: the status bar names it', opened, `status bar: ${await evaluate(langItem)}`);

    const tokenOk = await waitFor(`(() => { const line = ${mainLine('proc greet()')}; if (!line) return false;
      const c = (w) => { const s = [...line.querySelectorAll('span span')].find((x) => (x.textContent || '').replace(/\\u00a0/g, ' ').includes(w)); return s ? getComputedStyle(s).color : null; };
      const k = c('proc'), s = c('"hi"'), m = c('# done'), plain = c('greet');
      return !!k && !!s && !!m && !!plain && new Set([k, s, m, plain]).size === 4; })()`, 15000);
    await snap('extension-language');
    record("the extension's TextMate grammar colours keywords, strings and comments", tokenOk, JSON.stringify(await colours('proc greet()', ['proc', 'greet', '"hi"', '# done'])));

    await clickWordIn('fcvalue = 1', 'fcvalue');
    await key('/', 'Slash', 191, CTRL);
    const commented = await waitFor(`!!(${mainLine('# fcvalue = 1')})`, 5000);
    record("Ctrl+/ comments a line with the extension's comment setting", commented, await lineTexts());
    await key('z', 'KeyZ', 90, CTRL);
    await waitFor(`!(${mainLine('# fcvalue = 1')})`, 3000);

    await clickWordIn('fcvalue = 1', '1');
    await key('End', 'End', 35);
    await key('Enter', 'Enter', 13, 0, '\r');
    await page.send('Input.insertText', { text: 'fcpr' });
    await key(' ', 'Space', 32, CTRL);
    const offered = await waitFor(`${SUGGEST_ROWS}.some((r) => /fcproc/.test(r.textContent || ''))`, 8000);
    const leakOffered = await evaluate(`${SUGGEST_ROWS}.some((r) => /fcleak/.test(r.textContent || ''))`);
    if (offered) await key('Enter', 'Enter', 13, 0, '\r');
    const inserted = offered && (await waitFor(`!!(${mainLine('proc name() =')})`, 5000));
    record('a snippet from the extension completes and inserts its body', inserted && !leakOffered, `offered: ${offered}, leaked snippet offered: ${leakOffered}; ${await lineTexts()}`);
    await key('Escape', 'Escape', 27);
    await key('s', 'KeyS', 83, CTRL);

    // The colour theme: listed with its extension's name, applied with Enter.
    const settingsPath = join(home, '.sunday-ide', 'settings.json');
    const savedThemeNow = () => (existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')).theme : undefined);
    const themeBefore = await evaluate('document.documentElement.dataset.theme');
    const pickTheme = async (id) => {
      await clickAt('.sunday-editor-host .monaco-editor .view-lines');
      await key('k', 'KeyK', 75, CTRL);
      await key('t', 'KeyT', 84, CTRL);
      if (!(await waitFor(`!!document.querySelector('[data-theme-option="${id}"]')`, 5000))) return false;
      await waitFor(`!!document.activeElement?.closest('[aria-label="Themes"]')`, 3000);
      for (let i = 0; i < 16 && (await evaluate(`document.querySelector('[data-theme-option][aria-selected="true"]')?.dataset.themeOption`)) !== id; i++) {
        await key('ArrowDown', 'ArrowDown', 40);
        await sleep(120);
      }
      await key('Enter', 'Enter', 13, 0, '\r');
      return waitFor(`document.documentElement.dataset.theme === ${JSON.stringify(id)} && !document.querySelector('[data-theme-option]')`, 5000);
    };
    await clickAt('.sunday-editor-host .monaco-editor .view-lines');
    await key('k', 'KeyK', 75, CTRL);
    await key('t', 'KeyT', 84, CTRL);
    const listed = await waitFor(`/Fixture Lang/.test((document.querySelector('[data-theme-option="${themeId}"]') || {}).textContent || '')`, 5000);
    await key('Escape', 'Escape', 27);
    await waitFor(`!document.querySelector('[data-theme-option]')`, 3000);
    const applied = listed && (await pickTheme(themeId));
    // Monaco colours the open file again for the new theme's colour map in the
    // background, so the keyword turns pink a moment after the theme is chosen:
    // wait for it (up to 6 s) rather than a fixed pause, which a busy PC outlasts.
    const keywordPink = 'rgb(255, 95, 135)';
    const waitedFrom = Date.now();
    let keywordNow = (await colours('proc greet()', ['proc']))?.proc ?? null;
    for (let i = 0; i < 40 && keywordNow !== keywordPink; i++) {
      await sleep(150);
      keywordNow = (await colours('proc greet()', ['proc']))?.proc ?? null;
    }
    if (Date.now() - waitedFrom > 1000) console.log(`NOTE  extension theme: the keyword took ${Date.now() - waitedFrom} ms to take its colour (${keywordNow})`);
    const looks = {
      editor: await evaluate(`(() => { const el = document.querySelector('.sunday-editor-host .monaco-editor .monaco-editor-background'); return el ? getComputedStyle(el).backgroundColor : null; })()`),
      keyword: keywordNow,
      saved: savedThemeNow(),
    };
    await snap('extension-theme');
    record(
      "an extension's colour theme is listed, applied to the editor and its token colours, and saved",
      applied && looks.editor === 'rgb(18, 52, 86)' && looks.keyword === keywordPink && looks.saved === themeId,
      JSON.stringify({ listed, applied, ...looks }),
    );
    if (themeBefore) await pickTheme(themeBefore);

    // The Extensions view says what Sunday uses from it.
    await clickAt('.sunday-rail-btn[title="Extensions"]');
    await waitFor(`!!document.querySelector('[data-ext-section="installed"]')`, 5000);
    const cardSel = `[data-ext-use="${extId}"]`;
    const card = (await waitFor(`!!document.querySelector('${cardSel} .sunday-ext-problems')`, 8000))
      ? JSON.parse(await evaluate(`JSON.stringify((() => { const c = document.querySelector('${cardSel}');
          return { adds: c.querySelector('.sunday-ext-adds')?.textContent, note: c.querySelector('.sunday-ext-usenote')?.textContent,
            problems: c.querySelector('.sunday-ext-problems')?.textContent, why: c.querySelector('.sunday-ext-problems')?.title }; })())`))
      : null;
    await snap('extension-card');
    record(
      'the Extensions view says what an extension adds, that its code does not run, and which file was refused',
      !!card && card.adds === 'Adds 1 colour theme · 2 snippets · 1 language · syntax colours' && card.note === 'Its own code does not run in Sunday.' &&
        card.problems === '1 file could not be used' && /outside the extension's folder/.test(card.why || ''),
      JSON.stringify(card),
    );

    // Laid out as VS Code's view: INSTALLED and POPULAR sections; a row has the
    // extension's icon (from its own folder), name, publisher and its actions.
    // POPULAR lists Open VSX's most downloaded with icon, publisher and
    // downloads, or says Open VSX could not be reached.
    const popularLoaded = await waitFor(`(() => { const p = document.querySelector('[data-ext-section="popular"]');
      return !!p && (p.querySelectorAll('.sunday-ext-card').length > 0 || /could not be reached/.test(p.textContent || '')); })()`, 20000);
    // The first popular row's own icon (a slow download is asked for again, iconRetry.ts).
    await waitFor(`(() => { const first = document.querySelector('[data-ext-section="popular"] .sunday-ext-card');
      return !first || !!first.querySelector('img.sunday-ext-icon[src^="data:image/"]'); })()`, 45000);
    const layout = await evaluate(`(() => {
      const sections = [...document.querySelectorAll('[data-ext-section]')].map((x) => x.dataset.extSection + ':' + (x.querySelector('.sunday-ext-section-title') || {}).textContent);
      const row = document.querySelector('[data-ext-section="installed"] [data-ext-id="${extId}"]');
      const img = row && row.querySelector('img.sunday-ext-icon');
      const pop = [...document.querySelectorAll('[data-ext-section="popular"] .sunday-ext-card')];
      const first = pop[0];
      return {
        sections,
        icon: img ? img.getAttribute('src').slice(0, 22) : null,
        publisher: row && (row.querySelector('.sunday-ext-publisher-name') || {}).textContent,
        actions: row ? [...row.querySelectorAll('.sunday-ext-actions button')].map((b) => b.getAttribute('role') || b.textContent) : [],
        popular: pop.length,
        unreachable: /could not be reached/.test((document.querySelector('[data-ext-section="popular"]') || {}).textContent || ''),
        firstPopular: first ? { name: (first.querySelector('.sunday-ext-name') || {}).textContent, publisher: (first.querySelector('.sunday-ext-publisher-name') || {}).textContent,
          downloads: (first.querySelector('.sunday-ext-stat') || {}).textContent, icon: !!first.querySelector('img.sunday-ext-icon[src^="data:image/"]'),
          install: [...first.querySelectorAll('.sunday-ext-actions button, .sunday-ext-installed')].map((b) => b.textContent) } : null,
        cut: [...document.querySelectorAll('.sunday-ext-card')].some((c) => c.scrollWidth > c.clientWidth + 1),
      }; })()`);
    await snap('extensions-view');
    const popularOk = layout.unreachable || (layout.popular > 0 && !!layout.firstPopular?.name && !!layout.firstPopular.publisher &&
      /\d/.test(layout.firstPopular.downloads || '') && layout.firstPopular.icon && layout.firstPopular.install.length === 1);
    record(
      "the Extensions view is laid out like VS Code's: sections, each row with its icon, name, publisher and actions, and Open VSX's popular extensions",
      popularLoaded && layout.sections.join('|') === 'installed:INSTALLED|popular:POPULAR' && layout.icon === 'data:image/png;base64,' &&
        layout.publisher === 'fc' && JSON.stringify(layout.actions) === JSON.stringify(['switch', 'Uninstall']) && popularOk && !layout.cut,
      JSON.stringify(layout),
    );

    // Turned off: its language goes away from the open file, which had it.
    // The card's switch shows on, then off (the switch, not only aria-checked).
    const switchState = `(() => { const c = [...document.querySelectorAll('.sunday-ext-card')].find((x) => x.querySelector('.sunday-ext-name')?.title === '${extId}');
      const t = c?.querySelector('.sunday-toggle'); return t ? (t.classList.contains('on') ? 'on' : 'off') + '/' + t.getAttribute('aria-checked') : 'none'; })()`;
    const hadLanguage = (await evaluate(langItem)) === 'Fixture Nim';
    const switchBefore = await evaluate(switchState);
    const toggled = await clickAt(`.sunday-ext-card:has(${cardSel}) .sunday-toggle`);
    const off = toggled && (await waitFor(`!document.querySelector('${cardSel}') && ${langItem} === 'Plain Text' && ${switchState} === 'off/false'`, 10000));
    const switchAfter = await evaluate(switchState);
    record('turning an extension off takes its language away from open files', hadLanguage && switchBefore === 'on/true' && off,
      `before: ${hadLanguage ? 'Fixture Nim' : 'not Fixture Nim'}, switch ${switchBefore} -> ${switchAfter}, toggled: ${toggled}, status bar: ${await evaluate(langItem)}`);

    await openByName('Dockerfile', 'Dockerfile');
    const docker = await waitFor(`!!(${mainLine('FROM node:20')}) && ${langItem} === 'Dockerfile'`, 10000);
    record('a Dockerfile opened from a folder opens as Dockerfile', docker, `status bar: ${await evaluate(langItem)}`);
    await clickAt('.sunday-rail-btn[title="Explorer"]');
  }

  // 11–12 need the app; the last check closes it: "Save" saves and quits.
  {
    // The harness's inspector link to the main process would hold the app
    // open ("Waiting for the debugger to disconnect"): drop it first.
    main.close();
    void evaluate('window.sunday.window.close()').catch(() => undefined);
    let exited = false;
    for (let i = 0; i < 40 && !exited; i++) { await sleep(250); exited = app.exitCode !== null; }
    const disk = readFileSync(join(ws, 'saved-as.txt'), 'utf8');
    record('closing with "Save" writes the unsaved file and then quits', exited && disk.includes('unsaved-at-close'), JSON.stringify({ exited, disk: disk.slice(-60) }));
  }

  }

  // 13. No renderer errors during the whole run
  record('no console errors or uncaught exceptions', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

  exitCode = results.every((r) => r.pass) ? 0 : 1;
} catch (e) {
  record('harness', false, String(e?.message ?? e));
} finally {
  page?.close();
  main?.close();
  if (process.platform === 'win32' && app.pid) {
    try {
      execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* already gone */
    }
  } else {
    app.kill('SIGTERM');
  }
  await sleep(800);
  if (!KEEP) {
    for (const d of [ws, home, ...extraTemp]) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        /* a lingering child may still hold a file; harmless */
      }
    }
  } else {
    console.log(`kept: workspace ${ws}, home ${home}`);
  }
  if (lspWarnings.length) console.log(`\n--- language-server log ---\n${lspWarnings.join('\n')}`);
  if (results.some((r) => !r.pass)) console.log(`\n--- app output (last 4 KB) ---\n${appLog}`);
  const passed = results.filter((r) => r.pass).length;
  // A screenshot asked of a window that has since closed never answers.
  await Promise.race([Promise.all(shots), sleep(10000)]);
  console.log(`\n${passed}/${results.length} checks passed`);
  process.exit(exitCode);
}
