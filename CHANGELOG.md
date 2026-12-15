# Changelog

All notable changes to Sunday. Versions follow semver.

Full release notes: [2.2.0](docs/releases/2.2.0.md) · [1.0.0](docs/releases/1.0.0.md) ·
[1.0.0-beta.1](docs/releases/1.0.0-beta.1.md) ·
[1.0-beta draft (superseded)](docs/releases/1.0-beta-draft.md).
IDE builds after 1.0.0 (`sunday-ide-v2.x`) are described on
[GitHub Releases](https://github.com/Vivek492005/Sunday/releases).

## Unreleased

**Removed: the VS Code fork (`vscode/`)**
- The Sunday IDE is now only Sunday's own app (`packages/sunday-ide`),
  which bundles VS Code's backend pieces instead of forking the editor
  ([ADR-007](docs/adr/ADR-007-bundle-vscode-backend-not-fork.md)).
- Removed from `main`: the `vscode/` folder (15,175 files), its
  `sunday-ide.yml` build workflow, the fork-only scripts
  (`sync-builtin.sh`, `verify-product-json.mjs`, `verify-version.mjs`,
  `verify-release-artifact.sh`) and `patches/PATCHES.md`. Fork-only
  maintainer docs moved to `docs/internal/fork-era/`.
- The Google sign-in session code the IDE imported from inside the fork now
  lives in `packages/sunday-ide/electron/gatewaySession.ts`, with its tests.
- Git history and the published `ide-v1.0.0` release are unchanged.

**Sunday IDE: ripgrep search and a native file watcher**
- Search runs on the ripgrep Sunday now ships (`@vscode/ripgrep` 1.18.0,
  ripgrep 15, MIT), so it no longer depends on `rg` being installed. It
  is literal and case-insensitive and honours `.gitignore`; the Search
  view says which engine answered.
- Fixed: the search query reached `rg` as a bare argument, so a query
  such as `--pre=calc` was read as a flag and could run a program. It is
  now always passed after `-e`.
- Folders are watched with `@parcel/watcher` 2.6.0 (MIT), recursive on
  every OS (Node's `fs.watch` was not recursive on Linux), skipping
  `node_modules`, build output and git objects.
- An open file that changes on disk reloads in the editor when it has no
  unsaved edits (Ctrl+Z restores the old text); unsaved edits are kept.

**Sunday IDE: tasks and the Problems panel**
- The bottom panel has Terminal, Problems and Tasks views.
- Tasks come from `.vscode/tasks.json` (JSONC, platform overrides,
  `${workspaceFolder}`-style variables) and `package.json` scripts, run
  with the folder's package manager. Stop ends the whole process tree.
- Problem matchers (`$tsc`, `$eslint-stylish`, `$gcc`, custom ones) turn
  build output into Problems and editor markers. Ctrl+Shift+B runs the
  default build task; Ctrl+Shift+M shows Problems; clicking a problem
  opens the file at its line.
- The renderer only sends a task id: the main process re-reads the task
  files for the command, so web content can never start an arbitrary one.
- Fixed: the debugger now gets real paths (links, 8.3 short names), so
  breakpoints bind on Windows runners too.

**Sunday IDE: real JavaScript debugging (js-debug)**
- Run & Debug now uses Microsoft's js-debug, the debugger VS Code uses,
  over the Debug Adapter Protocol. Programs stop at gutter breakpoints;
  continue, pause, step over / into / out (F5, F10, F11, Shift+F11; Shift+F5
  stops); call stack; expandable variables; the paused line is highlighted
  and its file opens. Breakpoints changed during a run apply at once.
- "Run" starts a program without stopping at breakpoints.
- js-debug 1.151.0 (MIT) is fetched at build time, pinned by SHA-256, and
  ships with the app (2.7 MB).
- Debugging needs Node.js on PATH; without it, Debug says so and Run uses
  Sunday's own Node.
- Fixed: Run never ended. The old runner used Electron's utilityProcess,
  which stays alive after the program finishes, so the panel stayed on
  "Running…".
- If the debugger fails, the panel now shows its error instead of a silent
  "session ended".

**Sunday IDE: built-in language servers (TypeScript, Python)**
- tsserver (TypeScript 5.9, through typescript-language-server 6.1) and
  Pyright 1.1.414 ship with the desktop app and start with no setup. Errors,
  completion, hover and go-to-definition now see the whole project, so an
  import of a file that is not open no longer shows "Cannot find module".
- Edits now reach the language server as you type (`didChange`); before, its
  errors stayed as they were when the file was opened.
- Completion, hover and go-to-definition send any pending edit first, so
  they answer for the text as typed, not as it was 250 ms earlier.
- Completion icons now match the item kind. LSP and Monaco number kinds
  differently, and Monaco's Method is 0, which an old fallback turned into
  plain text for every method.
- Go-to-definition opens the target file at the right line.
- Setting `builtinLanguageServers` (default on); a server in `lspServers`
  still takes precedence. The installed app grows by about 50 MB.
- Command palette: Escape now closes it wherever focus is.

## 2.2.0 — 2026-12-13

Sunday's own desktop app for Windows, macOS and Linux, plus automatic
checkpoints, Second Brain, learned rules, a working Swarm board and
proactive mode. Full notes: [docs/releases/2.2.0.md](docs/releases/2.2.0.md).

## 1.0.0-beta.1 — 2026-10-06

First public beta — full IDE.

**Full IDE**
- Sunday IDE (VS Code fork) for Windows x64, Linux x64, macOS arm64
- 3/3 CI green (run 37340699360)
- Windows/macOS/Linux installers

**Note:** Windows IDE ships without pre-installed sunday-agent (manual VSIX install required).

## 0.1.0 — 2026-10-01

First public dev preview.

**Agent core**
- `sundayd` sidecar: NDJSON/stdio JSON-RPC daemon (sessions, agent loop, policy gate, checkpoints, artifacts)
- Tool surface: `read_file`, `write_file`, `edit_file`, `list_dir`, `search`, `run_terminal`, `git_status`, `git_diff`, `git_log` (workspace-confined, JSON-Schema validated)
- `sunday-agent` VS Code extension: sidecar lifecycle, chat + manager webviews, 5 commands, status bar

**Providers & reliability**
- OpenRouter + Groq adapters, router with registry-order failover
- Visible Relay fallback on 429/quota with auto-resume
- Rate-limit scheduler with priorities and fairness

**Multi-agent**
- Agent Manager: shadow-git checkpoints (whole-tree restore), git worktrees, manager UI
- Hierarchical orchestration: Orchestrator → Feature Agents → Verifier (max 8 units, overlap-checked plans, budget enforcement, 2 retries)

**Browser**
- `browserd` child process (FakeDriver for tests, lazy Playwright driver)
- 13 opt-in `browser_*` tools behind the policy gate; localhost allowed, `file://` and private IPs blocked, new origins need approval

**Context**
- Repo map, chunker, TF-IDF retrieval, `context/*` JSON-RPC methods

**Eval & packaging**
- `@sunday/eval`: 10-task benchmark harness (`sunday-eval run`), JSON + Markdown reports; live-model mode via `SUNDAY_EVAL_LIVE=1`
- Windows packaging: `scripts/package-vsix.mjs` → `sunday-agent-0.1.0.vsix` (extension + webviews + bundled sundayd/browserd), NSIS installer, GitHub Actions `windows-package` workflow
