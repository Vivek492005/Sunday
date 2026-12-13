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
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const IDE = join(dirname(fileURLToPath(import.meta.url)), '..');
const KEEP = process.argv.includes('--keep');
const TOKEN = 'FEATURECHECK_TOKEN_93a1';
const EDIT = 'edited-by-feature-check';
const RENDERER_PORT = 9339;
const MAIN_PORT = 9340;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const record = (name, pass, detail = '') => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

// ---------------------------------------------------------------- fixtures
const ws = mkdtempSync(join(tmpdir(), 'sunday-fc-ws-'));
const home = mkdtempSync(join(tmpdir(), 'sunday-fc-home-'));
mkdirSync(join(ws, 'src'));
writeFileSync(join(ws, 'src', 'app.ts'), `export const greeting = 'hello';\n// ${TOKEN}\n`);
writeFileSync(join(ws, 'README.md'), '# Feature check workspace\n');
writeFileSync(join(ws, 'CLAUDE.md'), '# Project rules\n\n- Prefer small functions.\n');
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

// ---------------------------------------------------------------- launch
// The electron package exports its binary path (Electron.app on macOS).
const pkgIdx = process.argv.indexOf('--packaged');
const packaged = pkgIdx > 0 ? process.argv[pkgIdx + 1] : null;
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
const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  APPDATA: join(home, 'AppData', 'Roaming'),
  LOCALAPPDATA: join(home, 'AppData', 'Local'),
  XDG_CONFIG_HOME: join(home, '.config'),
};
// Chromium crashes at startup (0x80000003) if these folders do not exist yet.
for (const d of [env.APPDATA, env.LOCALAPPDATA, env.XDG_CONFIG_HOME]) mkdirSync(d, { recursive: true });
// A packaged app carries its own code, so it takes no app-folder argument.
const appArgs = packaged
  ? [`--inspect=${MAIN_PORT}`, `--remote-debugging-port=${RENDERER_PORT}`]
  : [`--inspect=${MAIN_PORT}`, '.', `--remote-debugging-port=${RENDERER_PORT}`];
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

async function evaluate(expression) {
  const r = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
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
    if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 20) }; })()`);
  if (!box) return false;
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
  }
  return true;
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
  const mainTarget = await findTarget(MAIN_PORT, () => true);
  main = await connect(mainTarget.webSocketDebuggerUrl);
  const pageTarget = await findTarget(RENDERER_PORT, (t) => t.type === 'page');
  page = await connect(pageTarget.webSocketDebuggerUrl);
  page.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') consoleErrors.push(m.params.exceptionDetails?.exception?.description ?? 'exception');
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      consoleErrors.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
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

  // 1. App shell
  record('app shell renders', await waitFor(`!!document.querySelector('.sunday-app') && !!document.querySelector('.sunday-statusbar')`, 20000));

  // 2. Open folder (Explorer)
  await clickText('button', 'Open Folder');
  record(
    'open folder shows the workspace tree',
    await waitFor(`(() => { const t = [...document.querySelectorAll('.sunday-tree-row')].map((r) => r.textContent || '');
      return t.some((x) => x.includes('src')) && t.some((x) => x.includes('README.md')); })()`),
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

  // 9. Command palette opens, lists commands, closes
  await key('P', 'KeyP', 80, CTRL | 8);
  const paletteOpen = await waitFor(`document.querySelectorAll('.sunday-palette-item').length >= 5`);
  const paletteCount = await evaluate(`document.querySelectorAll('.sunday-palette-item').length`);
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

  // 10. Integrated terminal runs a command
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

  // 11. Importer finds CLAUDE.md and plans an AGENTS.md (dry run, nothing written)
  const imp = await evaluate(`(async () => { const d = await window.sunday.importer.detect(${JSON.stringify(ws)});
    const p = await window.sunday.importer.plan(${JSON.stringify(ws)});
    return { detected: d.some((x) => x.label === 'CLAUDE.md'), plansAgents: p.writes.some((w) => w.path.endsWith('AGENTS.md') && w.action === 'create') }; })()`);
  record('importer detects CLAUDE.md and plans AGENTS.md', imp?.detected && imp?.plansAgents && !existsSync(join(ws, 'AGENTS.md')));

  // 12. Safety policy: destructive command denied, harmless one not denied
  const pol = await evaluate(`(async () => { const p = window.sunday.policy;
    const bad = await p.evaluate('rm -rf /', ${JSON.stringify(ws)}); const ok = await p.evaluate('git status', ${JSON.stringify(ws)});
    return { bad: bad.decision, badTier: bad.tier, ok: ok.decision }; })()`);
  record('policy denies rm -rf / and allows git status', pol?.bad === 'deny' && pol?.ok !== 'deny', JSON.stringify(pol));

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
    for (const d of [ws, home]) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        /* a lingering child may still hold a file; harmless */
      }
    }
  } else {
    console.log(`kept: workspace ${ws}, home ${home}`);
  }
  if (results.some((r) => !r.pass)) console.log(`\n--- app output (last 4 KB) ---\n${appLog}`);
  const passed = results.filter((r) => r.pass).length;
  console.log(`\n${passed}/${results.length} checks passed`);
  process.exit(exitCode);
}
