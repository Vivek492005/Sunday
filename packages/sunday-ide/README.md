# @sunday/ide — Sunday's Own IDE Shell

**Sunday's custom IDE interface. Zero VS Code workbench UI.** VS Code supplies
only the underlying engine (Monaco text-editing surface); every pixel of the
interface — title bar, activity rail, explorer, tabs, status bar, welcome page —
is Sunday's own design in the Sunday Dark theme.

## Architecture

```
packages/sunday-ide/
├── electron/
│   ├── main.ts      # Frameless BrowserWindow, IPC (window/dialog/fs/watch/git)
│   └── preload.ts   # contextBridge → window.sunday (typed API)
├── scripts/
│   ├── build-electron.mjs  # esbuild: electron → dist-electron/
│   └── dev-electron.mjs    # dev launcher (builds electron, starts with SUNDAY_DEV=1)
├── src/
│   ├── main.tsx / App.tsx        # React entry + shell layout
│   ├── state/ideStore.tsx        # global UI state (tabs, folder, sidebar…)
│   ├── components/
│   │   ├── TitleBar.tsx          # custom menus + window controls
│   │   ├── ActivityBar.tsx       # Sunday icon rail (Explorer live, rest "soon")
│   │   ├── Sidebar/Explorer.tsx  # custom file tree (lazy, create/rename/delete)
│   │   ├── Editor/EditorArea.tsx # custom tabs + Monaco (sunday-dark theme)
│   │   ├── Editor/WelcomePage.tsx# "Your AI-native IDE." hero
│   │   └── StatusBar.tsx         # signature yellow bar
│   ├── services/
│   │   ├── fileService.ts  # typed window.sunday bridge
│   │   ├── languageMap.ts  # extension → Monaco language + tree badges
│   │   └── monacoSetup.ts  # Monaco workers + sunday-dark theme
│   └── theme/sunday.css    # Sunday design tokens, no VS Code classes
```

## Scripts

| Script       | What it does                                              |
|--------------|-----------------------------------------------------------|
| `pnpm dev`   | Vite dev server + Electron (frameless window)             |
| `pnpm build` | `vite build` (renderer → `dist/`) + electron → `dist-electron/` |
| `pnpm start` | Launch the production build (`electron .`)                |
| `pnpm test`  | vitest                                                    |
| `pnpm typecheck` | renderer + electron tsconfigs                          |
| `pnpm lint`  | eslint                                                    |

## Verification

Headless smoke test (used on machines without a display):

```sh
SUNDAY_SMOKE=1 xvfb-run -a ./node_modules/.bin/electron --no-sandbox .
# → SUNDAY_SMOKE_RESULT=PASS  (DOM shell check + IPC fs round-trip, zero console errors)
```

Set `SUNDAY_SMOKE_SHOT=/path/shot.png` to also capture a screenshot.

### End-to-end feature check

To check a packaged build (what a release ships), point it at the app binary:
`node scripts/feature-check.mjs --packaged dist-installer/win-unpacked/Sunday.exe`.


`pnpm --filter sunday-ide feature-check` launches the built app against a
throwaway git workspace and an isolated home folder, then drives it with real
mouse and keyboard input over the Chrome DevTools Protocol. Each result is
checked against the files on disk:

| Check | What it proves |
|---|---|
| app shell renders | window, activity rail and status bar mount |
| open folder | the workspace tree shows `src/` and `README.md` |
| open file | clicking a file opens a tab and Monaco shows its text |
| unsaved marker | typing sets the tab's dirty dot |
| Ctrl+S | the edit is on disk |
| search | the Search view finds text across files |
| source control | the modified file is listed |
| git stage and commit | the commit is in `git log` |
| command palette | Ctrl+Shift+P opens it with commands; Escape closes it |
| terminal | a pty runs `echo` and returns the output |
| importer | detects `CLAUDE.md` and plans `AGENTS.md` (no write) |
| policy | `rm -rf /` is denied, `git status` is allowed |
| console | no errors or uncaught exceptions |

Run `pnpm --filter sunday-ide build` first. Exit code 0 means every check
passed; `--keep` leaves the temp folders for inspection. The only test seam
replaces the native Open Folder dialog, which automation cannot click.
Verified on Windows; Linux needs a display (`xvfb-run -a`).

## Roadmap

**Wave 2 — done:** Sunday Agent panel (chat, 4 modes, model picker, F1
estimate chip, burn meter, budget-pause UI, markdown, session persistence;
main-process agent calls are stubs until Wave 3), Terminal (xterm.js + real
PTY via `@lydell/node-pty`, multi-tab bottom panel, `Ctrl+\``), Search
(ripgrep via IPC, `rg` with pure-Node fallback), Command palette
(`Ctrl+Shift+P`, fuzzy filter, command registry).

**Wave 3 — done:** Settings (searchable modal, Editor/Terminal/Appearance
groups, persisted to `~/.sunday-ide/settings.json`, live-apply to Monaco +
Sunday Dark/Light themes), Source Control (git status/stage/unstage/commit,
Monaco diff viewer), Extensions (Open VSX browse/install/uninstall/
enable-disable; their themes, snippets, languages and TextMate grammars
apply, but code inside an extension does not run), Run & Debug (gutter
breakpoints, Node launch, output console, stop; full DAP is a follow-up).

**Still ahead:** real ext-agent/gateway wiring replacing the agent stubs,
packaging (electron-builder installers).
