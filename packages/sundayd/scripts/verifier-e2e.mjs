#!/usr/bin/env node
/**
 * End-to-end check of "the verifier runs the project's tests" against the
 * REAL Sunday daemon process, started the way the IDE starts it (stdio
 * JSON-RPC, boot token in the environment), with:
 *  - a real git repo holding a tiny Node project (`npm test` = node test.js),
 *  - the real PolicyGate (run_terminal approved through policy/approve),
 *  - the real run_terminal tool (PowerShell on Windows),
 *  - a scripted model gateway on 127.0.0.1 (no real model, no keys).
 *
 * Usage (from packages/sundayd, after a build):
 *   dev:      pnpm run e2e:verifier          (= node scripts/verifier-e2e.mjs dist/cli.js)
 *   packaged: node scripts/verifier-e2e.mjs <win-unpacked>/resources/app.asar/dist-electron/sundayd.cjs <win-unpacked>/Sunday.exe
 * Exits 0 only when every check passes. Everything it creates lives in one
 * temp folder, removed at the end.
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const [entryArg, exeArg] = process.argv.slice(2);
if (!entryArg) throw new Error('usage: verifier-e2e.mjs <daemon-entry> [<electron-exe>]');
// The daemon starts in a temp folder, so relative paths must be resolved here.
const daemonEntry = path.resolve(entryArg);
const electronExe = exeArg ? path.resolve(exeArg) : undefined;

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sun-ve2e-'));
const home = path.join(base, 'home');
fs.mkdirSync(path.join(home, 'AppData', 'Roaming'), { recursive: true });
fs.mkdirSync(path.join(home, 'AppData', 'Local'), { recursive: true });

// ---- a real git repo with a passing test -------------------------------
const repo = path.join(base, 'calc');
fs.mkdirSync(repo);
const write = (rel, text) => fs.writeFileSync(path.join(repo, rel), text);
write('package.json', JSON.stringify({ name: 'calc', version: '1.0.0', private: true, scripts: { test: 'node test.js' } }, null, 2));
write('sum.js', 'module.exports = (a, b) => a + b;\n');
write('test.js', "const sum = require('./sum.js');\nif (sum(2, 2) !== 4) { console.error('FAIL sum(2, 2) gave ' + sum(2, 2)); process.exit(1); }\nconsole.log('PASS sum');\n");
const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' }).toString();
git('init', '-q', '-b', 'main');
git('-c', 'user.name=check', '-c', 'user.email=check@example.invalid', 'add', '.');
git('-c', 'user.name=check', '-c', 'user.email=check@example.invalid', 'commit', '-q', '-m', 'calc');

// ---- scripted model gateway --------------------------------------------
let featureChange = 'GOOD';
const requests = [];
const contentOf = (m) => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map((p) => p?.text ?? '').join('') : '');
const gateway = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    const url = (req.url || '').split('?')[0];
    if (url === '/health') return res.end('{"ok":true}');
    if (url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ object: 'list', data: [{ id: 'openrouter/free', object: 'model' }] }));
    }
    const body = JSON.parse(raw || '{}');
    const messages = body.messages ?? [];
    const system = contentOf(messages.find((m) => m.role === 'system'));
    const last = messages[messages.length - 1] ?? {};
    const kind = system.includes('SUNDAY Verification Agent') ? 'verifier' : system.includes('SUNDAY Feature Agent') ? 'feature' : 'other';
    requests.push({ kind, lastRole: last.role, prompt: contentOf(last).slice(0, 4000), change: featureChange });
    const reply = (msg, finish) => {
      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', ...msg }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: finish }] })}\n\n`);
        return res.end('data: [DONE]\n\n');
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: null, ...msg }, finish_reason: finish }] }));
    };
    if (kind === 'verifier') return reply({ content: JSON.stringify({ verdict: 'pass', evidence: 'read sum.js; the criterion holds' }) }, 'stop');
    if (kind === 'feature' && last.role === 'user') {
      const content = featureChange === 'GOOD' ? '// Adds two numbers.\nmodule.exports = (a, b) => a + b;\n' : 'module.exports = (a, b) => a - b;\n';
      return reply({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'sum.js', content }) } }] }, 'tool_calls');
    }
    return reply({ content: 'done' }, 'stop');
  });
});
await new Promise((r) => gateway.listen(0, '127.0.0.1', r));
const gatewayUrl = `http://127.0.0.1:${gateway.address().port}`;

// ---- the daemon, started like the IDE starts it -------------------------
const bootToken = 've2e-boot-token';
const env = { ...process.env };
for (const k of ['OPENROUTER_API_KEY', 'GEMINI_API_KEY', 'GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OLLAMA_BASE_URL', 'SUNDAY_GATEWAY_URL', 'SUNDAY_WORKSPACE_TRUSTED']) delete env[k];
Object.assign(env, {
  HOME: home,
  USERPROFILE: home,
  APPDATA: path.join(home, 'AppData', 'Roaming'),
  LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
  SUNDAY_API_URL: gatewayUrl,
  SUNDAY_API_TOKEN: 've2e-local-token',
  SUNDAY_DAEMON_BOOT_TOKEN: bootToken,
});
if (electronExe) env.ELECTRON_RUN_AS_NODE = '1';
const daemon = spawn(electronExe ?? process.execPath, [daemonEntry, '--sundayd-daemon'], { cwd: base, env, stdio: ['pipe', 'pipe', 'pipe'] });
let stderr = '';
daemon.stderr.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
const pending = new Map();
// A daemon that dies (bad path, crash) fails the waiting request at once.
daemon.on('exit', (code) => {
  for (const p of pending.values()) p.reject(new Error(`the daemon exited (code ${code})`));
  pending.clear();
});
const events = [];
let buf = '';
let nextId = 1;
daemon.stdout.on('data', (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
    } else if (msg.method === 'orchestrate/event') {
      events.push(msg.params);
    }
  }
});
const rpc = (method, params, timeoutMs = 240_000) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    const t = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, timeoutMs);
    pending.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
    daemon.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      ${detail}`}`);
};

async function mission(id, change) {
  featureChange = change;
  const fromEvent = events.length;
  const fromReq = requests.length;
  const result = await rpc('orchestrate/run', {
    goal: `calc mission ${id}`,
    workspaceRoot: repo,
    model: 'sunday:openrouter/free',
    plan: { units: [{ id, title: `tidy sum.js (${id})`, owns_paths: ['sum.js'], acceptance: ['sum(2, 2) is 4'], budget: 4 }] },
  });
  return {
    result,
    verifying: events.slice(fromEvent).filter((e) => e.phase === 'verifying').map((e) => e.detail ?? ''),
    reqs: requests.slice(fromReq),
  };
}

try {
  // 1. run_terminal not approved yet: the tests do not run, and say so.
  const a = await mission('noapproval', 'GOOD');
  check('without approval the unit still runs and merges', a.result?.units?.[0]?.status === 'merged', JSON.stringify(a.result));
  check('without approval the tests are reported as not run, with the policy reason', a.verifying.some((d) => d.includes('tests not run:') && d.includes('explicit user approval')), a.verifying.join(' | '));
  const aVer = a.reqs.find((r) => r.kind === 'verifier');
  check('the verifier is told the tests were NOT RUN', !!aVer && aVer.prompt.includes('Project tests: NOT RUN.'), aVer?.prompt.slice(0, 300));

  // 2. Approve run_terminal the way the IDE's approval card does.
  await rpc('policy/approve', { tool: 'run_terminal', bootToken }, 15_000);

  // 3. A good change: the tests run before and after, pass, and the verifier sees it.
  const b = await mission('good', 'GOOD');
  check('a good change merges', b.result?.units?.[0]?.status === 'merged', JSON.stringify(b.result));
  check('a good change: the event says `npm test` passed', b.verifying.some((d) => d.includes('tests: `npm test` passed')), b.verifying.join(' | '));
  const bVer = b.reqs.find((r) => r.kind === 'verifier');
  check('the verifier prompt carries the real before/after results', !!bVer && bVer.prompt.includes('- before the change: passed (exit code 0)') && bVer.prompt.includes('- after the change: passed (exit code 0)') && bVer.prompt.includes('PASS sum'), bVer?.prompt.slice(-600));

  // 4. A breaking change: tests passed before, fail after; the verifier model is never asked.
  const c = await mission('bad', 'BAD');
  check('a breaking change fails the unit', c.result?.units?.[0]?.status === 'failed', JSON.stringify(c.result));
  check('a breaking change: the event blames the change', c.verifying.some((d) => d.includes('failed after this change (they passed before it)')), c.verifying.join(' | '));
  check('a breaking change: the verifier model is never asked', c.reqs.filter((r) => r.kind === 'verifier').length === 0, `${c.reqs.filter((r) => r.kind === 'verifier').length} verifier requests`);
  const retry = c.reqs.filter((r) => r.kind === 'feature' && r.lastRole === 'user')[1];
  check('the retry gives the Feature Agent the failing output', !!retry && retry.prompt.includes('FAIL sum(2, 2) gave 0'), retry?.prompt.slice(0, 400));
  check('the main repo still has the good sum.js', fs.readFileSync(path.join(repo, 'sum.js'), 'utf8').includes('a + b'));
} catch (e) {
  check('mission run', false, `${e.message}\n      daemon stderr: ${stderr.slice(-800)}`);
} finally {
  const exited = new Promise((r) => daemon.once('exit', r));
  daemon.kill();
  await Promise.race([exited, new Promise((r) => setTimeout(r, 5_000))]);
  gateway.close();
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
const passed = results.filter(Boolean).length;
console.log(`${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
