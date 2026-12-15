# Packaging

## What ships in 0.1.0

- **`sunday-agent-0.1.0.vsix`** — the VS Code extension: extension host bundle,
  chat + manager webviews, and the sidecars (`sundayd/sundayd.mjs`,
  `sundayd/browserd.mjs`, esbuild ESM bundles run with VS Code's own node —
  no separate Node install needed for the extension itself).
- **`Sunday-Agent-Setup-0.1.0.exe`** — Windows installer (NSIS) that installs
  the `.vsix` into VS Code.

## Build the .vsix (any OS)

```sh
pnpm install
pnpm -r --workspace-concurrency=1 build
node scripts/package-vsix.mjs --out dist-package   # needs `vsce` on PATH
```

The script bundles `sundayd`/`browserd` with esbuild, stages the extension
layout (matching the sidecar/webview discovery paths), and runs
`vsce package`. Smoke-test the bundle:

```sh
printf '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}\n' \
  | node dist-package/stage/sundayd/sundayd.mjs
```

## Windows installer

`packaging/windows/sunday.nsi` — installed with NSIS (`makensis`,
preinstalled on GitHub `windows-latest` runners):

```sh
makensis /DVERSION=0.1.0 /DVSIX=dist-package/sunday-agent-0.1.0.vsix packaging/windows/sunday.nsi
```

Requires VS Code on the target machine; aborts with a clear message otherwise.
The uninstaller removes the extension via `code --uninstall-extension`.

## CI: `windows-package` workflow

`.github/workflows/windows-package.yml` — runs on `workflow_dispatch` and on
`v*` tag pushes. On `windows-latest` it installs, builds, tests, packages the
`.vsix`, builds the installer `.exe`, uploads both as artifacts, and (tags
only) creates the GitHub release with both attached.

## Desktop IDE (packages/sunday-ide)

The Sunday IDE is Sunday's own Electron app in `packages/sunday-ide`,
packaged with electron-builder by `.github/workflows/sunday-ide-release.yml`
on Windows, macOS and Linux:

- **Manual run** (Actions → **sunday-ide-release** → Run workflow): builds all
  three and uploads the installers as workflow artifacts only.
- **`v*` tag** (for example `v2.2.0`): the tag must equal the version in
  `packages/sunday-ide/package.json`. The workflow creates a **draft** GitHub
  release with every installer; `windows-package.yml` uploads the agent VSIX
  into the same draft. A maintainer checks the files and publishes it, and only
  then does it become "latest" for the in-app updater and the website.

The IDE bundles VS Code's backend pieces as ordinary dependencies (tsserver,
Pyright, ripgrep, @parcel/watcher) plus js-debug, which
`packages/sunday-ide/scripts/fetch-js-debug.mjs` downloads with a pinned
SHA-256. Native binaries are unpacked from `app.asar` via `asarUnpack` in
`packages/sunday-ide/electron-builder.yml`. To check a local package:

```sh
cd packages/sunday-ide
npm run build && npx electron-builder --win --dir --config electron-builder.yml
node scripts/feature-check.mjs --packaged dist-installer/win-unpacked/Sunday.exe
```

All installers ship **unsigned**: expect SmartScreen and Gatekeeper warnings.

The VS Code fork that used to be built here (`ide-v*` tags, `vscode/`) was
removed in December 2026; its docs are archived in
[docs/internal/fork-era/](../internal/fork-era/README.md).

## VS Code extension layout

**How the extension finds sundayd/browserd**
(`packages/ext-agent/src/sidecar.ts`, `packages/sundayd/src/browserd.ts`,
`chatView.ts`, `managerView.ts`; the `sunday.sidecar.path` / `browserdPath`
settings override everything):

- sundayd: `<ext>/sundayd/sundayd.mjs` → `<ext>/sundayd/dist/cli.js` →
  `<ext>/sundayd/cli.js` → workspace → PATH. The staged `sundayd.mjs` hits
  the first candidate.
- browserd: `<sundaydDir>/browserd.mjs` → `<ext>/browserd/dist/cli.js` →
  PATH. The staged `sundayd/browserd.mjs` hits the first candidate.
- webviews: `<ext>/ui-chat/dist`, `<ext>/ui-manager/dist` (must contain
  `index.html`).
- Both bundles are ESM run with the IDE's own node — no separate Node
  install needed. They carry a `createRequire` banner so `require()` calls
  inside bundled CommonJS deps (e.g. cross-spawn's `require('child_process')`,
  pulled in via `@sunday/mcp`) resolve against the real CJS loader instead
  of throwing `Dynamic require … is not supported` in pure ESM output.
