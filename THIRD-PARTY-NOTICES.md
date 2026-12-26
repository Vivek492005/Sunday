# Third-Party Notices — SUNDAY

This repository contains code under licenses other than the SUNDAY
Apache-2.0 license (see `LICENSE` at the repo root). This file records
the significant third-party components that the Sunday IDE bundles.

## The Sunday IDE itself

The desktop app is built on these. Each keeps its own license, and the full
text ships with the installer: inside the app archive
(`resources/app.asar`, under `node_modules/<package>/`) for the npm
packages, and next to the app (`LICENSE.electron.txt`,
`LICENSES.chromium.html`) for Electron and Chromium. Sunday's own license
ships next to the app as `LICENSE.txt`, and this file as
`THIRD-PARTY-NOTICES.md` (Help > Third-Party Notices opens it).

| Component | Version | License | Used for |
|---|---|---|---|
| Electron (with Chromium and Node.js) | 45.8.2 | MIT, Copyright (c) Electron contributors; Copyright (c) 2013-2020 GitHub Inc. Chromium's and Node.js's licenses are in `LICENSES.chromium.html` | The desktop app shell |
| `monaco-editor` | 0.58.0 | MIT, Copyright (c) 2016 - present Microsoft Corporation | The code editor (the editor component of VS Code) |
| `react`, `react-dom` | 19.3.1 | MIT, Copyright (c) Meta Platforms, Inc. and affiliates | The user interface |
| `@xterm/xterm`, `@xterm/addon-fit` | 6.0.0, 0.11.0 | MIT, Copyright (c) 2017-2019 The xterm.js authors | The integrated terminal |
| `@lydell/node-pty` | 1.2.0-beta.19 | MIT, Copyright (c) 2026 Simon Lydell (a fork of Microsoft's node-pty) | Terminal processes |
| `vscode-textmate`, `vscode-oniguruma` | 9.4.1, 2.0.1 | MIT, Copyright (c) Microsoft Corporation | Syntax colours from TextMate grammars |
| `adm-zip` | 0.6.1 | MIT, Copyright (c) 2012 Another-D-Mention Software and other contributors | Reading extension packages (.vsix) |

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

## Language servers, Prettier, spell check, markdownlint and EditorConfig

Installed by `packages/sunday-ide/scripts/fetch-lang-servers.mjs` with
`npm ci` from a pinned lockfile (`scripts/lang-servers/package-lock.json`,
every package checked by its integrity hash) and shipped outside the app
archive as `resources/lang-servers`. The Vue, Svelte and Astro servers run on the TypeScript Sunday ships.

| Component | Version | License | Use |
|---|---|---|---|
| `@vue/language-server` (with `@vue/language-core`, `@vue/language-service`, `@volar/*`) | 2.2.12 | MIT, Vue.js team | Errors, hover and completion in `.vue` files |
| `svelte-language-server` (with `svelte2tsx`) | 0.19.2 | MIT, Svelte team | Errors, hover and completion in `.svelte` files |
| `svelte` | 5.62.0 | MIT | The Svelte compiler the server uses when a project has none |
| `yaml-language-server` | 2.0.0 | MIT, Copyright (c) 2017 Red Hat Inc. and others | Errors, hover and completion in YAML files, from schemas (SchemaStore.org, or one a file names) |
| `dockerfile-language-server-nodejs` (with `dockerfile-language-service`, `dockerfile-utils`, `dockerfile-ast`) | 0.15.0 | MIT, Copyright (c) 2017 Remy Suen; its OriginalLicense.txt also carries the MIT notice of Microsoft's vscode-languageserver-node-example, which it started from | Errors, hover and completion in Dockerfiles |
| `@tailwindcss/language-server` | 0.16.0 | MIT, Copyright (c) Tailwind Labs, Inc.; one bundled file whose ThirdPartyNotices.txt (shipped with it) carries the notices of what it bundles (tailwindcss 3 and 4, postcss and others), plus prebuilt `@parcel/watcher` binaries (MIT) | Tailwind CSS class completion, hover and checks, in a folder the user allowed |
| `@microsoft/compose-language-service` | 1.0.0 | MIT, Copyright (c) Microsoft Corporation | Docker Compose completion of ports and volumes, next to the YAML server |
| `prettier` | 3.10.3 | MIT, Copyright (c) James Long and contributors | Format Document and format-on-save for web files, run in a worker process (`electron/prettierFormat.ts`) |
| `prettier` (3.3.3, inside `svelte-language-server`), `prettier-plugin-svelte` | per lockfile | MIT | Formatting `.svelte` files |
| `cspell-lib` (with `@cspell/cspell-bundled-dicts` and the `cspell-*` libraries) | 10.7.0 | MIT, Copyright (c) 2017 Jason Dent | Spell check of comments, strings, Markdown and text, run in a worker process (`electron/spellRunner.ts`) |
| `@cspell/dict-en_us`, `@cspell/dict-software-terms` and the other bundled `@cspell/dict-*` dictionaries | per lockfile | MIT, Street Side Software and contributors, except the two below | The English and programming-term word lists |
| `@cspell/dict-en-common-misspellings` | 2.2.10 | CC-BY-SA-4.0, Street Side Software; built from Wikipedia's "Lists of common misspellings" (CC-BY-SA, Wikipedia contributors) and crate-ci/typos' word list (MIT). Shipped unmodified; its LICENSE and README ship with it | Common misspellings and their corrections ("recieve" → "receive") |
| `@cspell/dict-django` | 4.1.8 | WTFPL, Copyright (c) 2017-2020 Renaud Canarduck | Django terms |
| Their other dependencies (152 packages in all) | per lockfile | 143 MIT, 4 ISC (`@emmetio/html-matcher`, `minimatch`, `semver`, `yaml`), 2 Apache-2.0 (`aria-query`, `axobject-query`), 1 BSD-2-Clause (`entities`), 2 BSD-3-Clause (`fast-uri`, `source-map-js`) | Used inside those servers |
| Spell check's other dependencies (88 packages) | per lockfile | 84 MIT, 2 ISC (`ini`, a second `yaml`), 1 BSD-2-Clause (`esprima`), 1 BSD-3-Clause (`smol-toml`) | Used inside cspell |
| `bash-language-server` | 5.8.1 | MIT (its package.json; author Mads Hartmann; the package ships no licence file), with its `tree-sitter-bash.wasm` parser | Symbols, go-to-definition, completion and hover in shell scripts; never asks explainshell (`bashIde.explainshellEndpoint` is kept empty) |
| `@mdx-js/language-server` (with `@mdx-js/language-service`) | 0.7.2 | MIT, Copyright (c) 2022 Remco Haszing | Symbols and completion of headings and file links in `.mdx` files |
| `@astrojs/language-server` | 2.17.5 | MIT, Copyright (c) 2023 The Astro Technology Company | Errors and hover in `.astro` files; the project's plugins load only in a folder the user allowed |
| `@prisma/language-server` (with `@prisma/prisma-schema-wasm`, `@prisma/config`, `@prisma/schema-files-loader`) | 31.13.1 | Apache-2.0 (Prisma; no NOTICE file ships with these packages) | Errors and formatting in `.prisma` files; the project's `prisma.config.ts` runs only in a folder the user allowed |
| `markdownlint` | 0.42.2 | MIT, Copyright (c) David Anson | Markdown checks and fixes, run in a worker process (`electron/markdownlintWorker.ts`) |
| `editorconfig` | 4.0.3 | MIT, Copyright © 2012 EditorConfig Team | Reads a project's `.editorconfig` files (`electron/editorConfig.ts`) |
| Their other dependencies (191 packages) | per lockfile | 176 MIT, 4 BlueOak-1.0.0 (`@isaacs/nonrecursive-glob-match`, `minimatch`, `graceful-fs`), 4 ISC (`fastq`, `fuzzy-search`, `github-slugger`, `glob-parent`), 3 Apache-2.0 (the Prisma packages above), 1 BSD-2-Clause AND MIT (`@mixmark-io/domino`), 1 BSD-2-Clause (`dotenv`), 1 BSD-3-Clause (`deepmerge-ts`), 1 0BSD (`tslib`) | Used inside those servers |

## Emmet and SQL formatting (bundled into the IDE)

| Component | Version | License | Use |
|---|---|---|---|
| `emmet-monaco-es` | 5.7.0 | MIT (its LICENSE gives the year, 2017, and no holder) | Emmet suggestions in the editor |
| `emmet` (with `@emmetio/abbreviation`, `@emmetio/css-abbreviation`, `@emmetio/scanner`) | 2.4.11 | MIT, Copyright (c) 2020 Sergey Chikuyonok | Expands Emmet abbreviations |
| `sql-formatter` | 15.10.1 | MIT, Copyright (c) 2016-2020 ZeroTurnaround LLC; (c) 2020-2021 George Leslie-Waksman and other contributors; (c) 2021-Present inferrinizzard and other contributors | Format Document for `.sql` files |
| `nearley` (runtime only) | 2.20.1 | MIT, Copyright (c) 2014-2019 Kartik Chandra, Tim Radvan | The parser sql-formatter uses |

## Themes and file icons (bundled into the IDE)

The two themes' colours and token rules are copied, unchanged, into
`packages/sunday-ide/src/theme/bundled/`; their licence texts also ship
inside the app as `licenses/dracula-theme.txt` and `licenses/one-dark-pro.txt`.
The icons are downloaded at build time by
`packages/sunday-ide/scripts/fetch-file-icons.mjs` (pinned, SHA-256 checked)
and ship with their own `LICENSE` in `file-icons/material/`.

| Component | Version | License | Use |
|---|---|---|---|
| Dracula for Visual Studio Code (`theme/dracula.json`) | 2.25.1 | MIT, Copyright (c) 2016 Dracula Theme | The Dracula colour theme |
| One Dark Pro (`themes/OneDark-Pro.json`) | 3.20.7 | MIT, Copyright (c) 2013-2022 Binaryify | The One Dark Pro colour theme |
| Material Icon Theme (`material-icon-theme`) | 5.41.0 | MIT, Copyright (c) 2025 Material Extensions | File, folder and tab icons |

### Dracula Theme licence

```
The MIT License (MIT)

Copyright (c) 2016 Dracula Theme

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### One Dark Pro licence

```
The MIT License (MIT)

Copyright (c) 2013-2022 Binaryify

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

### Material Icon Theme licence

```
The MIT License (MIT)
Copyright (c) 2025 Material Extensions

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## Ruff (Python formatter)

Downloaded by `packages/sunday-ide/scripts/fetch-ruff.mjs` from Ruff's
GitHub release for the platform being built, checked against a pinned
SHA-256, and shipped outside the app archive as `resources/ruff` with
Ruff's own `LICENSE` file next to the binary. The release archives do not
include that file, so the repo keeps it for the pinned version
(`packages/sunday-ide/scripts/licenses/`), checked against its own pinned
SHA-256.

| Component | Version | License | Use |
|---|---|---|---|
| `ruff` (Astral) | 0.17.6 | MIT, Copyright (c) 2022 Charles Marsh. Its LICENSE file also carries the MIT notices of the 16 projects Ruff derives code from (autoflake, autotyping, Flake8, flake8-eradicate, flake8-pyi, flake8-simplify, isort, pygrep-hooks, pycodestyle, pydocstyle, Pyflakes, Pyright, pyupgrade, rome/tools, RustPython, rust-analyzer/text-size) | Format Document and format on save for Python files |

## Local embedding model for memory search

The desktop IDE ships a sentence-embedding model and its runtime in
`resources/embed-model/`, fetched at build time by
`packages/sunday-ide/scripts/fetch-embed-model.mjs` (pinned commit and
SHA-256 for every file). They run on the user's machine only.

| Component | Version | License | Used for |
|---|---|---|---|
| `all-MiniLM-L6-v2` (sentence-transformers), int8 ONNX export `Xenova/all-MiniLM-L6-v2` | commit `751bff37` | Apache-2.0 | Embedding Second Brain notes and queries |
| `onnxruntime-web`, `onnxruntime-common` | 1.31.1 | MIT, Microsoft | Runs the model (WebAssembly) |
| `@huggingface/tokenizers` | 0.2.0 | Apache-2.0, Hugging Face | Splits text into the model's tokens |
| `flatbuffers`, `long` | per lockfile | Apache-2.0 | Used inside onnxruntime-web |
| `protobufjs`, `@protobufjs/*` | per lockfile | BSD-3-Clause | Used inside onnxruntime-web |
| `platform` | 1.3.6 | MIT | Used inside onnxruntime-web |
| `guid-typescript` | 1.0.9 | ISC | Used inside onnxruntime-web |

## Local speech model for voice input

The desktop IDE ships a speech-to-text model in `resources/speech-model/`,
fetched at build time by
`packages/sunday-ide/scripts/fetch-speech-model.mjs` (pinned commit and
SHA-256 for every file). It runs on the user's machine only, with the
`onnxruntime-web` runtime and `@huggingface/tokenizers` listed above.

| Component | Version | License | Used for |
|---|---|---|---|
| Whisper `tiny` (OpenAI) | weights as released by OpenAI | MIT, Copyright (c) 2022 OpenAI | Turning a voice recording into text |
| int8 ONNX export `Xenova/whisper-tiny` (encoder, decoder, tokenizer, generation config) | commit `5332fcc3` | Apache-2.0 (model card) | The model files Sunday loads |

## Agent browser runtime

The desktop IDE ships these in `resources/browser-runtime/`, copied at build
time by `packages/sunday-ide/scripts/copy-browser-runtime.mjs`. They drive a
browser that is already installed (Chrome or Edge); no browser is bundled or
downloaded.

| Component | Version | License | Used for |
|---|---|---|---|
| `playwright-core` | 1.66.1 | Apache-2.0, Copyright (c) Microsoft Corporation (its NOTICE file ships alongside) | Starting and driving the installed Chrome or Edge |
| `axe-core` | 4.14.1 | MPL-2.0, Copyright (c) 2015 - 2026 Deque Systems, Inc.; unmodified source at https://github.com/dequelabs/axe-core | The accessibility scan (`browser_accessibility_scan`, `browser_verify_ui`); the MIT libraries it bundles are listed in its `LICENSE-3RD-PARTY.txt`, which ships alongside |

## Formerly vendored: Visual Studio Code (Code-OSS)

Until December 2026 this repository also contained a full copy of the VS Code
source (`vscode/`, MIT, Microsoft) for a separate fork build. That folder was
removed from `main`; it is still in git history, and the `ide-v1.0.0` release
built from it keeps its MIT license.

## Runtime dependencies

All npm dependencies are listed in `pnpm-lock.yaml` with their own
licenses. A generated CycloneDX SBOM is published at `docs/sbom.json`.
