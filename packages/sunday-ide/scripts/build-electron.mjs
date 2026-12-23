/**
 * Bundles the Electron main process + preload with esbuild.
 * Keeps renderer (vite) and main (node) builds independent.
 */
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dir, '..');

// Google requires the client secret of Sunday's "Desktop app" OAuth client in
// the code exchange, even with PKCE; Google does not treat a desktop app's
// secret as confidential. It comes from the environment at build time (a
// GitHub Actions secret for releases) and is never printed.
const googleClientSecret = (process.env.SUNDAY_GOOGLE_CLIENT_SECRET ?? '').trim();
console.log(`Google client secret: ${googleClientSecret ? 'included' : 'not set (Google sign-in will say it is unavailable)'}`);

await build({
  entryPoints: [path.join(root, 'electron', 'main.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: path.join(root, 'dist-electron', 'main.cjs'),
  external: ['electron', '@lydell/node-pty', '@lydell/node-pty-*', '@parcel/watcher', '@parcel/watcher-*', '@vscode/ripgrep', '@vscode/ripgrep-*'],
  // CJS has no import.meta.url; onnxruntime-web (memory search) calls
  // createRequire(import.meta.url), so shim it as the daemon bundle does.
  banner: {
    js: `var __sundayPtfu = require('node:url').pathToFileURL;\nvar __sundayImportMetaUrl = __sundayPtfu(__filename).href;`,
  },
  define: {
    'import.meta.url': '__sundayImportMetaUrl',
    __SUNDAY_GOOGLE_CLIENT_SECRET__: JSON.stringify(googleClientSecret),
  },
  logLevel: 'info',
});

await build({
  entryPoints: [path.join(root, 'electron', 'preload.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: path.join(root, 'dist-electron', 'preload.cjs'),
  external: ['electron'],
  logLevel: 'info',
});

// The Sunday Chat window's own, smaller bridge.
await build({
  entryPoints: [path.join(root, 'electron', 'chatPreload.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: path.join(root, 'dist-electron', 'chatPreload.cjs'),
  external: ['electron'],
  logLevel: 'info',
});

console.log('electron build ok');

// Bundle the sundayd daemon into a single file so the packaged app
// ships it (the installer only includes dist/ + dist-electron/).
// daemonClient.ts resolves this bundled copy first, then the dev path.
await build({
  entryPoints: [path.join(root, '..', 'sundayd', 'src', 'cli.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: path.join(root, 'dist-electron', 'sundayd.cjs'),
  // Native / external modules the daemon shells out to or loads dynamically.
  external: ['electron', '@lydell/node-pty', '@lydell/node-pty-*'],
  // CJS has no import.meta.url — shim it so createRequire(import.meta.url) works.
  banner: {
    js: `var __sundayPtfu = require('node:url').pathToFileURL;\nvar __sundayImportMetaUrl = __sundayPtfu(__filename).href;`,
  },
  define: {
    'import.meta.url': '__sundayImportMetaUrl',
  },
  logLevel: 'info',
});

console.log('sundayd bundle ok');

// The Prettier worker, started by electron/prettierFormat.ts on Electron's Node.
// Prettier itself stays outside the bundle (resources/lang-servers), imported at run time.
await build({
  entryPoints: [path.join(root, 'electron', 'prettierWorker.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: path.join(root, 'dist-electron', 'prettier-worker.cjs'),
  external: ['electron'],
  logLevel: 'info',
});

// The ESLint worker, started by electron/eslintService.ts on Electron's Node.
// It runs the project's own ESLint, imported at run time: Sunday ships none.
await build({
  entryPoints: [path.join(root, 'electron', 'eslintWorker.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: path.join(root, 'dist-electron', 'eslint-worker.cjs'),
  external: ['electron'],
  logLevel: 'info',
});

// The spell-check worker, started by electron/spellService.ts; it imports
// Sunday's cspell-lib from the lang-servers folder at run time.
await build({
  entryPoints: [path.join(root, 'electron', 'spellWorker.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: path.join(root, 'dist-electron', 'spell-worker.cjs'),
  external: ['electron'],
  logLevel: 'info',
});

// The markdownlint worker, started by electron/markdownlintService.ts; it
// imports Sunday's markdownlint from the lang-servers folder at run time.
await build({
  entryPoints: [path.join(root, 'electron', 'markdownlintWorker.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: path.join(root, 'dist-electron', 'markdownlint-worker.cjs'),
  external: ['electron'],
  logLevel: 'info',
});

// The Stylelint worker, started by electron/stylelintService.ts the same way.
await build({
  entryPoints: [path.join(root, 'electron', 'stylelintWorker.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: path.join(root, 'dist-electron', 'stylelint-worker.cjs'),
  external: ['electron'],
  logLevel: 'info',
});

// The speech worker, started by electron/voiceService.ts: whisper-tiny on
// onnxruntime-web, which calls createRequire(import.meta.url), so it gets
// the same import.meta shim as the main bundle.
await build({
  entryPoints: [path.join(root, 'electron', 'speechWorker.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: path.join(root, 'dist-electron', 'speech-worker.cjs'),
  external: ['electron'],
  banner: {
    js: `var __sundayPtfu = require('node:url').pathToFileURL;\nvar __sundayImportMetaUrl = __sundayPtfu(__filename).href;`,
  },
  define: { 'import.meta.url': '__sundayImportMetaUrl' },
  logLevel: 'info',
});

// The agent browser (packages/browserd), started by the daemon, which finds
// browserd.cjs beside its own bundle. playwright-core and axe-core stay
// outside: they ship in resources/browser-runtime (copy-browser-runtime.mjs)
// and are found through SUNDAY_PLAYWRIGHT_CORE and SUNDAY_AXE_CORE.
const browserdVersion = createRequire(import.meta.url)(path.join(root, '..', 'browserd', 'package.json')).version;
await build({
  entryPoints: [path.join(root, '..', 'browserd', 'src', 'cli.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: path.join(root, 'dist-electron', 'browserd.cjs'),
  external: ['electron', 'playwright-core', 'playwright', 'axe-core'],
  banner: {
    js: `var __sundayPtfu = require('node:url').pathToFileURL;\nvar __sundayImportMetaUrl = __sundayPtfu(__filename).href;`,
  },
  define: { 'import.meta.url': '__sundayImportMetaUrl', SUNDAY_BROWSERD_VERSION: JSON.stringify(browserdVersion) },
  logLevel: 'info',
});

// Bundle the extension host — loaded by main.ts in --sunday-extension-host mode.
await build({
  entryPoints: [path.join(root, 'electron', 'extHost', 'host.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: path.join(root, 'dist-electron', 'exthost.cjs'),
  external: ['electron'],
  banner: {
    js: `var __sundayPtfu = require('node:url').pathToFileURL;\nvar __sundayImportMetaUrl = __sundayPtfu(__filename).href;`,
  },
  define: {
    'import.meta.url': '__sundayImportMetaUrl',
  },
  logLevel: 'info',
});

console.log('extension host bundle ok');

// VS Code's HTML, CSS and JSON language servers (vscode-langservers-extracted,
// MIT), one file each. Their scripts require ~25 packages; a single file runs
// the same in dev and from app.asar.unpacked (see asarUnpack), where Node
// cannot reach packages kept inside app.asar.
// The HTML server reads TypeScript's lib.*.d.ts for <script> blocks from a
// path that only exists in a nested npm install. Point it at the TypeScript
// Sunday ships (unpacked, with its lib files: scripts/after-pack.cjs), which
// stays external so it is not bundled twice.
const extracted = path.dirname(createRequire(import.meta.url).resolve('vscode-langservers-extracted/package.json'));
const tsLibPlugin = {
  name: 'sunday-ts-lib-path',
  setup(b) {
    b.onLoad({ filter: /html-language-server[\\/]modes[\\/]javascriptLibs\.js$/ }, async (args) => {
      const { readFile } = await import('node:fs/promises');
      const src = await readFile(args.path, 'utf8');
      const from = /var TYPESCRIPT_LIB_SOURCE = [^;]+;/;
      if (!from.test(src)) throw new Error('javascriptLibs.js changed: TYPESCRIPT_LIB_SOURCE not found');
      return { contents: src.replace(from, "var TYPESCRIPT_LIB_SOURCE = (0, path_1.dirname)(require.resolve('typescript'));"), loader: 'js' };
    });
  },
};
for (const [name, main] of [
  ['html', 'html-language-server/node/htmlServerMain.js'],
  ['css', 'css-language-server/node/cssServerMain.js'],
  ['json', 'json-language-server/node/jsonServerMain.js'],
]) {
  await build({
    entryPoints: [path.join(extracted, 'lib', main)],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    outfile: path.join(root, 'dist-electron', 'lsp', `${name}-server.cjs`),
    external: ['typescript'],
    // The language-service packages ship UMD (default) and ESM builds; the
    // UMD factories hide their requires from esbuild, the ESM ones do not.
    mainFields: ['module', 'main'],
    minify: true,
    plugins: [tsLibPlugin],
    logLevel: 'warning',
  });
}
console.log('html/css/json language servers bundle ok');
