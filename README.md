<p align="center">
  <img src="branding/sunday-logo.jpg" alt="Sunday logo" width="128" />
</p>

# Sunday — The Agent-First Coding IDE

> **Your AI pair programmer, built into your editor.** Sunday is a desktop code editor with a built-in autonomous coding agent — not a chatbot bolted on, but an agent-first development environment.

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/Vivek492005/Sunday)](https://github.com/Vivek492005/Sunday/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/Vivek492005/Sunday/product-tests.yml?branch=main&label=tests)](https://github.com/Vivek492005/Sunday/actions)

[![Sunday in 13 seconds: the teaser, playing without sound. Click for the version with sound.](https://github.com/Vivek492005/Sunday/releases/download/media-assets/sunday-sizzle-preview.webp)](https://github.com/Vivek492005/Sunday/releases/download/media-assets/sunday-sizzle.mp4)

🎬 **Watch:** [Teaser with sound (13 s)](https://github.com/Vivek492005/Sunday/releases/download/media-assets/sunday-sizzle.mp4) · [Sunday launch film (56 s)](https://github.com/Vivek492005/Sunday/releases/download/media-assets/sunday-launch-film.mp4) · [2-minute promo](https://github.com/Vivek492005/Sunday/releases/download/media-assets/sunday-linkedin-promo.mp4)

**Built on:** [Electron](https://www.electronjs.org) · [Monaco editor](https://github.com/microsoft/monaco-editor) · VS Code's language servers and [js-debug](https://github.com/microsoft/vscode-js-debug) · [xterm.js](https://xtermjs.org) · [React](https://react.dev) · extensions from [Open VSX](https://open-vsx.org). Full list: [Acknowledgments](#-acknowledgments) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

---

## Contents

- [What is Sunday?](#what-is-sunday)
- [✨ Features](#-features)
- [🚀 Quick Start](#-quick-start)
- [⚙️ Configuration](#-configuration)
- [📦 Package Layout](#-package-layout)
- [🛠️ Develop](#️-develop)
- [📚 Documentation](#-documentation)
- [🗺️ Roadmap](#️-roadmap)
- [🤝 Contributing](#-contributing)
- [📄 License](#-license)
- [🙏 Acknowledgments](#-acknowledgments)

---

## What is Sunday?

Sunday is a code editor that works the way you already expect, rebuilt around an **autonomous coding agent**. It is built with Electron and the Monaco editor (the editor component of VS Code), and uses VS Code's open-source language servers and debugger; it is an independent project, not affiliated with Microsoft. Instead of copying code from a chat window, you describe what you want and Sunday's agent:

1. **Plans** the change (breaking it into steps)
2. **Reads** your codebase (with semantic context retrieval)
3. **Edits** files (with diff review before anything is applied)
4. **Runs** terminal commands (with your approval)
5. **Verifies** the result (with a built-in verifier agent)
6. **Checkpoints** before it changes files (shadow-git lets you restore the workspace or single files)

### How it works

```
┌─────────────────────────────────────────────────────────────┐
│            Sunday IDE  ·  or VS Code + extension            │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────┐  │
│  │  Chat View   │  │ Agent Manager│  │  Agent Browser   │  │
│  │  (ui-chat)   │  │ (ui-manager) │  │   (live view)    │  │
│  └──────┬───────┘  └──────┬───────┘  └────────┬─────────┘  │
│         └────────────────┼───────────────────┘            │
│              sunday-agent extension (ext-agent)             │
└──────────────────────────┼──────────────────────────────────┘
                           │ JSON-RPC (NDJSON)
                           ▼
┌─────────────────────────────────────────────────────────────┐
│              sundayd — per-user daemon (sundayd)             │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌────────────────┐  │
│  │ Sessions │ │ Agent    │ │ Policy   │ │ Orchestrator   │  │
│  │          │ │ Loop     │ │ Gate     │ │ (multi-agent)  │  │
│  └──────────┘ └──────────┘ └──────────┘ └────────────────┘  │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌────────────────┐  │
│  │ Tools    │ │ Context  │ │ MCP Hub  │ │ Checkpoints    │  │
│  │ (fs,git, │ │ (TF-IDF  │ │ Skills   │ │ (shadow-git)   │  │
│  │ terminal)│ │ retrieval)│ │          │ │                │  │
│  └──────────┘ └──────────┘ └──────────┘ └────────────────┘  │
└──────────────────────────┼──────────────────────────────────┘
                           │ HTTPS
                           ▼
┌─────────────────────────────────────────────────────────────┐
│           Gateway — provider router (gateway)               │
│     OpenRouter ◄──► Groq  │  Relay fallback on 429/quota   │
└─────────────────────────────────────────────────────────────┘
```

**Key design principles:**
- **API-first, no local model loading** — uses OpenRouter + Groq (free tiers available); your machine stays light
- **One daemon per user** — shared socket, single-flight startup, per-workspace isolation
- **Fail-closed security** — untrusted workspaces get restricted tools, secrets never leave your machine unredacted
- **Visible Relay** — when a provider rate-limits, you see exactly what happened and it auto-resumes

---

## ✨ Features

<!-- features:start (generated by scripts/features.mjs; edit docs/features.json) -->

Status of every feature below, generated from [docs/features.json](docs/features.json).
The evidence and the known gaps for each one are in [docs/FEATURES.md](docs/FEATURES.md).

| Feature | Status | Test files | Known gaps |
|---|---|---|---|
| Sunday IDE shell (packages/sunday-ide) | Beta | 3 | 1 |
| Built-in language servers (TypeScript, Python, HTML, CSS, JSON, Vue, Svelte, YAML, Dockerfile, Bash, MDX, Astro, Prisma) | Beta | 18 | 13 |
| ESLint with the project's own setup | Beta | 4 | 6 |
| Stylelint with the project's own setup | Beta | 4 | 6 |
| Tailwind CSS IntelliSense | Beta | 4 | 3 |
| Error Lens | Beta | 1 | 2 |
| Spell check | Beta | 4 | 4 |
| Rainbow CSV, indent rainbow, Better Comments and .env colours | Beta | 3 | 4 |
| Bookmarks and TODOs | Beta | 1 | 3 |
| Path completion | Beta | 1 | 2 |
| Emmet | Beta | 1 | 2 |
| SQL formatting and completion | Beta | 2 | 2 |
| markdownlint | Beta | 3 | 2 |
| EditorConfig | Beta | 2 | 2 |
| Language servers found on PATH (Rust, Go, C/C++, Java and more) | Beta | 2 | 3 |
| Run File (Ctrl+Alt+N) for ~22 languages | Beta | 2 | 3 |
| Go Live and Run Dev Server (Sunday Preview) | Beta | 8 | 3 |
| VS Code's everyday settings | Beta | 2 | 2 |
| Colour themes and theme picker | Beta | 2 | 4 |
| File icons (Material Icon Theme) | Beta | 3 | 2 |
| Themes, snippets, languages and syntax colours from extensions | Beta | 8 | 7 |
| Menus, shortcuts and file commands | Beta | 4 | 3 |
| Debugging: JavaScript (js-debug), Python (debugpy), and C, C++, Rust and Go (the installed debugger) | Beta | 13 | 5 |
| Testing: run Vitest, Jest, pytest and Go tests | Beta | 3 | 2 |
| Jupyter notebooks (.ipynb) | Beta | 6 | 3 |
| Multi-root workspaces (.code-workspace) | Beta | 8 | 3 |
| Tasks and the Problems panel | Beta | 6 | 4 |
| Search, Replace and the file watcher | Beta | 8 | 5 |
| VS Code extension | Tested | 8 | 2 |
| CLI (sunday) | Tested | 2 | — |
| JetBrains plugin | Partial | 7 | 3 |
| Hosted gateway | Tested | 4 | 2 |
| Zero-config free tier | Tested | 5 | 1 |
| Bring your own keys (OpenRouter, Google AI Studio, Groq) | Beta | 10 | 5 |
| Autonomous agent and orchestration | Tested | 5 | 1 |
| Checkpoints | Tested | 4 | — |
| Agent chat in the desktop IDE | Beta | 3 | 3 |
| Sunday Chat window | Beta | 7 | 4 |
| Agent modes | Tested | 4 | 2 |
| Coding streaks | Beta | 7 | 5 |
| Weekly leagues and squads (opt-in) | Beta | 6 | 3 |
| Best-of-N attempts | Tested | 3 | — |
| One-prompt swarm | Tested | 2 | 2 |
| Scheduled tasks | Tested | 2 | — |
| Cloud async tasks | Tested | 4 | — |
| Mission Control | Tested | 3 | 2 |
| Proactive mode | Tested | 3 | 1 |
| AGENTS.md support | Tested | 4 | — |
| Style inference | Tested | 2 | 1 |
| Sunday account (Google sign-in) | Partial | 2 | 3 |
| Second Brain memory | Tested | 11 | 5 |
| Self-improving agent (learned rules) | Tested | 3 | 2 |
| Ghost-text autocomplete | Tested | 4 | — |
| Inline edit (Ctrl+I) | Tested | 1 | — |
| Code actions | Tested | 1 | — |
| Smart mentions | Tested | 2 | 2 |
| Next-edit suggestions | Beta | 2 | 3 |
| Commit message generation | Tested | 1 | — |
| Design-to-code | Tested | 1 | 2 |
| Artifacts | Tested | 2 | 1 |
| Voice input | Experimental | 2 | — |
| Voice input on this computer (desktop IDE) | Beta | 7 | 4 |
| Project templates | Tested | 2 | — |
| Repo onboarding wizard | Tested | 2 | — |
| PR automation | Tested | 1 | — |
| Terminal integration | Beta | 3 | 1 |
| Terminal command generation | Tested | 2 | 1 |
| Git integration | Beta | 11 | 3 |
| REST Client | Beta | 3 | 4 |
| MCP support | Tested | 7 | 1 |
| Skills | Tested | 3 | — |
| Agent browser | Beta | 13 | 6 |
| Session sync | Beta | 5 | 5 |
| Usage dashboard | Tested | 3 | — |
| Request budgets | Tested | 4 | 3 |
| Auto-update | Tested | 2 | 1 |
| Policy gate | Beta | 4 | — |
| Prompt-injection firewall | Tested | 4 | — |
| Loop breaker | Tested | 4 | 1 |

<!-- features:end -->

### 🆓 Zero-Config Free Tier
- **No API keys needed** — sign in with Google, get **200 free AI requests/day**
- **Hosted gateway** — [sunday-final-ide.onrender.com](https://sunday-final-ide.onrender.com) serves free open models
- **BYOK always available** — bring your own OpenRouter/Groq keys for unlimited use
- **Local-first** — BYOK and local routes work fully offline, no account needed

### 🧠 Second Brain Memory
- **Automatic memory extraction** — decisions and preferences you state in chat are saved and given to later sessions (only from your own messages, never from files or tool output)
- **Ranked search by words and meaning** — the agent can search every saved note (`recall_memory`); other forms of a word match, rarer words count for more, and in the desktop IDE a small local model also finds notes that say the same thing in other words (runs on your computer; English works best)
- **Cross-project learning** — apply learnings from one project to another
- **Privacy-first** — stored locally in `~/.sunday/memory/`, secrets never memorized

### 🔄 Self-Improving Agent
- **Learns from corrections** — when you fix the agent, it extracts a reusable rule
- **Rules engine** — learned rules are injected into every future session
- **Rules view** — browse, edit, and manage learned rules

### 👥 One-Prompt Swarm
- **One goal, many units** — "Sunday: Run Orchestration" splits a goal into units that run in their own worktrees
- **Live Kanban board** — each unit's card moves from queued → running → review → merged as the orchestrator reports
- **Stop all** — stop the active run from the board (Sunday asks first)

### 🔮 Proactive Mode
- **Checks on save** — .ts/.js files are checked when you save and the problem count shows in the status bar
- **Idle offer** — after you have been away for a while, if there are errors, Sunday offers once to look into them
- **Audit log** — every check and offer is recorded; open it with "Sunday: Show Proactive Log"
- **Your control** — off by default; nothing is sent to the agent unless you click Ask Sunday

### ☁️ Cloud Async Tasks
- **Fire and forget** — submit a task, get notified when it's done
- **Background execution** — runs via sundayd even with the IDE minimized

### 🎯 Best-of-N Attempts
- **Multiple solutions** — the agent tries N approaches in parallel (varied temperatures and strategies)
- **Comparison view** — pick the winner from a side-by-side diff

### 🎨 Artifacts
- **Interactive output** — agents create live HTML previews, diagrams (Mermaid), and documents
- **Sandboxed rendering** — safe iframe isolation for HTML artifacts

### 🎛️ Mission Control
- **Fleet dashboard** — all running agents in one view: orchestration runs, browser sessions, cloud tasks, scheduled tasks
- **Live status** — 2-second refresh, log tails, Stop/Restart controls

### ⏰ Scheduled Tasks
- **Cron for agents** — "every morning at 9am, check test health and report"
- **Overlap protection** — skips runs that would collide with in-flight work

### 📋 AGENTS.md Support
- **Repo-level instructions** — drop an `AGENTS.md` in your repo root; the agent always follows it
- **Per-directory overrides** — nearest AGENTS.md wins

### 🎨 Style Inference
- **Learns your code style** — indent, quotes, naming conventions from your existing code
- **Auto-applied** — generated code matches your project's style

### 📦 Project Templates
- **One-command scaffolding** — `sunday.initProject` with React+TS, Node API, Python CLI, Next.js templates

### 🎭 Agent Modes
- **Architect** — read-only planning mode
- **Implementer** — full execution mode
- **Reviewer** — read + critique, no writes

### 🔀 PR Automation
- **End-to-end PRs** — agent creates branch, commits, pushes, and opens a PR with generated description
- **Review handling** — fetches review comments for the agent to address

### 🎨 Design-to-Code
- **Image to component** — paste a design screenshot, get framework-matched code (auto-detects React/Vue/etc.)
- **Diff preview** — review before applying

### 🧙 Repo Onboarding Wizard
- **One-command setup** — detects stack, installs deps, creates `.env`, runs dev server
- **Checklist UI** — visual progress through each setup step

### ⌨️ Terminal Command Generation
- **Natural language to shell** — describe what you want, get a safe command (always approval-gated)

### 🗣️ Voice Input
- **Speak your prompt** — microphone input via Web Speech API in the chat panel

### 📊 Usage Dashboard
- **Track your consumption** — per-model token usage, 7-day history, daily limits
- **Inline SVG charts** — no external dependencies

### 🔄 Auto-Update
- **Check for Updates** — in the Help menu, plus automatic check on startup
- **One-click install** — download and launch the installer; no manual re-download needed

### 🤖 Autonomous Agent
- **Multi-step task execution** — describe a feature, the agent plans, codes, and verifies
- **Hierarchical orchestration** — Orchestrator breaks work into parallel units → Feature Agents execute → Verifier checks (max 8 units, overlap detection, budget enforcement)
- **Checkpointing** — an automatic shadow-git snapshot before each agent turn that changes files; restore everything or pick single files

### 🧠 Editor Intelligence
- **Ghost-text autocomplete** — Tab to accept, powered by fast/cheap models
- **Inline edit** (`Ctrl+I`) — select code, describe the change, review the diff
- **Code actions** — Fix, Explain, Generate Tests
- **Smart mentions** — `@file`, `@folder`, `@symbol`, `@selection`, `@terminal`, `@diagnostics`, `@git-diff`, `@web`, `@docs`
- **Next-edit suggestions** — after a rename, offers the next occurrence as CodeLens *(experimental)*
- **Commit message generation** — from your staged diff

### 🌐 Agent Browser
- **Live browser view** — watch the agent browse (2fps screencast)
- **Takeover mode** — grab control mid-task, hand it back when done (pauses screencast for privacy)
- **17 `browser_*` tools** — navigation, snapshots, console, screenshots, walkthroughs
- **Policy-gated** — `file://` and private IPs blocked, new origins need approval

### 🔧 Developer Tools
- **MCP support** — Model Context Protocol servers (stdio + HTTP), namespaced tools
- **Skills system** — reusable prompt + script bundles with trust gating, plus community marketplace
- **Terminal integration** — run commands with approval, auto-explain errors
- **Git integration** — status, diff, log, commit generation
- **Session sync** — end-to-end encrypted session backup across devices (opt-in)

### 💻 Multiple Frontends
| Frontend | Status | Description |
|----------|--------|-------------|
| **VS Code extension** | Tested | Full IDE experience (this repo's primary target) |
| **Sunday IDE** | ✅ Beta | Sunday's own desktop app (Windows/Linux/macOS) — v2.4.0 |
| **CLI** (`sunday`) | Tested | `sunday chat`, `sunday status`, `sunday sessions` |
| **JetBrains plugin** | 🔄 In progress | IntelliJ Platform plugin (Kotlin) |
| **Hosted gateway** | ✅ Live | OpenAI-compatible API, free tier (200 req/day) |

---

## 🚀 Quick Start

### Option 1: Sunday IDE (recommended)

Download the desktop app from the [latest release](https://github.com/Vivek492005/Sunday/releases/latest):

| Platform | Download |
|----------|----------|
| Windows 10/11 (x64) | [Sunday-Setup.exe](https://github.com/Vivek492005/Sunday/releases/latest/download/Sunday-Setup.exe) |
| macOS (Apple Silicon) | [Sunday-mac.dmg](https://github.com/Vivek492005/Sunday/releases/latest/download/Sunday-mac.dmg) — not notarized: right-click the app and choose **Open** the first time |
| Linux (x64) | [Sunday-linux.AppImage](https://github.com/Vivek492005/Sunday/releases/latest/download/Sunday-linux.AppImage) or [Sunday-linux.tar.gz](https://github.com/Vivek492005/Sunday/releases/latest/download/Sunday-linux.tar.gz) |

The installers are not code-signed yet. Each release lists SHA-256 checksums in `SHA256SUMS-desktop.txt`.

**No API keys needed to start!** Open Sunday → click **Sign in with Google** → get **200 free AI requests/day** via the Sunday hosted gateway. That's it.

> **🔄 Staying updated:** about 30 seconds after startup Sunday asks GitHub whether a newer release exists (turn this off in **Settings → Privacy**). You can also run **Sunday: Check for Updates** from the command palette.

<details>
<summary><b>Prefer your own API keys? (BYOK)</b></summary>

```sh
# Get free keys from:
# - OpenRouter: https://openrouter.ai/keys
# - Groq: https://console.groq.com/keys
export OPENROUTER_API_KEY="sk-or-..."
export GROQ_API_KEY="gsk_..."
```

BYOK routes work fully offline with no account required.
</details>

### Option 2: VS Code Extension

1. Download [sunday-agent.vsix](https://github.com/Vivek492005/Sunday/releases/latest/download/sunday-agent.vsix) from the latest release (on Windows, [Sunday-Agent-Setup.exe](https://github.com/Vivek492005/Sunday/releases/latest/download/Sunday-Agent-Setup.exe) installs it for you)
2. Install: `code --install-extension sunday-agent.vsix`
3. Set your API keys (see above)
4. Open VS Code → Sunday Chat view → start building!

### Option 3: CLI Only

```sh
# Build from source (see Develop section)
pnpm --filter @sunday/cli build

# Chat with the agent
sunday chat "refactor the auth module to use JWT"

# Check daemon status
sunday status

# List sessions
sunday sessions
```

---

## ⚙️ Configuration

All settings live under `sunday.*` in VS Code settings (or env vars for CLI):

### Core

| Setting | Default | Description |
|---------|---------|-------------|
| `sunday.provider.order` | `["openrouter", "groq"]` | Provider failover order |
| `sunday.model.default` | `"openrouter:anthropic/claude-3.5-sonnet"` | Default chat model |
| `sunday.model.completion` | `"groq:llama-3.1-8b-instant"` | Fast model for autocomplete |
| `sunday.daemon.idleTimeoutMinutes` | `30` | Daemon idle shutdown (0 = disabled) |
| `sunday.sandbox.mode` | `"off"` | `off` / `docker` / `bubblewrap` |

### Features (experimental)

| Setting | Default | Description |
|---------|---------|-------------|
| `sunday.nextEdit.enabled` | `false` | Next-edit CodeLens suggestions |
| `sunday.backgroundAgents.enabled` | `false` | Detached background runs → PRs |
| `sunday.voice.inputEnabled` | `false` | Microphone input |
| `sunday.voice.outputEnabled` | `false` | Spoken responses |
| `sunday.browser.enabled` | `false` | Agent browser tools |
| `sunday.orchestration.parallel` | `false` | Multi-agent parallel execution |

### Environment Variables

```sh
OPENROUTER_API_KEY="sk-or-..."    # OpenRouter API key
GROQ_API_KEY="gsk_..."            # Groq API key
SUNDAY_DAEMON_IDLE_TIMEOUT_MINUTES="30"  # Override idle timeout
```

> **🔒 Security note:** API keys are read from environment variables only — never from config files. See [docs/SECURITY.md](docs/SECURITY.md).

---

## 📦 Package Layout

This is a pnpm monorepo. Each package is independently versioned and tested.

### Core Agent Stack

| Package | Description | Tests |
|---------|-------------|-------|
| `packages/protocol` | Shared types, JSON-RPC schemas (zod), versioned protocol | 18/18 |
| `packages/gateway` | Provider adapters (OpenRouter, Groq), router, Relay fallback, rate-limit scheduler | 49/49 |
| `packages/sundayd` | The daemon: sessions, agent loop, policy gate, checkpoints, orchestration host | 261/261 |
| `packages/tools` | Tool implementations: `read_file`, `write_file`, `edit_file`, `run_terminal`, git tools | — |
| `packages/context` | Repo map, code chunker, TF-IDF retrieval | — |
| `packages/orchestrator` | Hierarchical multi-agent: plan validation, budget, verifier | 72/72 |

### Intelligence & Capabilities

| Package | Description | Tests |
|---------|-------------|-------|
| `packages/mcp` | Model Context Protocol hub (stdio + Streamable HTTP) | 26/26 |
| `packages/skills` | Skills loader, rule engine, memory with secret refusal | 58/58 |
| `packages/browserd` | Managed browser child process + `browser_*` tools | — |

### Frontends

| Package | Description | Tests |
|---------|-------------|-------|
| `packages/ext-agent` | VS Code extension (esbuild bundle): chat, manager, browser views | 286/286 |
| `packages/ui-chat` | React chat webview | 58/58 |
| `packages/ui-manager` | React Agent Manager webview | — |
| `packages/sunday-cli` | Terminal frontend (`sunday chat/status/sessions`) | 14/14 |
| `packages/jetbrains-plugin` | IntelliJ Platform plugin (Kotlin, Gradle) | 19 (JUnit) |
| `packages/hosted-gateway` | OpenAI-compatible API server with abuse controls | 44/44 |

### Infrastructure

| Package | Description |
|---------|-------------|
| `packages/eval` | Benchmark harness: 14 tasks, fake + live adapters |
| `scripts/` | Build, packaging, and verification scripts |
| `docs/` | Architecture, security, eval, and guides |

**Total: ~1,885 tests**, all passing. See [docs/internal/PROJECT_BLUEPRINT.md](docs/internal/PROJECT_BLUEPRINT.md) for the full phase-by-phase breakdown.

---

## 🛠️ Develop

### Prerequisites

- **Node.js** ≥ 22
- **pnpm** 9 (the repo pins `pnpm@9.15.0`; `corepack enable` picks it up)
- **Git**

### Setup

```sh
# Clone (on Windows, keep long paths on: the deepest file is 193 characters
# below the repo root, so most clone folders hit the 260-character limit)
git clone -c core.longpaths=true https://github.com/Vivek492005/Sunday.git
cd Sunday

# Install (frozen lockfile for reproducibility)
pnpm install --frozen-lockfile

# Build all packages (sequential — parallel tsc OOMs on small VMs)
pnpm -r --workspace-concurrency=1 build

# Test all packages
pnpm -r --workspace-concurrency=1 test
```

### Running the Eval Benchmark

```sh
# Fake-scripted baseline (no API keys needed)
pnpm --filter @sunday/eval eval

# Live-model baseline (needs OPENROUTER_API_KEY or GROQ_API_KEY)
pnpm --filter @sunday/eval eval:live-baseline
```

### Project Conventions

- **Reuse VS Code's backend, not its UI** — the IDE bundles VS Code's language servers, js-debug, ripgrep and file watcher unmodified and talks to them over LSP and DAP; the editor shell is Sunday's own
- **Sequential builds** — `pnpm -r --workspace-concurrency=1` (parallel OOMs on 2-vCPU VMs)
- **API-first** — no local model loading; Ollama is roadmap, not default
- **One-time PATs** — GitHub tokens are used once via env vars, never stored

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full guide.

---

## 📚 Documentation

| Doc | Description |
|-----|-------------|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System design, data flow, component boundaries |
| [docs/adr/](docs/adr/) | Architecture Decision Records — why each major choice was made |
| [docs/GLOSSARY.md](docs/GLOSSARY.md) | Project vocabulary defined in one place |
| [docs/FAQ.md](docs/FAQ.md) | Common questions: privacy, local models, vs Copilot/Cursor |
| [docs/internal/PROJECT_BLUEPRINT.md](docs/internal/PROJECT_BLUEPRINT.md) | Complete phase-by-phase project history |
| [docs/internal/PHASE8.md](docs/internal/PHASE8.md) | Phase 8 features in detail |
| [docs/SECURITY.md](docs/SECURITY.md) | Threat model, security practices |
| [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) | STRIDE-lite analysis, 12 findings |
| [docs/PRIVACY.md](docs/PRIVACY.md) | Data handling, local-only mode |
| [docs/PERFORMANCE.md](docs/PERFORMANCE.md) | Benchmarks, soak test methodology |
| [docs/EVAL.md](docs/EVAL.md) | Eval harness, pass targets |
| [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md) | A11y audit + human test checklist |
| [docs/internal/PHASE8_DAEMON_PLAN.md](docs/internal/PHASE8_DAEMON_PLAN.md) | Daemon lifecycle, autostart, idle shutdown |
| [docs/maintainers/RELEASE_GATES.md](docs/maintainers/RELEASE_GATES.md) | 1.0-beta release gate tracking |
| [docs/maintainers/NAMING.md](docs/maintainers/NAMING.md) | AURORA → SUNDAY rename mapping |

---

## 🗺️ Roadmap

### 1.0.0-beta.1 (shipped ✅)
- [x] 8/11 release gates with concrete evidence
- [x] Build gate — CI green on 3 platforms (Linux, macOS, Windows)
- [x] Full IDE installers (Windows/macOS/Linux)
- [x] Zero-config free tier — hosted gateway live, Google sign-in, 200 req/day
- [x] 5 productivity features — Second Brain, Self-Improving Agent, Swarm UI, Proactive Mode
- [x] 18 competitive features — artifacts, mission control, best-of-N, AGENTS.md, and more
- [x] Auto-update — Check for Updates + one-click install
- [x] Accounts & entitlements — Basic/Smart/Pro plan foundation (Phase 9.a/9.b)
- [x] P0 + P1 security hardening
- [ ] Accessibility gate — human screen-reader sign-off (pending)
- [ ] Human verification steps (pcap, soak, live eval, QA ritual)

### 1.0 (planned)
- [ ] Beta feedback incorporation
- [ ] JetBrains plugin compile + publish
- [ ] Daemon Stage 4 re-implementation (idle shutdown, autostart)
- [ ] Installer code signing
- [ ] Terms of Service + Privacy Policy published

### Future (on demand signal)
- [ ] Billing integration — Paddle checkout, Smart/Pro subscriptions (Phase 9.c)
- [ ] Managed model gateway — paid provider routes (Phase 9.d)
- [ ] Ollama local model support (optional, not default)
- [ ] Next-edit LLM re-ranker (currently heuristic)

---

## 🤝 Contributing

We welcome contributions! Please see [CONTRIBUTING.md](CONTRIBUTING.md) for:

- Code style and conventions
- How to run tests
- How to submit PRs
- The `// SUNDAY(P-xxx)` patch marker system

---

## 📄 License

Apache-2.0 — see [LICENSE](LICENSE). Copyright (c) 2026 Sunday.

Everything Sunday bundles keeps its own license. [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) lists each part; the installer puts it next to the app with Sunday's own `LICENSE.txt`, and **Help > Third-Party Notices** opens it.

---

## 🙏 Acknowledgments

Built on the shoulders of giants:
- [Electron](https://www.electronjs.org) (MIT), with Chromium and Node.js — the desktop app
- [Monaco editor](https://github.com/microsoft/monaco-editor) and the VS Code toolchain — tsserver, Pyright, js-debug, the HTML/CSS/JSON language servers, ripgrep packaging, TextMate grammar support (MIT / Apache-2.0, Microsoft)
- [xterm.js](https://xtermjs.org) and [node-pty](https://github.com/lydell/node-pty) — the terminal; [React](https://react.dev) — the interface (MIT)
- [Open VSX](https://open-vsx.org) (Eclipse Foundation) — the extension registry
- [Ruff](https://github.com/astral-sh/ruff), [Prettier](https://prettier.io), [ESLint](https://eslint.org), [Stylelint](https://stylelint.io), [CSpell](https://cspell.org) and the other tools listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)
- [OpenRouter](https://openrouter.ai), [Groq](https://groq.com), [Google AI Studio](https://aistudio.google.com) and [Ollama](https://ollama.com) — model providers

VS Code and Visual Studio are trademarks of Microsoft. Sunday is not affiliated with or endorsed by Microsoft. Microsoft's own extensions (Pylance, C/C++, C# Dev Kit, Remote) are licensed only for Microsoft's products; [what Sunday uses instead](docs/MICROSOFT_EXTENSIONS.md).

---

<p align="center">
  <b>☀️ Sunday</b> — <i>Build at the speed of thought.</i>
</p>
