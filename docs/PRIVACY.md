# Sunday Privacy

## What leaves the machine, and when

Sunday is local-first by construction. Network traffic happens only in
these cases — all of them caused by an explicit user action:

1. **Model provider API calls** — when you run a chat turn, an inline
   completion, an inline edit, a commit-message generation, or any other
   agent task, sundayd calls your configured provider (OpenRouter and/or
   Groq, API-first per the build decisions). The request carries the prompt,
   conversation/tool context the model needs, and nothing else. API keys
   come from your environment (`OPENROUTER_API_KEY` / `GROQ_API_KEY`) —
   your keys, your accounts (BYOK). No Sunday-operated server is in the
   path; there is no Sunday account and no Sunday cloud.
2. **MCP servers you configured** — local stdio servers you listed in
   `.sunday/mcp.json`; a Streamable-HTTP MCP server you configured would
   be contacted when one of its tools runs. Your config, your servers.
3. **The agent browser (opt-in)** — only when `sunday.browser.enabled` is
   true and the agent uses a `browser_*` tool does Chromium traffic leave
   the machine, to the pages the agent visits.
4. **Commands the agent runs** — `run_terminal` with sandbox mode `off`
   runs on your host with your network; `docker`/`bubblewrap` modes
   disable networking entirely (see `docs/SANDBOX.md`).

## What never happens

- **No telemetry.** There is no analytics, usage reporting, or crash
  reporting.
- **One update check, which you can turn off.** About 30 seconds after
  startup, Sunday asks whether a newer version exists, sending only your
  platform and version number. Turn it off under **Settings → Privacy →
  Check for updates on startup**, or set `SUNDAY_NO_UPDATE_CHECK=1`
  (extension: `sunday.update.checkOnStartup`).
- **Schemas for YAML files you open, which you can turn off.** When you
  open a YAML file, the built-in YAML server downloads SchemaStore.org's
  public schema catalog (once per run), then the schema that matches
  the file (GitHub Actions, Docker Compose, Kubernetes, …) or the URL the
  file names in a `# yaml-language-server: $schema=` comment. Only those
  public URLs are requested: no file contents, no account. Downloads are
  https only with certificates checked, and never go to a private or
  loopback address (`packages/sunday-ide/electron/schemaFetch.ts`).
  Turn them off under **Settings → Language → Download schemas**.

  These two are the only requests Sunday makes on its own.
- **No license/activation calls.** There is no license server.
- **Idle means silent.** Booting sundayd, opening the extension, indexing
  the workspace, loading skills/rules/MCP config — none of this touches
  the network.

This is enforced by test, not just by convention: see below.

## What's stored where

Everything lives on your machine:

| Location | Contents |
|---|---|
| `~/.sunday/` | Sessions, orchestration state (`orchestrations/`), browser session media (`browser-sessions/`), MCP user config, memory/skills data (`remember` tool), checkpoints. |
| `<workspace>/.sunday/` | Workspace MCP config (`mcp.json`), orchestration artifacts. |
| Your shell environment | API keys (`OPENROUTER_API_KEY`, `GROQ_API_KEY`, `SUNDAY_MCP_SECRET_*`); never written to disk by Sunday. |

File tools are confined to the workspace root; `remember`-style memory
refuses to store secrets.

## Local-only mode

You can run Sunday with no hosted provider at all:

- Point the gateway at a local model server (Ollama or any
  OpenAI-compatible endpoint on `localhost`) — chat, edit, and agent
  turns work end to end with zero traffic leaving the machine.
- Everything else degrades gracefully rather than phoning home: with no
  provider keys configured, model calls fail with a clear "missing API
  key" error instead of falling back to some default cloud.

What degrades offline: YAML files lose their schema checks (with the
update check and schema downloads off, Sunday makes no request on its own), so "offline" is the default posture — only the provider calls you trigger need the
network, and with a local model even those stay on loopback.

## Evidence: the idle-silent test

`packages/sundayd/src/privacy-idle.test.ts` boots the real daemon surface
— the production OpenRouter/Groq provider registry, the full Part-A tool
surface, the MCP hub with an empty workspace config — with `globalThis.fetch`
stubbed by a recording spy, then asserts **zero** fetch calls:

1. on daemon boot with no user task (letting timers settle), and
2. after a non-model RPC round-trip (`session/list`).

The only network surface in the daemon is `fetch` in
`packages/gateway/src/openai-compatible.ts` (provider chat/completions),
which fires exclusively from user-initiated model calls. If a future
change adds any startup/telemetry/update-check fetch, this test fails.

---

To check this yourself with a real packet capture, follow
[audit/PRIVACY_PCAP.md](audit/PRIVACY_PCAP.md). `scripts/privacy-pcap.mjs` automates the idle part.

## Data retention (P1-2)

| Data | Location | Retention | Delete |
|---|---|---|---|
| Chat sessions | `~/.sunday/sessions/*.json` (0600) | 30 days | `session/delete` RPC |
| Orchestration runs | `~/.sunday/orchestrations/*.json` (0600) | 30 days | Delete files |
| Workspace checkpoints | `~/.sunday/workspaces/*/checkpoints.git` (0700) | Forever (manual) | Delete directory |
| File index | `~/.sunday/index/*.json` (0600) | Until re-indexed | Delete files |
| Browser recordings | `~/.sunday/browser-sessions/*/media/` (0700) | Forever (manual) | Delete directory |

Set `SUNDAY_RETENTION_DAYS` to change the automatic purge window (default
`30`; `0` = keep forever). The sweep runs on daemon start and uses file
modification time.

## Secret redaction

All outbound prompt content passes through a secret redactor before
reaching any AI provider. Patterns covered: `sk-or-v1-` (OpenRouter),
`gsk_` (Groq), `sk-proj-` (OpenAI), JWT, `AKIA*` (AWS), GitHub tokens,
high-entropy `KEY=value` pairs. Credential files (`.env`, `*.pem`,
`id_rsa`, `*.key`) are never indexed and require approval to read.

This is best-effort defense in depth — always review sensitive content
before sharing it with any AI provider.

## Hosted gateway (zero-config tier)

When you sign in with GitHub/Google/Microsoft:

- Your OAuth token is verified live against the provider (5-minute cache,
  never persisted server-side).
- Per-request audit log: timestamp, anonymized key (`gh:12345`), model,
  token counts. **No prompts, responses, or file contents are logged.**
- Daily quota: 200 requests, resets at UTC midnight.
- Sign-out revokes **both** access and refresh tokens.

## Relay transparency (P1-4)

If a provider rate-limits (429) and Sunday automatically switches to
another provider, this is:

1. Logged server-side: `[sunday gateway] relay failover: X -> Y (reason)`.
2. Surfaced in the response metadata (`relay: { from, to, reason }`).
3. Never silent — there is no hidden provider switching.

To opt out of automatic failover to specific providers:
`SUNDAY_RELAY_FAILOVER_OPTOUT=groq,ollama` (comma-separated).

## Former third-party connection: webview CDN (P1-5)

The VS Code fork's `product.json` pointed webviews at Microsoft's
`vscode-cdn.net`. That fork was removed in December 2026. The Sunday IDE
loads scripts only from its own bundle (its Content-Security-Policy is
`script-src 'self' 'wasm-unsafe-eval'`: the second part lets it compile
the Oniguruma WebAssembly that colours languages from extensions, which
ships inside Sunday, and allows no JavaScript `eval`). When the Sunday
extension runs inside VS Code,
webviews follow that editor's own settings.
