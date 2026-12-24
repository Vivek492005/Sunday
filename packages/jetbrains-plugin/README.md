# Sunday Agent — JetBrains Plugin

Sunday's agent inside IntelliJ IDEA, PyCharm, WebStorm and other IntelliJ
Platform IDEs (build 241 to 251.*, i.e. 2024.1 to 2025.1).

## What it does

- **Sunday tool window** (right side): chat with the Sunday agent, streamed as
  it answers.
  - **New chat**, **Earlier chats** (reopen a past conversation) and a
    **Model** picker (Auto, or any model that can use tools) sit above it.
  - **Send** becomes **Stop** while Sunday is answering.
  - After a request that changed files, a bar names them, with **Review**
    (a diff per file against the IDE's Local History) and **Undo** (the daemon
    puts the files back from the checkpoint it took before the request).
  - When the daemon's loop guard pauses a request, the chat says so.
- **Open Sunday Chat** (`Tools` menu, `Ctrl+Alt+Shift+O`; `Cmd+Alt+Shift+O`
  on macOS). `Ctrl+Alt+S` is IntelliJ's Settings, so the plugin no longer
  uses it.
- **Send Selection to Sunday** (editor menu, `Ctrl+Alt+G`): sends the selection
  (or the current line) to the chat as a code block.
- **Explain Code with Sunday** (editor menu).
- **Settings > Tools > Sunday**: the daemon path and whether to show the token
  count after each reply.
- **Status bar item**: shows whether Sunday is connected; click it to open the
  chat.

All of it runs on the **shared per-user sundayd daemon**, the same one the
Sunday app, the VS Code extension and the `sunday` CLI use, over the existing
socket protocol (NDJSON JSON-RPC on `~/.sunday/sundayd.sock`, or a named pipe
on Windows).

## Which daemon it starts

When no daemon is listening, the plugin starts one. It uses the first of:

1. the path in Settings > Tools > Sunday;
2. the `SUNDAY_DAEMON_PATH` environment variable;
3. the daemon inside an installed Sunday app (Windows: `%LOCALAPPDATA%\Programs\Sunday`
   or `%ProgramFiles%\Sunday`; macOS: `/Applications` or `~/Applications`),
   run by the app's own executable as plain Node, so nothing else needs
   installing;
4. `sundayd` on `PATH`.

A path ending in `.js`, `.cjs` or `.mjs` is run with `node`. The daemon never
inherits workspace trust or the agent browser switch from the IDE's
environment: trust is raised only with the daemon's boot token.

## Architecture

```
packages/jetbrains-plugin/src/main/kotlin/com/sunday/agent/
├── daemon/
│   ├── DaemonPaths.kt        # socket path conventions (mirrors @sunday/protocol)
│   ├── DaemonCommand.kt      # which daemon to start, and its environment
│   ├── DaemonTransport.kt    # unix socket (POSIX) / named pipe (Windows)
│   ├── SundayDaemonClient.kt # connect (single-flight) + hello + request/notify
│   ├── DaemonRequests.kt     # every request the plugin sends, in one place
│   ├── DaemonModels.kt       # parsing of sessions, models, checkpoints, changes
│   └── JsonRpc.kt            # NDJSON framing + chat/event parsing
├── services/
│   └── SundayProjectService.kt # per-project client, session, checkpoint, undo
├── settings/                   # Settings > Tools > Sunday
├── statusbar/                  # connection status item
├── toolwindow/
│   ├── SundayToolWindowFactory.kt
│   └── ChatPanel.kt            # Swing chat UI
└── actions/
    └── SundayActions.kt        # open chat / send selection / explain code
```

Protocol flow for one request:

1. `connect()`: attach to the live daemon socket, or win the lockfile mutex
   (`~/.sunday/sundayd.lock`) and start the daemon with `--socket`.
2. `sunday/hello`: `{protocolVersion: 1, client: {name, version, os}}`.
3. `daemon/configure`: `{workspaceRoot}` for the open project (no trust claim).
4. `session/create` once per chat, then `checkpoint/create` before each
   `chat/send`. The answer streams back as `chat/event` notifications
   (`text-delta`, `tool-call`, `loop-guard-paused`, `turn-end`, …).
5. After the turn, `checkpoint/changes` lists the files changed since the
   checkpoint; **Undo** is `checkpoint/restore` with those paths.

On Windows the named pipe is opened for overlapped I/O
(`AsynchronousFileChannel`). A pipe opened for plain synchronous I/O lets
Windows run one call on it at a time, so the reader thread waiting for the
daemon would block every write, and the first request would never leave.

## Build and test

Needs JDK 17 and Gradle 8.10.2 (the IntelliJ Platform Gradle plugin downloads
the IDE it builds against, about 1 GB, on the first run).

```bash
cd packages/jetbrains-plugin
gradle buildPlugin   # build/distributions/sunday-jetbrains-plugin-0.2.0.zip
gradle test          # JUnit 5
```

Install in your IDE with **Settings > Plugins > ⚙ > Install Plugin from Disk**,
then restart and open **Tools > Open Sunday Chat**.

| Test class | What it covers | Where it runs |
|---|---|---|
| `DaemonPathsTest` | socket and lock paths | everywhere |
| `DaemonCommandTest` | which daemon is started, and its environment | everywhere |
| `DaemonRequestsTest` | the params of every request the plugin sends | everywhere |
| `DaemonModelsTest` | parsing of sessions, models, checkpoints and changes | everywhere |
| `JsonRpcTest` | framing, chat events, protocol version | everywhere |
| `NamedPipeTransportTest` | the Windows transport against a real named pipe (Node plays the daemon) | Windows with Node |
| `DaemonLiveTest` | a real agent request against the Sunday app's daemon and a scripted model: checkpoint, file write, changes bar text, undo, earlier chats, export | only when `SUNDAY_JB_LIVE_APP` (path to `Sunday.exe`) and `SUNDAY_JB_FAKE_GATEWAY` (path to `packages/sunday-ide/scripts/fake-model-gateway.mjs`) are set |

CI (`.github/workflows/jetbrains-plugin.yml`, Ubuntu) builds the plugin and runs
the tests that run everywhere.

## Limitations

- A file Sunday **creates** is not listed in the changes bar, so Review and
  Undo do not cover it: the daemon lists changes with `git diff`, which sees
  only files git already tracks.
- On Linux the plugin does not look for an installed Sunday app; set the
  daemon path or put `sundayd` on `PATH`.
- The chat is Swing text, not a webview: no markdown rendering, inline edit
  or completions (those are in the Sunday app and the VS Code extension).
- No panels for MCP servers or skills; the daemon has them, the plugin does
  not show them yet.
- No voice input.
- The new shortcut was checked against IntelliJ IDEA Community's keymaps and
  bundled plugins, not against IntelliJ IDEA Ultimate's.
- `until-build` is `251.*`; raise it after testing newer IDEs.

## Protocol compatibility

`JsonRpc.PROTOCOL_VERSION = 1` must track `packages/protocol/src/version.ts`
(`PROTOCOL_VERSION`). The test `protocol version matches sundayd` pins the
value, so a drift fails loudly.
