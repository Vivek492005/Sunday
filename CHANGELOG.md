# Changelog

All notable changes to Sunday. Versions follow semver.

Full release notes: [2.3.0](docs/releases/2.3.0.md) · [2.2.0](docs/releases/2.2.0.md) · [1.0.0](docs/releases/1.0.0.md) ·
[1.0.0-beta.1](docs/releases/1.0.0-beta.1.md) ·
[1.0-beta draft (superseded)](docs/releases/1.0-beta-draft.md).
IDE builds after 1.0.0 (`sunday-ide-v2.x`) are described on
[GitHub Releases](https://github.com/Vivek492005/Sunday/releases).

## Unreleased

### IDE: seven colour themes and a theme picker

- **Themes:** Sunday Dark, Light, Midnight, Ocean, Forest, Dawn and High
  Contrast. Each is one palette that paints the app, the editor, the terminal
  and the scrollbars together. The terminal used to stay dark in Sunday Light.
- **Ctrl+K Ctrl+T** (or *Preferences: Color Theme*) previews themes live as
  you move through the list; Enter keeps one, Esc goes back.
- **Readable by test:** every theme's text, syntax and terminal colours are
  checked against WCAG contrast. This caught three colours below 4.5:1,
  including Sunday Dark's comment colour, which are now fixed.
- **Terminal font size** in Settings now applies (it was ignored).

### IDE: rename, references, quick fixes, signature help, formatting

- **Rename (F2) across files**, from tsserver or Pyright. Files that are not
  open are loaded, edited and shown as unsaved tabs; nothing is written until
  you save. Renaming an imported name renames it in every file (tsserver no
  longer writes `import { old as new }`).
- **Find references (Shift+F12)** lists uses in files that are not open.
- **Quick fixes (Ctrl+.)** from the server, sent with its own diagnostics;
  fixes that edit other files, and server-side `workspace/applyEdit`, now
  apply (before, Sunday answered "not supported").
- **Signature help** with the active parameter, and **Format Document
  (Shift+Alt+F)** for TypeScript/JavaScript.
- **File: Save All** (File menu and command palette).
- Monaco's own single-file versions of these features are switched off where
  a server owns the language, so nothing shows twice.
- Fixed: an edit landing in a tab that is not on screen did not mark it
  unsaved.

## 2.3.0 — 2026-12-15

The IDE bundles VS Code's backend tools: TypeScript and Python language
servers, js-debug, ripgrep search, a native file watcher, and tasks with a
Problems panel. The VS Code fork was removed. Full notes:
[docs/releases/2.3.0.md](docs/releases/2.3.0.md).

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
