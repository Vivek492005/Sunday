#!/usr/bin/env node
/**
 * Sunday Electron smoke test — runner.
 *
 *   node src/run.mjs --vsix <path/to/sunday-agent.vsix> [--vscode-version 1.140.0]
 *
 * Steps:
 *   1. Downloads VS Code (pinned version matching the extension's engines)
 *      via @vscode/test-electron.
 *   2. Installs the VSIX into the downloaded VS Code.
 *   3. Launches VS Code with a scratch workspace and runs `suite.mjs`
 *      inside the extension host.
 *   4. Prints the SMOKE report and exits 0/1.
 *
 * Platform notes:
 *   - Windows: runs directly (runners have a display).
 *   - macOS: runs directly.
 *   - Linux: needs a display — wrap with `xvfb-run -a` (CI installs xvfb).
 *
 * No provider API keys are needed: the suite verifies activation, sidecar
 * spawn, and the sunday/hello handshake only. No model calls are made.
 */

import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i === -1 ? def : process.argv[i + 1];
}

const vsixPath = arg('--vsix');
const vscodeVersion = arg('--vscode-version', '1.140.0');
if (!vsixPath) {
  console.error('usage: node src/run.mjs --vsix <path/to.vsix> [--vscode-version 1.140.0]');
  process.exit(2);
}
// Relative paths are resolved from the current folder, like any CLI argument.
// (They used to be resolved from scripts/, so the CI path ../../dist-package
// pointed outside the repo and the extension was never installed.)
const vsixAbs = resolve(process.cwd(), vsixPath);

const { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath, runTests } = await import('@vscode/test-electron');

console.log(`[smoke] downloading VS Code ${vscodeVersion}…`);
const executablePath = await downloadAndUnzipVSCode(vscodeVersion);
console.log(`[smoke] VS Code at ${executablePath}`);

// Scratch workspace so the extension activates with a folder open.
const workspaceDir = mkdtempSync(join(tmpdir(), 'sunday-smoke-'));
mkdirSync(join(workspaceDir, '.vscode'), { recursive: true });
writeFileSync(join(workspaceDir, '.vscode', 'settings.json'), JSON.stringify({
  // Keep the smoke hermetic: no model calls, sidecar autostart is fine
  // (it spawns sundayd locally, which is exactly what we verify).
  'sunday.sidecar.autoStart': true,
}, null, 2));
writeFileSync(join(workspaceDir, 'README.md'), '# Sunday smoke workspace\n');
console.log(`[smoke] workspace at ${workspaceDir}`);

// SUNDAY-CI: install through the CLI wrapper (bin/code.cmd on Windows), not
// Code.exe itself: on Windows Code.exe --install-extension opens a normal
// window and never exits, which hung the release job for 30+ minutes.
// The same user-data and extensions folders are then passed to the test
// launch, so the suite runs against the extension that was just installed.
const userDataDir = mkdtempSync(join(tmpdir(), 'sunday-smoke-user-'));
const extensionsDir = mkdtempSync(join(tmpdir(), 'sunday-smoke-exts-'));
const [cli, ...cliArgs] = resolveCliArgsFromVSCodeExecutablePath(executablePath);
console.log(`[smoke] installing ${vsixAbs}…`);
try {
  execFileSync(cli, [
    ...cliArgs,
    '--install-extension', vsixAbs,
    '--user-data-dir', userDataDir,
    '--extensions-dir', extensionsDir,
  ], { stdio: 'inherit', timeout: 180_000, shell: process.platform === 'win32' });
} catch (err) {
  if (err.code === 'ETIMEDOUT' || err.signal) {
    console.error('[smoke] extension install did not finish within 180s');
    process.exit(1);
  }
  // --install-extension exits non-zero in some VS Code builds even on success;
  // the suite below checks the extension really activates.
  console.log(`[smoke] install exit: ${err.status} (the suite will verify)`);
}

console.log('[smoke] launching VS Code with smoke suite…');
// SUNDAY-CI: Hard timeout so the suite can never hang the CI job forever.
// The suite itself has a 180s hard timeout; this is the outer safety net.
const SMOKE_TIMEOUT_MS = 240_000;
const timeoutPromise = new Promise((_, reject) => {
  setTimeout(() => reject(new Error('smoke test timed out after 240s')), SMOKE_TIMEOUT_MS);
});
try {
  await Promise.race([
    runTests({
      vscodeExecutablePath: executablePath,
      extensionTestsPath: join(HERE, 'suite.mjs'),
      launchArgs: [
        workspaceDir,
        `--user-data-dir=${userDataDir}`,
        `--extensions-dir=${extensionsDir}`,
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--skip-welcome',
        '--skip-release-notes',
        '--disable-workspace-trust',
      ],
    }),
    timeoutPromise,
  ]);
  console.log('[smoke] suite completed without throwing — see SMOKE RESULT above');
  // Exit explicitly: a leftover VS Code helper process must not keep the job alive.
  process.exit(0);
} catch (err) {
  console.error(`[smoke] suite failed: ${err.message}`);
  process.exit(1);
}
