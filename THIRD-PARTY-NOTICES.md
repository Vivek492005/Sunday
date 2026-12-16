# Third-Party Notices — SUNDAY

This repository contains code under licenses other than the SUNDAY
Apache-2.0 license (see `LICENSE` at the repo root). This file records
the significant third-party components that the Sunday IDE bundles.

## VS Code components bundled with the Sunday IDE

The desktop IDE (`packages/sunday-ide`) ships these pieces of the VS Code
toolchain. Each keeps its own license; none of them is modified.

| Component | Version | License | Used for |
|---|---|---|---|
| `typescript` (tsserver) | 5.9.x | Apache-2.0, Microsoft | TypeScript/JavaScript language features |
| `typescript-language-server` | 6.1.0 | Apache-2.0 | LSP bridge to tsserver |
| `pyright` | 1.1.414 | MIT, Microsoft | Python language features |
| `vscode-js-debug` (`js-debug-dap`) | 1.151.0 | MIT, Microsoft | Debugging (downloaded at build time by `scripts/fetch-js-debug.mjs`, SHA-256 pinned) |
| `@vscode/ripgrep` | 1.18.0 | MIT, Microsoft | Packages the ripgrep 15 binary for search |
| ripgrep | 15.0.0 | MIT or Unlicense, Andrew Gallant | The search engine itself (https://github.com/BurntSushi/ripgrep) |
| `@parcel/watcher` | 2.6.0 | MIT | Recursive file watching |
| `vscode-langservers-extracted` | 4.10.0 | MIT, community-packaged by hrsh7th from VS Code source | HTML, CSS/SCSS/Less and JSON language servers (bundled with esbuild into `dist-electron/lsp/`) |
| `vscode-css-languageservice`, `vscode-html-languageservice`, `vscode-json-languageservice`, `vscode-languageserver`, `vscode-jsonrpc`, `jsonc-parser`, `request-light`, `vscode-uri` | per lockfile | MIT, Microsoft | Used inside those servers |
| `node-html-parser`, `he`, `dom-serializer`, `picomatch`, `core-js`, `regenerator-runtime` | per lockfile | MIT | Used inside those servers |
| `css-select`, `css-what`, `domutils`, `domhandler`, `domelementtype`, `entities`, `nth-check` | per lockfile | BSD-2-Clause | Used inside those servers |
| `boolbase` | 1.0.0 | ISC | Used inside those servers |

The full license texts ship inside each package (`LICENSE` in its folder
under `node_modules`, or under `vendor/js-debug/` for js-debug).

## Formerly vendored: Visual Studio Code (Code-OSS)

Until December 2026 this repository also contained a full copy of the VS Code
source (`vscode/`, MIT, Microsoft) for a separate fork build. That folder was
removed from `main`; it is still in git history, and the `ide-v1.0.0` release
built from it keeps its MIT license.

## Runtime dependencies

All npm dependencies are listed in `pnpm-lock.yaml` with their own
licenses. A generated CycloneDX SBOM is published at `docs/sbom.json`.
