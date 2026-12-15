# ADR-007: Bundle VS Code's backend in Sunday's own IDE; drop the fork

**Status:** Accepted (December 2026). Supersedes [ADR-003](ADR-003-zero-diff-vendored-vscode.md).

**Context:** Sunday carried two IDEs: a full VS Code 1.140.0 fork in `vscode/`
(~15,000 files, 30–60 minute CI builds, the `ide-v1.0.0` release) and its own
Electron app in `packages/sunday-ide`. The fork's value was VS Code's tooling,
not its UI. That tooling lives in separate processes behind open protocols
(LSP, DAP) or in standalone packages, so it can be reused without the editor.

**Decision:** The Sunday IDE is `packages/sunday-ide` only. It bundles VS
Code's backend pieces, unmodified and version-pinned:

- tsserver (via `typescript-language-server`) and Pyright, spoken to over LSP;
- `vscode-js-debug`, spoken to over DAP (tarball pinned by SHA-256);
- ripgrep via `@vscode/ripgrep`, and `@parcel/watcher` for file watching;
- VS Code's task problem matchers (`$tsc`, `$eslint-stylish`, `$gcc`),
  reimplemented in `src/services/problemMatchers.ts`.

The `vscode/` folder, its build workflow and its patch register were removed
from `main`. Git history keeps them; the `ide-v1.0.0` release stays published.

**Alternatives considered:**
- *Keep both IDEs*: rejected — two products under one name, double the CI,
  and a VS Code upgrade burden for a build nobody was iterating on.
- *Keep only the fork*: rejected — every Sunday feature would need workbench
  patches, which ADR-003 tried hard to avoid.

**Consequences:**
- (+) One IDE, one release pipeline; the checkout loses ~15,000 files.
- (+) Upgrading a backend piece is a dependency bump plus its tests, not a
  re-vendor of the editor.
- (−) No full VS Code extension ecosystem: the IDE's extension support is a
  partial API shim.
- (−) Each bundled tool adds installer size (language servers ~50 MB,
  ripgrep ~5 MB per platform).
- (−) The clone stays large until history is rewritten (a separate decision).

**Revisit when:** users need extensions the shim cannot run, at which point
the trade-off between a shim and a fork should be measured again.
