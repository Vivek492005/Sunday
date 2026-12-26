# Security Policy

## Supported versions

| Version | Status |
|---|---|
| `sunday-agent` 1.0.0-beta.1 (full IDE beta) | Supported — latest release line |
| `sunday-agent` 0.1.x (extension-first dev preview) | Supported — security fixes backported |
| Pre-0.1.0 / unreleased main | Not supported — upgrade to the latest release |

Security fixes land in a patch release on `main`, then a tagged rebuild
(`windows-package` workflow) and a new signed release asset. Bundled VS Code
components (tsserver, Pyright, js-debug, ripgrep, @parcel/watcher) are pinned
dependencies; a security fix in one of them ships as a version bump.

## Reporting a vulnerability

**There is no bug bounty.** Please disclose privately first.

1. Use GitHub's private vulnerability reporting:
   [Report a vulnerability](https://github.com/Vivek492005/Sunday/security/advisories/new) (Security tab → Advisories). Only you
   and the maintainers see the report. If you cannot use it, open an issue
   titled `[security]` with no details and ask for a private channel.
2. Include: steps to reproduce, expected vs actual behavior, the Sunday
   version (extension version from the VS Code Extensions view, or the
   release tag).
3. We aim to acknowledge within 7 days and to ship a fix or a documented
   mitigation within 30 days for high/critical findings.

Do **not** open public proof-of-concept exploits against other users'
machines, and do not run scanners against infrastructure you do not own.

## Security boundaries

### Trusted

- **The extension host and the `sunday-agent` extension code.** Bundled
  from this repo's tagged commits; the Windows installer is built on
  GitHub Actions from the release tag — verify the tag matches before
  installing.
- **`sundayd` / `browserd` sidecars.** Spawned by the extension from the
  bundled `sundayd/sundayd.mjs` (or the explicit `sunday.sidecar.path`
  override). The JSON-RPC handshake (`sunday/hello`) negotiates the protocol
  version; a mismatch refuses to connect (`ProtocolMismatchError`) instead
  of talking to a foreign daemon.
- **User-approved tools.** Every tool call passes through the policy gate
  (`packages/sundayd/src/policy.ts`): tools are allow/deny-listed per
  autonomy level, and dangerous tools (`run_terminal`, `browser_*`, MCP
  tools, `remember`) require explicit approval before they run.

### Untrusted

- **Model output.** The model is untrusted input. Tool calls proposed by the
  model are JSON-Schema validated, workspace-confined, and policy-gated;
  approval prompts show the exact command/file diff before execution.
- **MCP servers.** Third-party code. They run out-of-process (stdio or
  Streamable HTTP), get a per-server tool cap, are listed as `mcp__server__tool`,
  and dangerous MCP tools are denied until approved per daemon session.
  MCP config secrets (`secret:<key>` in `mcp.json`) are pre-resolved from
  VS Code SecretStorage — never written into `mcp.json` or logs.
- **Tool outputs.** Terminal output, web pages, file contents are treated
  as data, never as instructions. (Injection defence is tracked as a
  hardening workstream; see `docs/maintainers/RELEASE_GATES.md` for status.)
- **Web content in the agent browser.** `file://` URLs are blocked, private
  IP ranges are blocked, and the first navigation to a new origin requires
  approval. The agent browser never touches the user's real browser
  profile or stored passwords.
- **Workspace files.** Skills, rules, and workspace config load only from
  trusted workspaces. Opening an untrusted workspace caps agent autonomy
  (the `sunday.workspace.trust` command gates MCP/skill loading).
- **A project's formatter setup.** The IDE's built-in Prettier reads a
  project's settings-only config (`.prettierrc` JSON/YAML/TOML, the
  `prettier` key in `package.json`) and `.prettierignore` itself, before
  Prettier sees them. A script config, a shared config package, plugins and
  the project's own Prettier are code: they run only after the user allows
  that folder in a dialog the main process shows, and then in a separate
  worker process without credential-like environment variables. The list of
  allowed folders is `prettier-allowed-folders.json` in the user data folder;
  "Prettier: Forget Folders Allowed to Run Code" clears it and restarts the
  worker.
- **A project's ESLint.** The IDE never runs a project's ESLint, its config
  or its plugins until the user allows that folder (the status bar shows
  "ESLint: allow?", and the dialog comes from the main process); fix on save
  never asks. Once allowed, the project's own ESLint runs in a separate
  worker process without credential-like environment variables. The list is
  `eslint-allowed-folders.json` in the user data folder; "ESLint: Forget
  Folders Allowed to Run ESLint" clears it and restarts the worker.
