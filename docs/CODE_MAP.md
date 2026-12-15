# Code map

Where things live, and where to start when you want to change something.
For *why* the pieces are split this way, read [ARCHITECTURE.md](ARCHITECTURE.md).

## One request, end to end

```
Sunday IDE (packages/sunday-ide)          VS Code + extension (packages/ext-agent)
  src/components/Agent/AgentPanel.tsx       chatView.ts → daemon-connector.ts
  electron/daemonClient.ts                          │
            └───────────────┬───────────────────────┘
                            ▼  JSON-RPC (shapes in packages/protocol)
                 sundayd  (packages/sundayd)
                   daemon.ts      – methods, sessions, settings
                   loop.ts        – the agent loop: prompt → model → tool calls
                   policy.ts · taint.ts · injection-firewall.ts · credential-gate.ts
                            │                     │
             model calls ▼                        ▼ tool calls
         packages/gateway                 packages/tools  (files, search, terminal, git)
         (OpenRouter, Groq, router,       packages/browserd (browser), packages/mcp (MCP servers)
          relay fallback)                 packages/context  (repo map, index, retrieval)
```

## Packages

| Package | What it is |
|---|---|
| `sunday-ide` | The Electron IDE shell: React UI in `src/`, main process in `electron/`. Monaco is only the editor engine. |
| `ext-agent` | The VS Code extension (`sunday-agent`): chat UI glue and tools that need the VS Code API. |
| `sundayd` | The agent daemon. Every front end talks to it. Holds the loop, the safety guards, sessions and checkpoints. |
| `protocol` | Every JSON-RPC method with zod schemas, shared by both ends. Change a method here first. |
| `gateway` | Model providers (OpenAI-compatible streaming), model registry, router and relay fallback. Keys come from the environment. |
| `hosted-gateway` | Optional hosted gateway with accounts, quotas and the update-check endpoint. |
| `tools` | Built-in agent tools. All file access is confined to the workspace root (`paths.ts`). |
| `context` | Repo map, indexer and retrieval used to build prompts. |
| `mcp` | MCP client hub: server lifecycle, namespaced tools, `tool_search`. |
| `browserd` | Browser controller in its own process (`browser/*` methods). |
| `orchestrator` | Multi-agent orchestration (plans, sub-agents). |
| `skills` | Skills, rules and memory loaders (summaries first, full text on demand). |
| `hooks` | User hooks and policy-as-code. |
| `org` | Signed organisation policy bundles and audit export. |
| `sunday-cli` | Terminal front end for the daemon. |
| `ui-chat`, `ui-manager` | Webview UIs used by the VS Code extension. |
| `eval` | Benchmark harness, task packs, scoreboard, publishing. See [EVAL.md](EVAL.md). |
| `jetbrains-plugin` | Basic JetBrains plugin (Kotlin). |

There is no vendored VS Code tree any more: the IDE bundles VS Code's backend
pieces as pinned dependencies (see [ADR-007](adr/ADR-007-bundle-vscode-backend-not-fork.md)).

## Where to change…

| You want to… | Start in |
|---|---|
| change what the agent is told | `packages/sundayd/src/system-prompt.ts` |
| change how the agent loops, retries or stops | `packages/sundayd/src/loop.ts` |
| add a built-in tool | `packages/tools/src/` (implementation, registered in `createDefaultRegistry`); daemon-only tools are wired in `packages/sundayd/src/agent-tools.ts` |
| change what is allowed or asks for approval | `packages/sundayd/src/policy.ts`, `taint.ts`, `injection-firewall.ts` |
| add a model or provider | `packages/gateway/src/` and `docs/PROVIDER_SETUP.md` |
| add a daemon method | `packages/protocol/src/` first, then `packages/sundayd/src/daemon.ts` |
| change the IDE screen | `packages/sunday-ide/src/components/` |
| add an IDE setting | `electron/main.ts` (`SundaySettings`), `electron/preload.ts`, `src/services/settingsService.ts`, `src/components/Settings/SettingsModal.tsx` |
| change auto-update | `packages/sunday-ide/electron/updateManager.ts` |
| add an eval task | `packages/eval/src/tasks.ts` (main pack) or `security-tasks.ts` (E5) |
| change a feature's status | `docs/features.json`, then `node scripts/features.mjs` |
| change the website | `landing/src/`, then `node landing/scripts/build.mjs` |

## Checks to run before pushing

| Change | Command |
|---|---|
| any package | `pnpm -r build && pnpm -r test` |
| IDE behaviour | `pnpm --filter @sunday/ide feature-check` (launches the real app) |
| eval | `pnpm --filter @sunday/eval test` |
| docs | `node scripts/check-doc-links.mjs` |
| feature list | `node scripts/features.mjs --check` |
