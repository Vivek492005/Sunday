# Changelog

All notable changes to Sunday. Versions follow semver.

Full release notes: [3.2.1](docs/releases/3.2.1.md) · [3.2.0](docs/releases/3.2.0.md) · [3.1.0](docs/releases/3.1.0.md) · [3.0.1](docs/releases/3.0.1.md) · [3.0.0](docs/releases/3.0.0.md) · [2.8.0](docs/releases/2.8.0.md) · [2.7.1](docs/releases/2.7.1.md) · [2.7.0](docs/releases/2.7.0.md) · [2.6.0](docs/releases/2.6.0.md) · [2.5.1](docs/releases/2.5.1.md) · [2.5.0](docs/releases/2.5.0.md) · [2.4.0](docs/releases/2.4.0.md) · [2.3.0](docs/releases/2.3.0.md) · [2.2.0](docs/releases/2.2.0.md) · [1.0.0](docs/releases/1.0.0.md) ·
[1.0.0-beta.1](docs/releases/1.0.0-beta.1.md) ·
[1.0-beta draft (superseded)](docs/releases/1.0-beta-draft.md).
IDE builds after 1.0.0 (`sunday-ide-v2.x`) are described on
[GitHub Releases](https://github.com/Vivek492005/Sunday/releases).

## 3.2.1 — 2027-01-01

NVIDIA Nemotron models (three more free, four paid on your own OpenRouter key), prices checked against OpenRouter on 2027-01-01, and an orchestration verifier that gets the project's real test results. [Release notes](docs/releases/3.2.1.md).

### Added
- **NVIDIA Nemotron models.** Three more free models that can use tools, for everyone signed in: Nemotron 3.5 Super VL, Nemotron 3.5 Lightning and Nemotron 3 Nano Omni (next to Nemotron 3 Ultra). Your own OpenRouter key adds four paid ones: Nemotron 3.5 Super VL ($0.15 / $0.47), Nemotron 3.5 Lightning ($0.05 / $0.16), Nemotron 3 Ultra ($0.3 / $1.2) and Nemotron 3 Super ($0.075 / $0.4), so the key now adds 18 paid models.

### Changed
- **The orchestration verifier now has the project's real test results.** Sunday finds the project's test command (a `test` script in package.json, run with the package manager its lockfile names, or Cargo, Go, pytest, Maven or Gradle) and runs it twice per unit: on the untouched worktree before the Feature Agent starts, and after each attempt. Tests that passed before and fail after fail the attempt on their own, and the Feature Agent gets the failing output; the verifier model is not asked. Tests that already failed before the change go to the verifier as context and do not block. The final check of a parallel run compares the workspace's tests before and after the merge the same way.
- The tests run through the same policy gate and sandbox as the agent's `run_terminal`, with the same secret-free environment and 300-second limit: until you approve `run_terminal`, the verifier is told the tests were **not run** and why, never that they passed. The verifier's instructions no longer claim it can run commands.
- **Model prices checked against OpenRouter on 2027-01-01.** DeepSeek V4.1 Flash now costs $0.15 / $0.6 per million tokens (Sunday showed $0.01 / $0.21) and Mistral 5 Flash $0.084 / $0.24. Prices under $1 show three decimals, so $0.084 no longer reads as $0.08.

### Fixed (hosted service, live since 2027-01-01)
- **Sunday's hosted service lists only the models its chat accepts.** Its `/v1/models` used to name every model it knew, paid ones included, though chat serves only free models (unless the operator sets an allowlist), so an app could offer a model it would then be refused. It now applies the same rule as chat.

## 3.2.0 — 2026-12-30

Connect Gemini in Settings, checked with Google before the key is saved; the installer and the VS Code extension carry Sunday's licence and third-party notices. [Release notes](docs/releases/3.2.0.md).

### Added
- **Connect Gemini** in Settings → AI models: a guided step for a Google AI Studio key. **Open AI Studio** opens Google's key page; after **Create API key** and **Copy** there, **Paste key and connect** reads the clipboard (in the main process, only on click) and asks Google for the key's models before saving it encrypted. A key Google refuses is not saved, and the reason is shown; on success Settings says how many Gemini models the key brought. A typed or pasted Gemini key is now checked the same way.
- **Licence and notices ship with Sunday.** The installer includes Sunday's `LICENSE.txt` and `THIRD-PARTY-NOTICES.md` (Help → Third-Party Notices opens them), and the notices name the main parts of the IDE itself. The `.vsix` carries both files too.

### Fixed (hosted service, live since 2026-12-28)
- **Check for updates** works again when GitHub's API refuses Sunday's server, and Windows users are offered the installer link (`Sunday-Setup.exe` was not matched before).

## 3.1.0 — 2026-12-26

Sunday Chat is laid out like a chat app and keeps your conversations on this computer.

### Added
- **Sunday Chat keeps your chats.** Each conversation is saved on this computer after a reply (`~/.sunday-ide/chats`, one file per chat, titled by its first message). Reopening one shows its messages and continues the same conversation with the model. Chats can be pinned, renamed, searched (titles and messages) and deleted, with a confirm step; deleting a chat also deletes its agent session. Nothing is sent anywhere, and Sync does not carry chats yet.

### Changed
- **Sunday Chat is laid out like a chat app.** A sidebar with New chat, Search, Pinned and Recents and your account (it can be hidden); a home screen that greets you by name above a large message box, with the model picker, voice and Send inside it, and your recent chats below; and the conversation in a centred column with the box docked at the bottom. Sunday's own sun mark and colours, following the IDE theme.
- The Sunday Chat window opens larger (1120 × 820).

## 3.0.1 — 2026-12-25

The agent and Sunday Chat answer again for signed-in users; your own OpenRouter or Google AI Studio key adds paid models; the Extensions view looks like VS Code's. Also fixes for typing just after a file opens, keys typed straight after Ctrl+P or Ctrl+Shift+P, Auto Save and language servers started from a `.cmd` file. [Release notes](docs/releases/3.0.1.md).

### Added
- Settings → AI models: save an OpenRouter key (14 paid models with tool use, each with its price per million tokens) or a Google AI Studio key (the Gemini models Google lists for it). Keys are encrypted with the system key store, never shown again, and pushed to a running daemon only with its per-boot token. The agent panel, Sunday Chat and Mission Control list the models in groups: Free (Sunday account), your OpenRouter key, your Google AI Studio key, this computer.
- `OPENROUTER_BASE_URL` points OpenRouter calls at a proxy or a local test server, as `GEMINI_BASE_URL` and `SUNDAY_API_URL` do.

### Changed
- The hosted gateway passes OpenAI-style tool definitions and tool calls through for free models (it refused them before), so the agent works on Sunday's free tier. Legacy `functions` and forced `tool_choice` are refused with a clear error.
- The model lists hold free models that can use tools (Recommended, GLM 5.3, Nemotron 3 Ultra, Gemma 4 31B); the old Llama and Qwen entries, which the hosted service does not serve, are gone. The daemon's default model is `sunday:openrouter/free`.
- The Extensions view is laid out like VS Code's: search, INSTALLED and POPULAR sections (or results), rows with icon, name, description, publisher and verified mark, downloads, rating and a small Install button.
- Electron 45.8.2, Vite 8.4, Playwright core 1.66.1 (the agent's browser), axe-core 4.14.1, MCP SDK 1.32.3, typescript-eslint 8.77 and @types/react 19.3.4. web-tree-sitter stays on 0.25: the prebuilt grammars Sunday uses do not load in 0.26 and later, which would leave code search without symbols.
- The terminal runs on node-pty 1.2.0-beta.19. On Linux where `close_range` is unavailable (older kernels, some containers), terminal shells no longer inherit file handles Sunday has open; the old fallback could miss handles after a gap.

### Fixed (desktop IDE)
- Signed in without a key of your own, the agent and Sunday Chat answered every message with "HTTP 403 model_not_allowed": the app asked Sunday's free-only service for models that are not free. A model the service refuses now gets a plain explanation pointing to Recommended.
- A free model picked by name lost its `:free` suffix on the way to OpenRouter (`z-ai/glm-5.3:free` became `free`): providers now remove only their own prefix.
- Extension icons never showed: Open VSX sends them as `files.icon`, and its download server labels them `application/octet-stream`, so the type is told from the bytes (PNG, JPEG, GIF, WebP, SVG). Icons are read by the main process (Open VSX only, 512 KB at most, 6 at a time; a failure is tried again after 15 seconds, and the view asks again up to three times, so a slow download no longer leaves a letter in place of the icon) or from the installed extension's own folder, and shown as data: URLs.
- Settings > AI models showed an empty key box for a moment before it knew a key was saved; it says "Checking…" until then.
- Sunday no longer asks the system key store at startup when no key is saved. On macOS that is the Keychain, and a locked keychain stopped the app from opening.
- The Gemini model list is read again when the key changes.
- Stopping a language server that runs from a `.cmd` file (as npm installs servers on Windows) now ends the server itself, not only cmd.exe. Before, every restart after a folder or settings change left the old server running until Sunday quit.
- Turning on Auto Save now also saves edits typed before it was on, after the Auto Save delay; before, they stayed unsaved until the next keystroke. Turning it off drops a save that was still waiting.
- Typing just after a file opens for the first time (from the Explorer, Go to File or F12) no longer goes into the file that was showing before: the editor shows no file while the new one is read, and a read that finishes after you picked another tab is dropped. Once the file is shown the keyboard goes back to the editor if it was there, if the editor was clicked during the load, or after Go to File, unless you are typing in another box.
- Keys typed straight after Ctrl+P, Ctrl+Shift+P or Ctrl+K Ctrl+T (theme picker) go into the picker. Before, on a busy window the first letters could reach the editor behind it, and Enter then opened whatever was first in the unfiltered list.

## 3.0.0 — 2026-12-24

Sunday Essentials built in (Prettier, ESLint, Stylelint, YAML, Docker, Tailwind, Vue, Svelte, Bash, MDX, Astro and Prisma servers, spell check, Error Lens, Git Graph, REST Client), Jupyter notebooks, multi-root workspaces, a Testing view, native debugging, voice input on this computer, encrypted sync of memories and rules, ranks and opt-in leagues, and JetBrains plugin 0.2.0. [Release notes](docs/releases/3.0.0.md).

### Added (desktop IDE)
- **Git Graph.** Command Palette > "Git: View Git Graph" (or View > Git Graph) opens a panel tab with every commit of every branch, newest first, drawn as lanes with HEAD, branch and tag labels. Click a commit for its full hash, author email, the rest of its message and its changed files, and a file for its diff in that commit. 300 commits at a time, with "Load more"; in a multi-root workspace, pick the repository at the top.
- **REST Client, built in.** `.http` and `.rest` files show "Send Request" above each request, or press Ctrl+Alt+R at the cursor; the answer opens in a Response tab with status, time, size, headers and a formatted body. File variables (`@name = value`), `{{$guid}}`, `{{$randomInt}}`, `{{$timestamp}}`, `{{$datetime}}` and `{{$dotenv NAME}}` (from the `.env` next to the file) work; `{{$processEnv}}` is refused, so a request file from someone else cannot send your environment variables. Nothing is sent until you ask.
- **Dracula and One Dark Pro, built in.** Both themes are in the theme picker and Settings next to Sunday's seven, with their authors' editor and terminal colours (MIT; their authors are named in the picker).
- **Material file icons, built in.** Settings > Appearance > File Icon Theme > Material gives files, folders and editor tabs the Material Icon Theme's icons (5.41.0, MIT), downloaded at build time and checked against a pinned SHA-256. Sunday's own badges stay the default.
- **Emmet, built in.** In HTML, CSS, SCSS, Less, JSX and TSX, an abbreviation such as `ul>li*3` or `.card>h2+p` is offered as a suggestion; pick it (or press Tab) and it becomes the markup. It is not offered in comments or strings. Settings > Editor > Emmet turns it off.
- **SQL without a database.** Shift+Alt+F (and Ctrl+S with Format on save) formats `.sql` files with sql-formatter, in the dialect set in Settings > Formatting > SQL dialect (PostgreSQL, MySQL, SQLite, T-SQL and more). Completion offers SQL keywords and the tables and columns the file declares, aliases included. A file the formatter cannot parse is left alone, with the reason next to the cursor.
- **markdownlint, built in.** Markdown files show markdownlint's problems as you type, each with its rule and a link to the rule's page; Ctrl+. fixes one, and "Fix all markdownlint problems" fixes the file in one undoable step. A project's `.markdownlint.json` or `.markdownlint.jsonc` chooses the rules, read as data only. Settings > Editor > Markdown lint turns it off.
- **EditorConfig.** A project's `.editorconfig` files set a file's indentation (spaces or tabs, size) when it opens, and its line endings, trailing whitespace and final newline when it is saved. They are read as data; nothing runs. Settings > Formatting > Follow .editorconfig turns it off; Trim trailing whitespace and Insert final newline cover the files a project says nothing about.
- **Bash, MDX, Astro and Prisma language servers, built in.** Shell scripts get symbols, go-to-definition, completion and hover; `.mdx` files get symbols and completion of headings and file links; `.astro` files get TypeScript errors and hover; `.prisma` files get schema errors and formatting. Astro and Prisma load a project's own code (Astro plugins, `prisma.config.ts`) only once its folder is allowed ("Astro plugins: allow?" or "Prisma config: allow?" in the status bar). Every built-in language server now starts without Sunday's credentials or variables named like keys and tokens in its environment.
- **Spell check, built in.** Unknown words in comments, strings, Markdown and plain text get a blue squiggle (camelCase names are checked word by word), from English, programming-term and common-misspelling dictionaries shipped with Sunday (cspell, about 12 MB). Ctrl+. changes a word to a suggestion or adds it to your words (Settings > Spell check: your words); a project's `cspell.json` words count too, read as data only. Settings > Spell check turns it off.
- **Editor extras, built in.** CSV and TSV columns each in their own colour (Rainbow CSV); each indentation step faintly tinted (indent rainbow); comments starting with `!`, `?`, `TODO`, `*` or a doubled marker coloured or struck out (Better Comments); `.env` files coloured (comments, keys, `export`, `${VAR}`). Each has its own switch in Settings > Editor.
- **Bookmarks and TODOs.** Ctrl+Alt+K bookmarks the line (a ribbon in the glyph margin, next to any breakpoint, that moves with its line as you type), Ctrl+Alt+. and Ctrl+Alt+, go to the next and previous one, across files; "Bookmarks: List" and "Bookmarks: Clear All" in the palette. "TODOs: Show All" lists every TODO, FIXME, HACK, XXX and BUG of the workspace and opens the one you pick.
- **Path completion.** In HTML `src`/`href`, CSS `url()` and `@import`, and Markdown links, the files and folders next to the file are offered as you type (a folder, then what is in it).
- **Error Lens, built in.** Each line's most serious problem is written after the line's end, in the colour of its squiggle, so it reads without hovering; on the cursor's line it takes the place of the git blame text. Settings > Error Lens turns it off.
- **Tailwind CSS IntelliSense, built in.** In a Tailwind project, class attributes and `@apply` get every Tailwind class as you type, and hover shows the CSS a class makes, from the project's own config. Its server loads the project's tailwindcss and config, so it starts only once you allow the folder ("Tailwind CSS: allow?" in the status bar), and without Sunday's credentials in its environment. Settings > Tailwind CSS turns it off.
- **Docker Compose completion.** In compose files Microsoft's Compose service runs next to the YAML server and completes port and volume formats; it is told what the YAML server already does, so errors and descriptions are not shown twice.
- **Stylelint, with the project's own setup.** In a project that has Stylelint and a Stylelint config, CSS, SCSS and Less files show its problems while you type, "Disable <rule> for this line" as a `/* stylelint-disable-next-line */` comment, "Stylelint: Fix All Auto-Fixable Problems" as one undoable edit, and Settings > Stylelint: fix on save. As with ESLint, nothing of the project runs until its folder is allowed ("Stylelint: allow?" in the status bar). A changed `stylelint.config.js` is picked up on the next check.
- **YAML and Dockerfile language servers, built in.** YAML files show syntax errors and, from a schema, wrong values, hover descriptions and completion: SchemaStore.org matches GitHub Actions, Docker Compose, Kubernetes and hundreds more, or a file names its own schema. Every schema file comes through Sunday: https only, never a private or loopback address, and nothing at all with Settings > Download schemas off (see docs/PRIVACY.md). Dockerfiles show errors, hover and completion of instructions. Both servers are MIT and ship in the app (about 11 MB).
- **ESLint, with the project's own setup.** In a project that has ESLint (8.57 or later) and an ESLint config, JavaScript, TypeScript, Vue and Svelte files show ESLint's problems as squiggles while you type, with quick fixes (the rule's fix, its suggestions, Disable for this line), "ESLint: Fix All Auto-Fixable Problems" as one undoable edit, and Settings > ESLint: fix on save. ESLint and its config are the project's code, so the status bar asks first ("ESLint: allow?") and nothing of it runs until that folder is allowed. Settings > ESLint turns it off.
- **Prettier, built in.** Shift+Alt+F (and Ctrl+S with Format on save) formats JavaScript, TypeScript, CSS, SCSS, Less, HTML, Vue, JSON, Markdown, MDX, YAML, GraphQL and Handlebars with Prettier 3.10.3, shipped with Sunday: nothing to install. It follows the project's `.prettierrc` (JSON, YAML or TOML), the `prettier` key in `package.json`, `.editorconfig` and `.prettierignore`. A project whose Prettier setup runs code (a `prettier.config.js`, a shared config package, plugins) is asked about once per folder before any of it runs, and then the project's own Prettier is used when it has one. Settings > Formatting > Format with Prettier hands these files back to the language servers' formatters; Format Selection still uses them.
- **Extensions add their themes, snippets, languages and syntax colours.** An extension installed from Open VSX now brings its colour themes (in the theme picker and Settings), its snippets, new languages with their comment, bracket and indent settings, and TextMate grammars that colour them. The Extensions view says what each extension adds and that its own code does not run. Sunday's own languages keep Sunday's colours and settings.
- **Jupyter notebooks.** A `.ipynb` file opens as cells: Markdown rendered, code cells in their own editors, and each cell's output under it (text, errors with the cell's own traceback, HTML, images). Python cells run with the Python on your PATH, nothing else to install, and keep their variables from cell to cell. Shift+Enter, Ctrl+Enter and Alt+Enter run as in VS Code and Jupyter; Run All, Stop, Restart, Clear Outputs, add, move and delete cells; saving writes the file as Jupyter does, and Open as Text shows its JSON. On Windows, Stop restarts Python, so the variables are cleared.
- **Agent replies show more Markdown.** `#` headings at every level, numbered lists and horizontal rules now render, in agent replies and in notebook Markdown cells.
- **Several folders in one window.** File > Add Folder to Workspace, Open Workspace from File and Save Workspace As work with VS Code's `.code-workspace` files (comments, paths relative to the file, folder names). The Explorer shows each folder as its own root, with Remove Folder from Workspace in its menu; every folder is watched for changes, the window is titled by the workspace, and the last workspace reopens at the next start. Changing the folders of a team's file keeps its other settings. Search, Replace and Go to File (Ctrl+P) cover every folder, each result under its folder's name. Language servers know every folder: Pyright and the Vue server are told when folders change, servers that read folders only at start are started again, and the rest keep running. Source Control shows each repository behind the folders in its own section (name, branch, changes, commit box), and the Testing view lists and runs each folder’s tests under its name.
- **Testing view.** A flask in the activity bar lists the folder's Vitest, pytest and Go tests (Jest's after a run) with the project's own runners; run all, a file or one test, see failures with their message under the test, and open a test from its name.
- **Merge conflicts.** A file with conflict markers shows Accept Current Change, Accept Incoming Change and Accept Both Changes above each block, as VS Code does, with the two sides coloured; Ctrl+Z undoes an accept.
- **Timeline.** Explorer > TIMELINE lists the commits that changed the open file, newest first and across renames; click one to see the whole file before and after it.
- **Git blame.** The status bar shows who last changed the cursor's line and when (lines you have typed show as not committed yet); hover for the commit, click to see the whole file before and after it. Settings > Source Control can also show it faded after the line, as VS Code's blame decoration does.
- **Debug C, C++, Rust and Go with the debugger you already have.** Debug (F5) on a `.c`, `.cpp`, `.rs` or `.go` file compiles it with debug info and runs it under gdb 14 or newer, lldb-dap or Delve from your computer (nothing is downloaded); breakpoints, stepping, the call stack and the locals and arguments work as they do for JavaScript and Python, and the compiler's output shows in the Debug Console. VS Code's `cppdbg`, `lldb`, `lldb-dap`, `gdb` and `go` launch configurations work too. Without a suitable debugger, Sunday names the one to install and the command.
- **Python formatting with Ruff, built in.** Shift+Alt+F (and Ctrl+S with Format on save) formats `.py` files with Ruff 0.17.6, shipped with Sunday and checked against a pinned SHA-256. It follows the project's `pyproject.toml` or `ruff.toml`. A file Ruff cannot parse is left as it is, with Ruff's message next to the cursor. Turn it off with Settings > Formatting > Format Python with Ruff.
- **Vue and Svelte, built in.** `.vue` and `.svelte` files get errors (including TypeScript in the component's script), hover and completion with no setup: Sunday ships @vue/language-server 2.2 and svelte-language-server 0.19 (MIT), installed from a pinned lockfile and run on Sunday's own TypeScript. The status bar no longer says a Vue or Svelte server is missing.

- **Weekly leagues and squads (opt-in).** The Progress panel has a League tab. Nothing is sent until you join with a display name; then Sunday's server keeps that name and your XP total for the week, nothing else, and Leave league deletes it. Each week you are ranked with up to 30 people in your tier, Bronze to Legendary; in groups of six or more the top 3 move up and the bottom 3 move down. Squads of up to 10 join with an 8-letter invite code (any case) and work toward one weekly XP goal; milestones are celebrated and no one is ranked inside a squad. Needs a Sunday account, and the hosted gateway must be redeployed for it to work.
- **Proficiency ranks.** The Progress panel has a Rank tab: seven ranks from Novice to Master, each needing about three times the points of the one before. Points come only from the Testing view's results: +20 when a failing test now passes, +10 for a new test that passes on its first run, −2 when a passing test fails, each up to a daily limit, so re-running tests or adding trivial ones does not climb far. A folder's first run only records its tests. Thirty days without points take 10%, ninety a rank; the first week back counts double. Stored on your PC only (`~/.sunday/engagement/rank.json`). A rank reached gets a notice, under the same rule as quests and badges: only after the agent was used that session, and Settings > Personal turns it off.
- **Voice input, on this computer.** A microphone button beside the agent panel's and Sunday Chat's message box: click, speak (up to 30 s), click again, and the words appear at the cursor. OpenAI's whisper-tiny ships inside Sunday (about 43 MB) and runs on this computer; the recording is not saved or sent anywhere, and the model gateway is not called. Esc cancels. Settings > Voice turns it off and sets the language (auto-detect or one of 12). English works best; a sentence takes about 3 s. Sunday's own windows are the only pages that may use the microphone, and none may use the camera.
- **Next-edit suggestions.** Type over a name to rename it and pause (or leave the line): the next place the old name stands is marked with "→ newName  Tab". Tab renames it there and moves to the next; Esc dismisses. While the completion list is open the mark waits, because the list takes Tab; Esc closes the list and the mark appears. Strings and comments are skipped, and no AI model is used. Settings > Editor > Next-edit suggestions turns it off.
- **Agent browser, in the desktop app.** Settings > Agent > Agent browser (off by default) lets the agent open pages in the Chrome or Edge already on this computer, with a profile of its own; Sunday downloads no browser. Ops > Browser shows the live view and says when it is off, with a button to turn it on. Local addresses such as a dev server on localhost open; other private addresses stay blocked, also after a redirect. The accessibility scan now returns its results (it ran but returned nothing before), and a browser that does not start within 60 s gives an error instead of waiting forever. The daemon now keeps one browser process: before, every call started another, so a scan or screenshot after opening a page said "no page open", and the earlier processes kept running until the daemon exited.
- **Sync memories and learned rules between your computers.** Account menu > Sync with your account… (and, in VS Code, "Sunday: Sync") encrypts your memories, with their full text, and your learned rules on this computer (PBKDF2-SHA256, AES-256-GCM, a key from a passphrase of at least 8 characters that Sunday never stores) and keeps the copy on your Sunday account; the server cannot read it. A sync first adds what your other computers uploaded, then uploads this computer’s state: nothing is replaced, and changed files are backed up first. Chat sessions go too only if you tick "Include chat sessions" (off by default; newest first, up to 5 MiB). The first sync asks for the passphrase twice; a wrong one changes nothing, here or on the server. When two computers upload at once, the second one merges the first one’s copy and tries again instead of overwriting it.

### Fixed (desktop IDE)
- **markdownlint names a rule once, and Astro, MDX and Prisma files have their own badges.** A markdownlint problem said its rule id twice (`MD018/no-missing-space-atx: … markdownlint(MD018)`); it now gives the rule's name, with the id as the problem's code only. In the Explorer and on tabs, `.astro`, `.mdx` and `.prisma` files show AST, MDX and PRI instead of the unknown-file dots.
- **A `git.exe` inside a repository no longer runs when Sunday asks git something (Windows).** Source Control, the branch name, blame, the file timeline and Git Graph now start git by its full path, found in PATH's absolute folders. Started by name with the repository as its folder, git was looked for in the repository first, so opening a folder that contained a `git.exe` ran it. Without Git installed, Sunday now says so and starts nothing.
- **A program inside your project can no longer stand in for the real one when Sunday's tools start it.** Language servers, Ruff, and the Prettier, ESLint, Stylelint, markdownlint and spell-check workers now get only the absolute folders of PATH, and on Windows they are told not to search their current folder for programs (`NoDefaultCurrentDirectoryInExePath`). Pyright starts `python`, and the Bash server `bash` or `cmd.exe`, by name with the project folder as the working folder: Windows looked in that folder first, so a `python.exe` the project contained would have run, and with an entry such as `.` on PATH the same happened on every system.
- **The status bar shows where the cursor is in the file you just opened.** It kept the line and column of the previous file until the cursor moved, because the editor reports no cursor move when it switches files.
- **Opening a folder while a workspace is still opening.** Using Open Folder before a `.code-workspace` you had just opened finished starting could let the workspace's late steps show its branch in the status bar and bring the workspace back at the next start instead of the folder. The workspace is now remembered at the moment it opens, and its later steps check that it is still the one open.
- **The Extensions view's on/off switch shows whether an extension is on.** It always looked off, even for an extension that was on, because the switch never got its "on" style; screen readers were told the right state.
- **Dockerfile, Makefile and `.env.local` files open with their own colours.** The editor looked up a file's language by its whole path, so names with no extension (Dockerfile, Makefile, Gemfile) and `.env.*` files opened from a folder were plain text, and a dot in a folder name (`v1.2/`) could hide a file's extension. Only the file name decides now.
- **Source Control in a folder inside a repository.** Opening a subfolder of a git repository (say `repo/src`) listed its changes but Stage, Diff and Open used the wrong paths, because git names files from the repository’s top folder. They now run from there.
- **A language server is no longer refused after you change folders a few times.** The crash guard (3 starts a minute) counted the times Sunday itself stopped a server, so opening a third folder within a minute left that language without errors or completion. Only crashes count now.
- **Format on save waits for a slower formatter.** A formatter that needed more than 1.5 seconds was skipped, and its changes then arrived after the save, leaving the file unsaved. A save now waits for it, up to 11 seconds.
- **Run File no longer stalls Sunday on Windows.** To find a compiler installed while Sunday is open, Run File reads the saved PATH, which starts `reg.exe` twice; that read held up the whole app (often about a second on a machine whose antivirus checks each new process). It now runs in the background.

### Added (JetBrains plugin 0.2.0)

- **The JetBrains plugin catches up with the Sunday app's agent panel.** New chat, Earlier chats and a model picker sit above the conversation, and Send becomes Stop while Sunday answers. After each request a bar names the files Sunday changed, with **Review** (a diff per file against the IDE's Local History) and **Undo** (the daemon puts them back from the checkpoint it took before the request). Loop-guard pauses are shown, Settings > Tools > Sunday holds the daemon path and the token-count switch, and a status bar item shows whether Sunday is connected.
- **No separate daemon install for Sunday app users.** With nothing configured, the plugin starts the daemon that ships inside the installed Sunday app (Windows and macOS), run by the app's own executable as plain Node. Settings, `SUNDAY_DAEMON_PATH` and `sundayd` on `PATH` still work, in that order before it. The daemon never inherits workspace trust or the agent browser switch from the IDE's environment.

### Fixed (JetBrains plugin)
- **Connecting to the daemon no longer hangs on Windows.** The plugin opened the daemon's named pipe for plain synchronous I/O, which Windows runs one call at a time, so the thread waiting for the daemon's next message blocked every write and the first request never left. The pipe is now opened for overlapped I/O, with its own threads that stop when the plugin disconnects. Tests against a real named pipe fail fast if a write is held up again.
- **Open Sunday Chat is now Ctrl+Alt+Shift+O** (Cmd+Alt+Shift+O on macOS): Ctrl+Alt+S is IntelliJ's Settings shortcut. The new one is free in IntelliJ IDEA Community's keymaps and bundled plugins.

## 2.8.0 — 2026-12-19

Sunday Chat, a Run button with Go Live and Run Dev Server, VS Code's everyday settings, memory search by meaning, daily quests, and Google sign-in that works. [Release notes](docs/releases/2.8.0.md).

### Fixed
- **Google sign-in in the desktop IDE.** Every sign-in failed with "Google token exchange request failed (HTTP 400)": Google requires the client secret of a "Desktop app" OAuth client in the code exchange, even with PKCE, and the IDE never sent it. Release builds now include the secret (from the `SUNDAY_GOOGLE_CLIENT_SECRET` repository secret; Google does not treat a desktop app's secret as confidential), and the release workflow stops if it is missing. A build without it says sign-in isn't set up before opening the browser, and a refused sign-in now shows Google's reason instead of only the status code.

### Added
- **The agent can search its memory, and search finds more.** The agent's prompt carries only the newest 8 Second Brain notes, cut to 60 characters. A new read-only `recall_memory` tool lets it search every saved note for this project and global ones, and read each in full. Search now matches other forms of a word ("caching" finds "cache"), counts a rare word for more than a common one and a match in a short note for more than one in a long note (BM25), and keeps words in scripts such as Devanagari whole.
- **Memory search understands meaning, on your computer.** The IDE now ships a small embedding model (all-MiniLM-L6-v2, int8 ONNX, about 23 MB, Apache-2.0) and runs it locally with onnxruntime-web's WebAssembly build; nothing is sent anywhere. The agent's `recall_memory` tool and the Memory panel combine word search with meaning search, so "how do we ship containers to the test server" finds "We deploy with Docker Compose on the staging box". A note found by meaning alone is labelled ("related by meaning" for the agent, "similar meaning" in the panel). Each note is embedded once and cached in `~/.sunday/memory/vectors-*.json`; if the model is missing or fails, search falls back to words. On a small hand-written set of 19 reworded questions, word search found the right note in its top 3 for 0 and word + meaning for 17; keyword questions and unrelated questions were unchanged. The model mostly understands English. The VS Code extension still searches by words only.
- **Daily quests, XP and badges.** The flame's panel (now "Progress") has Quests and Badges tabs next to Streak. Three quests a day (easy, medium, hard) ask for shipped work: commits, finished agent tasks, test tasks that pass. XP comes from the same work, each kind up to a daily limit, plus 25 for a streak day; opening Sunday earns nothing. Ten badges: four starter, six rare (7- and 30-day streaks, 100 commits, 50 agent tasks, 100 passing test runs, all three quests on 7 days). Badges unlock nothing; every feature stays available to everyone. A short notice says when a quest is done or a badge is earned, only after you have used the agent in that session, so plain editing is never interrupted; Settings > Personal > Quest and badge notices turns it off. Totals are kept in `~/.sunday/engagement/progress.json`, on your machine only.

### Added (desktop IDE)
- **Sunday Chat, a separate chat window.** Title bar > Chat (or Ctrl+Alt+I) opens a plain conversation with Sunday's AI next to the IDE, like a chat app. It has its own session and its own small bridge: it can send messages, read settings and sign in, and nothing else. No files, terminal or agent tools reach it, and the daemon gives a chat session no tools and no project prompt (AGENTS.md, rules, memory). It follows the IDE's theme; New chat starts over.
- **Run button on the editor, Go Live, and Run Dev Server.** A Run button sits at the right of the editor tabs. Code: Run File (Ctrl+Alt+N), and Debug File for JavaScript, TypeScript and Python. An HTML page: Go Live (Ctrl+Alt+L) serves the folder on 127.0.0.1 and shows the page in a Sunday Preview window that reloads on save (style sheets swap without a reload). A page or component of a project with a dev tool (Vite, Next.js, Create React App, Astro, SvelteKit…): Run Dev Server runs the project's own dev script (`npm run dev`, or pnpm, yarn or bun by its lockfile, after an install when `node_modules` is missing) in a terminal in the project's folder and opens the page in Sunday Preview when the server prints its address. When any terminal prints a local server address, the status bar offers to preview it, and drops the offer once the server stops. The preview runs like a browser page: sandboxed, no Node, its own storage, no access to the IDE; links to other sites open in the system browser.
- **Run File: install a missing compiler in one click.** When a compiler is missing, the notice has an Install button that types its install command (winget, Homebrew, apt) into that terminal. On Windows, Run File reads the saved PATH each time, so a compiler installed while Sunday is open is found without restarting.
- **VS Code's everyday settings.** Settings now has 40 of VS Code's settings, each with its VS Code id (searching "editor.rulers" finds it): font, ligatures, line height, line numbers, whitespace, cursor, word wrap, minimap, rulers, bracket colours, sticky scroll, tab size and indentation, auto-closing brackets, format on save and paste, trim trailing whitespace, final newline, suggestions, auto save, `files.exclude`, confirm delete, the terminal's font, cursor, scrollback and copy on selection, restoring the last folder, and update mode. Changes apply at once, in every window. Each setting has Reset.
- **Editing like VS Code.** HTML closes tags as you type (`<div>` adds `</div>`). Drag the edge of the sidebar or the bottom panel to resize them (double-click resets). In the terminal, Ctrl+C copies a selection (otherwise it stops the program), Ctrl+V pastes, and right-click copies or pastes. While the debugger is paused, hovering a variable shows its value. Explorer: F2 renames and Delete moves to the Recycle Bin (Trash on macOS), asking first with a named button.
- **Agent panel.** When a tool needs your OK (a terminal command, an MCP tool), the panel asks instead of leaving the agent stuck. With Local-only on, a cloud model is refused before anything is sent, and the model pick moves to a local one (and back when it is turned off). If you are not signed in, the panel shows a Sign in card where the answer would be. Errors say one plain next step instead of naming environment variables.
- **Check for updates in the title bar**, next to Sign in.

### Fixed (desktop IDE)
- Closing a tab with unsaved changes asks Save, Don't Save or Cancel (it used to offer only OK and Cancel).
- HTML suggestions now appear for the first `<` typed right after opening a file. They used to appear only once the language server had started.
- With more tabs than fit, the active tab is scrolled fully into view, and stays in view when the tab bar gets narrower.
- Moving between pages of the same web project keeps the Run button on Run Dev Server; it used to flash Go Live for a moment, which also shifted the tabs.
- One broken part of the window shows a short message with Try again, instead of blanking all of Sunday.
- Opening the same file twice under a differently cased Windows path reuses its tab.
- Ctrl+` always shows the terminal, as in VS Code. It used to reopen the bottom panel on Problems or Tasks when that was the last tab shown.
- Closing Sunday's window also closes its Sunday Preview and stops Go Live. An open preview used to keep Sunday running after its window was closed.

## 2.7.1 — 2026-12-17

A security fix for the agent browser (a chain of redirects could still reach a private address) and JavaScript debugging with no Node.js installed. [Release notes](docs/releases/2.7.1.md).

### Added
- **Debug JavaScript with no Node.js installed.** Debug used to stop with "Debugging needs Node.js" unless Node.js was on PATH. It now runs the program on Sunday's own runtime (Node.js 24, built into the app) with breakpoints, stepping, variables, WATCH and the Debug Console, the same as with Node.js. An installed Node.js is still used first. On Windows a program whose path or arguments contain `"` or `%` (or `& | < > ^` with no space) still needs Node.js, and Sunday says so.

### Security
- **Agent browser: redirects can no longer reach your network in two steps.** The 2.7.0 check looked at the first redirect only. Chrome follows any further redirect without asking the guard, so a chain (public page, then another public page, then a router admin page or the cloud metadata service) got through, and a page whose check failed loaded with no check at all; a site could make that check fail on purpose. Now every redirect becomes a new request that the guard checks like the first, and a page that cannot be checked is refused. Found by a new live test in real Chrome ([request-guard.live.test.ts](packages/browserd/src/request-guard.live.test.ts)), which runs when Playwright is installed.

## 2.7.0 — 2026-12-17

Python debugging with the debugpy you already have, the IDE window and the agent browser locked down (two more audit fixes), request budgets that count real use, and fixes for the VS Code chat, Loop Guard, sign-in and sign-out. [Release notes](docs/releases/2.7.0.md).

### Added
- **Python debugging.** Run & Debug now debugs `.py` files with debugpy, the debugger VS Code's Python extension uses: gutter breakpoints, step over/into/out, the call stack, Locals, WATCH, the Debug Console, logpoints and conditional breakpoints, plus Run without stopping. It uses the debugpy of the Python on your PATH and downloads nothing; if debugpy is missing, Sunday says how to install it (`python -m pip install debugpy`). `.vscode/launch.json` configurations of type `python` or `debugpy` work too.

### Security
- **Agent browser: a page can no longer lead the browser onto your network.** The private-address check ran only on the URL the agent asked to open, so that page could redirect, frame or `fetch()` a router admin page or the cloud metadata service (169.254.169.254) and the agent would read the answer. Every request the agent browser makes is now checked: pages and frames from sites you have not trusted are fetched with redirects switched off, so each hop is checked before the browser follows it, and their hostname is looked up first, so a public name pointing at a private address is refused. Images, scripts and `fetch()` calls to a private address are refused too, and each refusal shows in the browser console the agent reads. Service workers are switched off in the agent browser, because their requests skip this check. Your dev servers on `localhost` and the domains you approved load exactly as before.
- **IDE window: only Sunday's own page can use Sunday.** Every request from the window to the main process (files, terminals, git, the agent: 125 of them) is now checked to come from the IDE window showing Sunday's own page; anything else is refused and logged. The window runs sandboxed. It can no longer be navigated to another page, and `window.open` or a `target="_blank"` link no longer opens a new Sunday window that inherited the bridge: web links (Help > GitHub, links in agent replies) open in your browser instead. The Design Mode preview always runs without Sunday's bridge and Node, whatever the page asks for, and shows only http(s) pages.
- **Language servers from `settings.json`:** the window used to pass the command to run when it started one of your own servers, so a page that got hold of the bridge could run any program. Now the window names only the language, and the command is read from `lspServers` in your `settings.json`. The window can no longer change `lspServers` either; edit the file to set them, as before.
- The address check now covers carrier-grade NAT (100.64.0.0/10), multicast, reserved and broadcast addresses, all of `fe80::/10`, and IPv6 addresses that carry a private IPv4 one (`[::ffff:169.254.169.254]`, NAT64, 6to4).
- **Revoking workspace trust now stops that workspace's MCP servers and removes their tools.** Before, the old servers kept running and the agent could still call their tools after you revoked trust. Restarting a workspace's servers also no longer leaves the old processes running.
- **Signing out removes your Sunday token from the running agent.** Before, the agent kept using it until it restarted. This holds in the IDE and in the VS Code extension, and a restarted agent gets the token again only while you are signed in.
- **VS Code: `@sunday` and the Sunday models in VS Code's own chat are read-only.** They can read your workspace but never write files or run commands, so another extension that calls Sunday as a language model cannot act through it. Changes happen in the Sunday panel, as before.

### Fixed
- **Agent: a turn stopped in the middle of running tools no longer breaks the conversation.** Each tool call the model asked for now always gets an answer in the history ("not run"), so the next message works instead of failing with a provider error. Conversations saved in that broken state are repaired when you send the next message.
- **VS Code: `@sunday` and the Sunday models in VS Code's chat now answer.** They called a method the agent bridge never had, so every message got "Sunday agent is starting up". They now start the agent if needed and stream its answer, with earlier messages kept as context.
- **VS Code: request budgets now count real use.** Nothing was charging chat turns to the budget, so warnings and pauses never fired. Every model request of every turn now counts; a turn that reaches a hard limit is stopped, a task limit applies to each task on its own, and the Sunday chat panel refuses to send while a budget is paused, with Continue Budget and Budget Settings buttons.
- **IDE: request budgets now count real use.** Each finished turn used to be charged an estimate made before it started, and failed turns were not charged at all. The IDE now counts every model request as it happens, the same way as the VS Code extension: a failed turn is charged for the requests it made, a turn that reaches a hard limit is stopped, and a task limit applies to each turn on its own. A turn that times out is now also stopped in the agent instead of running on.
- **VS Code: Loop Guard settings now reach the agent.** `sunday.loopGuard.*` was never passed on, so the agent always used its defaults; changes apply when the agent restarts. When Loop Guard stops a turn, the chat now says so instead of ignoring the event, and an event the chat does not know no longer breaks the chat view.
- **VS Code: Mission Control lists the Agent Browser's open page**, and Stop there closes it. Pages the agent opens through its own tools, without the panel, are not listed yet.
- **VS Code: the "Sunday: Sign In" command works.** It was declared but never registered.
- **Stopping the agent no longer cuts its last save short or waits 2 seconds too long.** The VS Code extension killed the daemon right after it accepted the shutdown, which could interrupt its last session save; the daemon now gets time to exit by itself. Every stop that did kill a process (the agent, or the agent browser) then waited 2 seconds more than needed, because a killed process reports a signal instead of an exit code.
- **Agent browser:** sites whose names start with `fc`, `fd` or `fe80` (`fcbarcelona.com`, `fdic.gov`) were refused as private network addresses. `*.localhost` names now count as this machine, as in Chrome.

## 2.6.0 — 2026-12-17

Tasks that keep running, search and replace across files, six security fixes from the December audit, and a release gate that starts every installer before it is published. [Release notes](docs/releases/2.6.0.md).

### Added
- **Release gate:** before any installer reaches a release, CI now starts it on Windows, macOS and Linux, opens a folder, checks it stays one window, and has the agent answer a message through the real daemon. v2.2.0 and v2.3.0 shipped with the Windows agent unable to start because only the installer file was checked. A version check also fails the build when the release notes, changelog or website name a different version ([docs/maintainers/RELEASING.md](docs/maintainers/RELEASING.md)).
- **Background tasks:** a task with `"isBackground": true` (a watcher or dev server) keeps running. With a background problem matcher, such as the new built-in `$tsc-watch`, each round of work replaces the last round's problems, and the Tasks panel shows **Watching** between rounds.
- **dependsOn:** a task can run other tasks first, all at once (the default) or one after another (`"dependsOrder": "sequence"`). A task with only `dependsOn` and no command is allowed. A failing dependency stops the tasks that need it; a missing label or a loop is reported instead of running anything. A watcher counts as ready after its first round, keeps running afterwards, and is reused the next time.
- Task output no longer shows colour or screen-clearing codes (`tsc --watch` printed them).
- **Search options:** Match Case, Match Whole Word and Use Regular Expression (Alt+C, Alt+W, Alt+R), and files to include / exclude (`src/**, *.ts`). An invalid regular expression says what is wrong instead of failing.
- **Replace** (Ctrl+Shift+H, or Edit > Replace in Files): the results show each change before it is made (old text struck through, new text beside it). Replace All, or Replace in one file, asks first and then reports what changed. Files open in the editor are changed there, where Ctrl+Z undoes it; other files on disk, keeping their line endings. Binary files and files that are not UTF-8 are left alone. With regular expressions on, `$1`, `$<name>` and `$&` work as in JavaScript.
- **Saving over a newer file:** if another program changed a file after you opened or saved it, Save asks first: Overwrite, Compare (both versions side by side, keep either), or Cancel. Auto Save leaves such a file unsaved instead of overwriting it.

### Fixed
- **Agent `git_diff` limited to one file** always failed (git was started inside the file); it now shows that file's changes. The codebase index no longer leaves out source files whose names contain "credentials" (such as `useCredentials.ts`).
- **Search:** clicking a result now goes to the line and selects the match (it only opened the file). Files to include / exclude with a folder in them (`src/**`) now apply: ripgrep runs inside the folder, as in VS Code. Result lines keep their text as found, so a match far into a long line is shown.
- **Rename (F2):** when the window was busy, the rename box sometimes appeared without the keyboard, so the new name was typed into the code. The box now takes the keyboard as soon as it is on screen.

### Security
- **Trusting a folder needs the daemon's boot token.** `daemon/configure` accepted `trusted: true` from any client that could reach the daemon, which switched off the limits on an untrusted folder. The claim now counts only with the per-boot token; without it the folder stays untrusted and the daemon logs why. A drive root or the home folder is never trusted, even with the token. The CLI and the JetBrains plugin no longer send a trust claim.
- **Workspace MCP servers (`.sunday/mcp.json` in a repository):** they can no longer replace a server of the same name from your own `~/.sunday/mcp.json`, can no longer pre-approve their tools (each tool call asks first), and can no longer read secret-like environment variables through `${env:...}` (names starting with `SUNDAY_` or containing KEY, TOKEN, SECRET, PASSWORD, CREDENTIAL, COOKIE, SESSION or AUTH); use `${secret:...}` or move the server to your own file. Restarting an MCP server now needs the boot token, as starting one already did.
- **A repository's own rules are not instructions until you trust the folder.** In an untrusted folder, its `.sunday/rules`, skills and `.sunday/memory.md` reach the agent as marked repository content (like AGENTS.md), not under "rules to follow"; your own `~/.sunday` rules, memory, learned rules and Second Brain are unchanged. AGENTS.md is no longer repeated, without its markers, among the rules. Repository text can no longer close its block early to pose as text from outside it. In the desktop IDE, which has no "trust this folder" step yet, every folder's own files are treated this way.
- **Commands the agent runs no longer see your secrets.** They inherited the daemon's whole environment: its boot token, the Sunday API token and provider keys such as `OPENAI_API_KEY`. Now `SUNDAY_*` variables and any name with a part like `KEY`, `TOKEN`, `SECRET` or `PASSWORD` are removed; `PATH`, `JAVA_HOME` and `SSH_AUTH_SOCK` stay. List exceptions in `SUNDAY_AGENT_ENV_PASSTHROUGH` ([docs/SANDBOX.md](docs/SANDBOX.md)). The daemon also drops its boot token from its own environment once read.
- **Sandbox: `.git` is read-only** in docker and bubblewrap mode, so a sandboxed command cannot plant git hooks or config that run later outside it. The pull-request tool's git calls now switch off config that runs programs (`core.fsmonitor`, the `ext::` protocol, pagers) and never wait for a prompt; your own hooks still run on the commit you approved.
- **Credential files:** one shared list now decides what counts as one, for the agent's `read_file` check, `search`, `git_diff` and the codebase index. It adds `.npmrc`, `.netrc`, `.git-credentials`, `.envrc`, `.pypirc`, `.pgpass`, `.htpasswd`, `.docker/config.json`, `.kube/config`, the GitHub CLI's `hosts.yml`, `.aws/credentials`, `id_dsa` / `id_ecdsa`, anything in `.ssh/` except public keys, and `.jks` / `.keystore` / `.ppk` files. `search` no longer reads them (a matching line printed the secret) and says how many it skipped; `git_diff` leaves out their changes and says which files changed. `.env.example`, `.env.sample` and `.env.template` are no longer treated as secrets.

## 2.5.1 — 2026-12-17

A cleaner, easier-to-read IDE: every agent control fits, popups are
readable in the light themes, and no label repeats itself or names a
shortcut that does nothing. Run Without Debugging no longer loses a
short program's output. Release notes:
[docs/releases/2.5.1.md](docs/releases/2.5.1.md).

### Fixed
- **Agent panel:** Clear and Local-only were pushed out of view at the default width, and long mode and model names were cut off. The header is now two rows; every control fits.
- **Light themes:** the command palette and theme picker drew dark text on a dark box. Popups now use the theme's own surface colour (14.6:1 contrast in Sunday Light).
- **Status bar:** each item appears once (the folder name and a second "Sunday" label are gone), language names read "TypeScript" rather than "typescript", items no longer draw boxes, and UTF-8 only shows when a file is open.
- **Sunday Ops:** tabs showed shortcut labels (F6 twice, F10 to F12) that did nothing and clashed with the debugger and Go to Definition keys. They are removed, and the "Sunday Ops: …" commands now open their own tab (Replay and Memory added).
- **Welcome screen:** Open Folder and the Sunday logo were repeated in the Explorer; the Explorer now offers Open Folder only when the welcome page is hidden.
- **Problems panel:** each file name has a separate error count; the Activity summary stays on one line (full numbers on hover) and refreshes as soon as a turn ends.
- **Settings icon** is a gear (it was the same sun drawing as the agent icon).
- **Run Without Debugging (Ctrl+F5):** a short program's output could be lost, because the session closed as soon as the program ended, before its last lines arrived (seen on macOS). The session now waits for the output to finish.
- **VS Code extension:** nine commands read "Sunday: Sunday: …"; the admin-only "Set User Plan" command is hidden unless an admin key is set.

## 2.5.0 — 2026-12-16

Every major language: Run File (Ctrl+Alt+N) for 22 languages, VS Code's
HTML, CSS and JSON language servers built in, and a status-bar item that
names the language server for the open file or shows how to install a
missing one. Release notes: [docs/releases/2.5.0.md](docs/releases/2.5.0.md).

### Added
- **Run File for ~22 languages** (Ctrl+Alt+N): C, C++, Java, C#, Go, Rust, Python, JavaScript/TypeScript, PHP, Ruby and more. When a compiler or runtime is missing, the terminal shows how to install it. Windows Store "python" shortcuts are skipped.
- **HTML, CSS, SCSS, Less and JSON language servers built in** (VS Code's own servers, via `vscode-langservers-extracted` 4.10.0). Errors, completion, hover and formatting come from them; Monaco keeps colours and folding.
- **Language-server status in the status bar.** It names the server for the open file, or says which one is missing and shows the install command for your OS when clicked.
- Detection of 8 more language servers on PATH: Vue, Svelte, Lua, Dart, Scala (Metals), Terraform, Elixir, Clojure. clangd now also covers Objective-C.

### Fixed
- Run File opened an empty terminal when the panel was closed (the request arrived before the panel listened); requests are now queued.
- Terminal notices were erased by the Windows console clearing the screen at shell start; they now show in a box above the terminal.

## 2.4.0 — 2026-12-16

The agent works in the Windows IDE again (it exited at once in 2.2.0 and
2.3.0), and the editor gains rename, references, quick fixes, debugger
extras, VS Code-style menus, seven themes and a streak panel. Release notes:
[docs/releases/2.4.0.md](docs/releases/2.4.0.md).

### Fixed: the agent was unavailable in the Windows IDE (2.2.0, 2.3.0)

- **The Sunday Agent panel answered every message with "daemon exited".**
  Since the move to Electron 45, the IDE started its agent daemon inside
  Electron's own main process, where piped stdin never delivers data on
  Windows; the daemon read that as "the IDE closed the pipe" and quit before
  the first request. The daemon and the extension host now run in Node mode
  (`ELECTRON_RUN_AS_NODE`), and the daemon drops that setting again for the
  commands the agent runs, so an Electron app started from the agent still
  opens normally.
- **The agent now works in the folder open in the IDE.** The chat panel never
  sent it, so files the agent wrote landed in whatever folder Sunday was
  started from. Opening another folder starts a fresh agent session there;
  with no folder open the agent uses `~/.sunday/scratch`.
- **Typing in the agent box could end up in the code editor.** Clicking a
  problem, a call-stack frame or a breakpoint hit opened the file and, a
  moment later, moved the keyboard to the editor even if you had already
  started typing elsewhere. A late reveal now leaves the keyboard where it
  is, and the line is revealed in the right file once it has loaded (before,
  a slow file could get the line in whichever file was showing).
- **Enter in the agent box always sends what is in the box**, also when it
  is pressed right after pasting, and Enter that confirms an IME composition
  (Hindi, Japanese and other input methods) no longer sends half a word.
- **An unexpected daemon exit is now logged** with its exit code and last
  output, instead of being thrown away.
- **New end-to-end check:** the real-app check sends a chat message through
  the whole product (panel, daemon, gateway, streamed tool call, file on
  disk, answer) against a scripted local gateway, so this cannot regress
  silently again.

### IDE: coding streaks you can see and control

- **Click the flame** in the status bar for the streak panel: current and
  longest streak, freezes, the next bonus, a 12-week activity heatmap and
  1/3/7-day vacations (14 days a year).
- **The flame updates at once** after a commit, a finished agent task or a
  passing test task. Before, it waited up to a minute.
- **One evening reminder** when today would break the streak. Turn the
  flame or the reminder off in Settings > Personal.
- **Fixed: a day was only credited if the streak was refreshed that same
  day**, so a commit just before midnight could be lost. Activity is now
  credited when it is recorded.
- **The streak bonus can apply**: signed-in quota requests now send the real
  streak length (they always sent 0).

### IDE: language servers found on PATH

- **Rust, Go, C/C++, Java, C#, Kotlin, Ruby, PHP, Swift, Bash, YAML, TOML and
  Dockerfile** get errors, hover and completion when their usual language
  server is installed (rust-analyzer, gopls, clangd, jdtls, …): Sunday finds
  it on PATH and starts it, no settings needed. Turn it off in Settings →
  Language → "Language servers on PATH".

### IDE: debugger extras (VS Code parity)

- **WATCH expressions** in Run & Debug, re-evaluated at every pause and kept
  between sessions.
- **Debug Console input:** type an expression and press Enter; it runs in the
  paused frame (or globally while the program runs). Errors show js-debug's
  own message instead of "request failed".
- **Conditional breakpoints and logpoints:** the pencil on a BREAKPOINTS row
  sets a condition (`i === 3`) or a log message (`value={x}`); the gutter
  shows a ringed dot or an orange diamond for them.
- **Variables now show every local scope.** Before, only the innermost block
  was listed, so a loop variable could be missing.

### IDE: agent modes and launch.json

- **The agent mode picker now works in the IDE.** Architect and Reviewer get
  read-only tools for that message; before, the picker was ignored.
- **Run & Debug reads `.vscode/launch.json`** (comments and trailing commas
  allowed, `${workspaceFolder}` and `${file}` variables, a configuration
  picker). With nothing typed and no launch.json, Debug runs the open
  JavaScript file.

### IDE: VS Code-style menus, shortcuts and file commands

- **Every menu item works and shows its real shortcut.** One keybinding
  table drives the title bar menus, the global shortcuts and a new
  *Help > Keyboard Shortcuts* list (42 entries). Added File > Open File,
  Save As, New File (Ctrl+N), Close Editor (Ctrl+W), Auto Save; View > zoom
  (Ctrl+= / Ctrl+- / Ctrl+0), Minimap and Word Wrap toggles; Go to File
  (Ctrl+P, fuzzy); Change Language Mode from the status bar.
- **Closing with unsaved files asks** Save All / Don't Save / Cancel, as in
  VS Code. Before, the window just closed.
- **Electron's hidden menu is gone**: Ctrl+R used to reload the whole IDE
  and Ctrl+W closed the window. Sunday now installs its own (macOS keeps the
  standard app and Edit menus).
- **Bugs found by the new real-app checks:** shortcuts pressed in the editor
  lost focus to Monaco, so Ctrl+P opened a box you could not type into; New
  File at the top of a folder never showed its name box (also the Explorer's
  own New File/New Folder buttons); Go to Line used `window.prompt`, which
  Electron does not support.

### Security: verified updates

- Installers are downloaded only from Sunday's GitHub releases and must match
  the SHA-256 published with the release (GitHub's asset digest, else
  `SHA256SUMS`). A mismatch deletes the file; it can never be run.
- The window can only ask to download the update the app itself found. Before,
  any URL from the renderer was downloaded and then run with `/S`.
- The IDE never passes an inherited `SUNDAY_WORKSPACE_TRUSTED=1` to the
  daemon, so a project's `.sunday/mcp.json` cannot start MCP servers.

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