- **A project's Stylelint.** The same rule as ESLint: the IDE never runs a
  project's Stylelint, its config, shared configs or plugins until the user
  allows that folder ("Stylelint: allow?" in the status bar, the dialog from
  the main process); fix on save never asks. Once allowed, it runs in its own
  worker process without credential-like environment variables. The list is
  `stylelint-allowed-folders.json` in the user data folder; "Stylelint:
  Forget Folders Allowed to Run Stylelint" clears it and restarts the worker.
- **A project's Tailwind CSS.** Tailwind's language server loads the
  project's tailwindcss package and its config (tailwind.config.js, or the
  CSS that imports Tailwind), which runs the project's code. The IDE starts it
  only in a Tailwind project and only once the user allows the folder
  ("Tailwind CSS: allow?" in the status bar, the dialog from the main
  process; `tailwind-allowed-folders.json`); the main process refuses to
  start it otherwise, whatever the renderer asks. Its process gets Sunday's
  environment without credential-like variables. The Compose service runs
  no project code; its `telemetry/event` notifications go no further than
  the IDE.
- **Schema downloads for YAML files.** A YAML file can name any schema URL,
  so a cloned repository could try to make Sunday call a router or a cloud
  metadata service. The YAML server is told to ask Sunday for every schema
  file (`vscode/content`), and the main process downloads it only over https
  with the certificate checked, with no user name or password in the URL,
  never from localhost or a private, link-local or other non-public address
  (checked for the name and again for every redirect), at most 16 MB in
  20 seconds (`packages/sunday-ide/electron/schemaFetch.ts`). The YAML server
  fetches SchemaStore.org's catalog itself, with certificates checked
  (Sunday answers `http.proxyStrictSSL: true`). Settings > Download schemas
  turns all of it off. Known gap: a host whose DNS answer changes between
  Sunday's check and the download (DNS rebinding) is not caught.

## Key practices

- **Approvals.** Destructive, out-of-policy, or network-crossing actions
  require explicit user approval. Approvals are per action, shown with full
  detail (command text, file diff), and never pre-granted silently.
- **Secret storage.**
  - Provider API keys (`OPENROUTER_API_KEY`, `GROQ_API_KEY`) live in the
    **process environment** of the VS Code / `sundayd` process. They are
    never written to session files, checkpoints, logs, or the repo.
  - MCP secrets live in **VS Code SecretStorage** (via the
    `Sunday MCP: Store Secret…` command) and are handed to `sundayd` as
    `SUNDAY_MCP_SECRET_*` env vars — in-memory only, never persisted.
- **Workspace trust.** `sundayd` confines every file tool to the workspace
  root (path traversal rejected); skills/rules/MCP servers load from a
  workspace only after the user trusts it.
- **Checkpoints.** Shadow-git checkpoints live outside the user's repos
  (`~/.sunday/…`); agent undo never rewrites project history silently;
  merges are `--no-ff` and conflicts abort loudly.
- **Supply chain.** Dependencies are pinned in `pnpm-lock.yaml`. No new
  runtime dependencies may be added without review (the 1.0-beta
  constraint set forbids unreviewed additions).
- **Terminal proxy.** Commands run with a timeout; on timeout the whole
  process tree is killed (SIGKILL on the group; `taskkill /T /F` on
  Windows) — no orphaned grandchildren.

## Audit history

Past reviews, newest first. Each lists its findings and what happened to them.

| Report | What it covers |
|---|---|
| [Adversarial agent audit, 2026-10-07](audit/SECURITY_AUDIT_2026-10-07.md) | Worst-case analysis of the agent: injection, tool abuse, escapes |
| [Finding dispositions, 1.0-beta](audit/SECURITY_DISPOSITIONS_1.0-beta.md) | Status of each SEC-xx finding: fixed, deferred or accepted, and why |
| [Privacy audit, 2026-10-07](audit/PRIVACY_AUDIT_2026-10-07.md) | Data flows, retention and redaction |
| [Telemetry, update and dependency audit, 2026-10-07](audit/telemetry-update-dependencies-audit-2026-10-07.md) | Outbound connections from telemetry, auto-update and dependencies |
| [Dependency audit, 0.1.0](audit/SECURITY_AUDIT_dependencies-0.1.0.md) | npm advisories at the 0.1.0 hardening pass |

The threat model with the current finding table is in [THREAT_MODEL.md](THREAT_MODEL.md).

## Out of scope for this policy

- Vulnerabilities inside bundled third-party components (tsserver, Pyright,
  js-debug, ripgrep, @parcel/watcher) are their upstream's responsibility;
  Sunday's part is shipping the fixed version promptly.
- Social engineering of the user (e.g. tricking them into approving a
  malicious command) — approvals show full detail, but the user is the
  final check.
