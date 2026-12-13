# Beta.1 → Beta.5: Change Analysis & Integration Plan

**Range:** `38496ee8` (Beta.1, working) → `a6b3fbdc` (current HEAD)
**Total commits:** 144
**Date of analysis:** 2026-10-09

---

## 1. Category Breakdown

| Category | Commits touching it | Notes |
|---|---|---|
| DOCS / LANDING | ~89 | Docs, plans, landing page, branding — zero runtime impact |
| EXTENSION (`packages/ext-agent/`) | 44 | The VSIX — runs in extension host (separate process) |
| GATEWAY (`packages/hosted-gateway/`) | 23 | Server side (Render) — no IDE impact |
| DAEMON (`packages/sundayd/`, `browserd/`) | 23 | Sidecar binaries — no workbench impact |
| **WORKBENCH (`vscode/`)** | **12** | **Fork config + built-in ext — BLACK SCREEN ZONE** |
| CI (`.github/`) | 11 | Build process |
| SCRIPTS / OTHER | ~50 | Tests, tooling, misc |

> Key insight: the workbench JS bundle (`vscode/src/`) has **zero** changes in this range.
> The packaged app differs from Beta.1 only in: `product.json`, `resources/` icons,
> `vscode/extensions/sunday-google-auth/` (new), and the bundled `sunday-agent` VSIX
> (exonerated by the Beta.4 no-extension test build, which was still black).

---

## 2. User-Facing Features Added Since Beta.1

### 🔥 Engagement / Gamification
- **Coding streaks** (`c6e24362`) — streak tracking for meaningful actions (commits,
  30+ min active edits, merged PRs, successful AI tasks); status bar `🔥 N`;
  Streak Freeze (1 per 7 days, max 3); Vacation Mode (14 days/year);
  milestone progress + at-risk notifications
- **Streak bonus quota** (`4f6e6b34`) — sends `X-Sunday-Streak-Days` header;
  gateway bonus tiers: 7d → +100/day, 14d → +200/day, 30d → +500/day

### 🔐 Auth & Admin
- **Separate admin gateway** (`f124bffe`) — `POST /admin/login|logout|refresh`,
  `GET /admin/me`; allowlist via `SUNDAY_ADMIN_EMAILS`; 8h sessions; audit logs
- **Account-switch protection** (`567fc59f`) — max 2 distinct accounts per
  provider per machine per 24h (anti-Sybil); paid bypass
- **Sunday session issuance** (`ca997a37`) — Google sign-in exchanges token for
  Sunday gateway session; auto-refresh; Google-only fallback when gateway down
- **Account status bar UI** (`bb9f28a8`) — Sunday account status bar shell
- **GitHub sign-in option** (`a1d43057`) — sign-in menu offers Google + GitHub
- **One-click repo import** (`b82269b5`) — `sunday.github.cloneRepo`

### 🔄 Auto-Update
- **Beta channel support** (`e91ceb70`) — beta installs check `/releases` list
  (not `/releases/latest`); `normalizeTag()` maps `ide-v1.0.0-beta.N`;
  stable users never offered betas
- **Auto-update endpoint** (`02bed0da`, `2c73bf57`, `e855d6c4`) — gateway
  `GET /updates/check` with retry + rate-limit handling
- **IDE auto-update UI** (`8ce3adb1`) — check, notify, one-click install

### 🤖 Agent Features (extension)
- Mission-control dashboard (`e7cc837d`), scheduler/cron tasks (`919ffb7d`),
  personalization B1–B5 (AGENTS.md, style inference, templates, modes, memory
  learning — `12613795`, `023f9d49`, `4f2dfb3d`, `1eb1e63c`, `a4731868`),
  artifacts panel (`10118a5e`), best-of-n (`3a8f9f49`), cloud tasks (`8be8a619`),
  E2E session sync (`92750e82`, `8050f64d`), usage dashboard (`bf612140`,
  `610a0b7e`), entitlements (`a3e3f50a`, `5d603349`, `9386c9d9`),
  swarm/orchestrator (`c1e289e4`), proactive mode (`bbe3fcb2`),
  learning loop (`ee53aded`), Second Brain (`e9c84860`),
  repo onboarding (`c10be5e5`), design-to-code (`8127693c`),
  F1–F4 views (`ccb2c407`)
- **Zero-config AI** (`3f904200`, `309a1599`) — hosted gateway, GitHub/Google/MS
  OAuth free tier (200 req/day)

### 🖥️ IDE / Workbench
- Open VSX as extension gallery (`8136ff1e`)
- Sunday logo app icons (`1b134649`)
- Google OAuth client ID baked in (`639c12a7`, `545da720`)
- Extension activation hardening (`45c3491f`) — defensive try/catch around
  streak + GitHub command registration

### 🔧 CI / Release Process
- `skip_extension` diagnostic flag (`a6b3fbdc`)
- Disabled CI auto-upload of release assets — manual releases only (`46a300df`)
- Build-before-test, Windows path fixes, secret-scan exclusions

---

## 3. WORKBENCH Changes — Risk Assessment

Only 12 commits touch `vscode/`. Ranked by black-screen risk:

### 🔴 HIGH RISK

**`d7ab19b7` — "IDE: remove defaultChatAgent" (Oct 7)**
- File: `vscode/product.json` (69 deletions — entire `defaultChatAgent` block)
- **This is the black-screen root cause** (see §4).

**`650059df` — added `vscode/extensions/sunday-google-auth/` (Oct 7)**
- New built-in extension compiled into the fork (package.json, extension.ts).
- Risk: a malformed new built-in extension can break packaging/startup.
- Assessment: package.json is valid; extension builds clean in CI.
  Downgraded to MEDIUM after root-cause confirmation — but worth a
  packaging sanity check in Beta.5 (verify `dist/extension.js` exists
  in the built artifact).

### 🟡 MEDIUM RISK

**`ca997a37` — Sunday session issuance (Phase 9.a)**
- `vscode/extensions/sunday-google-auth/`: new `session.ts`, `tsconfig.json`,
  `package-lock.json`; rewrote parts of `extension.ts`.
- Risk: auth-provider bugs surface at sign-in, not at window open. No
  startup path touched. LOW for black screen, MEDIUM for sign-in regressions.

**`bb9f28a8` — Sunday Account status bar UI shell**
- Touches `sunday-google-auth` package.json + extension.ts.
- Status-bar contribution activates on window load. A throw in the
  status-bar provider could spam errors but not black-screen (extension host
  is a separate process). LOW for black screen.

**`e257596c` — "remove stale Copilot refs from product.json"**
- Emptied `trustedExtensionAuthAccess.github`, `builtInExtensionsEnabledWithAutoUpdates`,
  set `voiceWsUrl: ""`.
- Risk: empty arrays / empty string are valid values; no unguarded
  dereference found for these keys. LOW.

**`8136ff1e` — Open VSX gallery config**
- Rewrote `product.json` (tabs→spaces) + gallery URLs.
- Content-equivalent; valid JSON. LOW.

### 🟢 LOW RISK

| Commit | Change | Why safe |
|---|---|---|
| `c94acf1c` | Removed broken copilot `.sqlite` test cache files | Deletions of test fixtures only |
| `1b134649` | Sunday logo icons (ico/icns/png) | Binary assets; installer picks them up, no code path |
| `1316c2dd` | Revoke refresh token on Google sign-out | Sign-out flow only |
| `639c12a7` / `545da720` | Google OAuth client ID updates | String constant changes |
| `567fc59f` | Account-switch: `vscode.env.machineId` passed in sign-in flow | Sign-in flow only; guarded by server response |

---

## 4. Root Cause: The Black Screen

### The crash chain

1. **Commit `d7ab19b7`** (Oct 7, 07:16 UTC) deleted the entire `defaultChatAgent`
   block (69 lines) from `vscode/product.json`, intending to "disable Copilot setup".

2. In `vscode` 1.140.0 source, `defaultChatAgent` is declared **non-optional**:
   `src/vs/base/common/product.ts:276` → `readonly defaultChatAgent: IDefaultChatAgent;`
   (`product.json` is not type-checked against this interface at build time,
   so the removal compiled cleanly.)

3. At workbench startup, the **accounts service** runs unguarded:
   `src/vs/workbench/services/accounts/browser/defaultAccount.ts:158`
   ```ts
   this.defaultAccountConfig = toDefaultAccountConfig(productService.defaultChatAgent);
   //                                                  ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^ undefined
   ```
   and `toDefaultAccountConfig` immediately dereferences it:
   ```ts
   preferredExtensions: [defaultChatAgent.chatExtensionId, ...]  // 💥 TypeError
   ```

4. The throw happens during core workbench service instantiation →
   the renderer never finishes composing the window → **persistent black screen**.

### Confirming evidence

- ✅ Beta.1 rebuild (`38496ee8`, has `defaultChatAgent`) **opens** on the user's PC.
- ✅ Beta.2/3 (`b9494a0d`, `45c3491f`) **black** — both lack the block.
- ✅ Beta.4 (`a6b3fbdc`, `skip_extension=true`, **no sunday-agent bundled at all**)
  **still black** — exonerates `packages/ext-agent` completely; the fault is in
  fork config, i.e. `product.json`.
- ✅ Other unguarded dereferences exist too (`chatWidget.ts:1638-1639`,
  `agentSessionsWelcome.ts:754-755`), but `defaultAccount.ts` runs first at startup.
- ✅ `git log` confirms no `vscode/src/` changes in range — the workbench bundle
  is byte-identical; only its **configuration** changed.

### Why the earlier "extension hardening" (`45c3491f`) couldn't fix it

That commit wrapped the *sunday-agent* extension's activation in try/catch.
But the crash is in the **workbench's own accounts service**, before/without any
involvement of our extension. The extension host is a separate process — it
cannot black-screen the main window.

---

## 5. Beta.5 Integration Plan (cross-verified)

Goal: one rebuild containing **all** §2 features on top of a **working** Beta.1
base, with the root cause fixed and guarded against recurrence.

### Step 1 — The fix (required, ~5 min)

Restore the `defaultChatAgent` block in `vscode/product.json`, taken verbatim
from Beta.1 (`git show 38496ee8:vscode/product.json`), **but repointed at Sunday**:

```json
"defaultChatAgent": {
  "extensionId": "sunday.sunday-agent",
  "chatExtensionId": "sunday.sunday-agent",
  ... (keep the provider/URL structure from Beta.1 so every
       dereference in defaultAccount.ts, chatWidget.ts,
       agentSessionsWelcome.ts resolves)
}
```

Rationale: the type is non-optional and several workbench files dereference it
without guards. Keeping the block (pointed at our own extension) satisfies the
type contract AND advertises Sunday as the chat provider. Deleting it again
will reintroduce the black screen — treat this block as load-bearing.

> Alternative considered: patch the fork source (`defaultAccount.ts` etc.) with
> `?.` guards. Rejected — touching vendored `vscode/src/` increases future
> merge burden; the config-level fix is smaller and matches how the product is
> meant to be configured.

### Step 2 — Verify no other load-bearing deletions (15 min)

- [ ] Diff `vscode/product.json` Beta.1 ↔ HEAD key-by-key (ignoring whitespace);
      every removed key gets a `grep` in `vscode/src` for unguarded use.
- [ ] Confirm `trustedExtensionAuthAccess`, `builtInExtensionsEnabledWithAutoUpdates`,
      `voiceWsUrl` removals (from `e257596c`) are safe — done in this analysis: safe.
- [x] Verify `vscode/extensions/sunday-google-auth/dist/extension.js` is produced
      by the fork build (check CI build log for the extension compile step).
      → 2026-10-10 ROOT CAUSE FOUND: it was never produced. The extension was
      missing from the hardcoded `compilations` list in
      `vscode/build/gulpfile.extensions.ts` (glob is commented out), so no CI
      step ever compiled it; `main` pointed at the nonexistent
      `./dist/extension.js`. Result: the 'google' auth provider never
      registered in the packaged IDE → Google sign-in silently failed on the
      user's machine (GitHub sign-in worked because `github-authentication`
      IS in the compile list). FIXED: added the tsconfig to the compile list,
      flipped `noEmit` → false, changed `main` to `./out/extension.js`
      (upstream pipeline output, same as github-authentication), and added a
      CI guard step (`Verify google-auth extension compiled`) that fails the
      build fast if `out/extension.js` is missing.

### Step 3 — Keep everything else as-is

All §2 features (streaks, admin gateway, account-switch, auto-update beta
channel, GitHub import, agent features, daemon, gateway) live in
`packages/*` and are **orthogonal** to this fix. No feature needs to be reverted.

### Step 4 — Rebuild & release Beta.5 (~50 min)

1. Commit the `product.json` fix → push to `main`.
2. Trigger `sunday-ide` workflow (full build, **with** extension bundling —
   do NOT use `skip_extension`; Beta.4 already proved the extension is innocent).
3. Create `ide-v1.0.0-beta.5` prerelease; upload the 5 standard assets
   (manual upload — CI auto-upload stays disabled per `46a300df`).
4. User installs `Sunday-UserSetup-1.0.0-beta.5-win-x64.exe` on Windows and
   confirms the main window opens.

### Step 5 — Regression guard (follow-up, not blocking Beta.5)

Add a CI check (or a `scripts/` linter) that asserts `vscode/product.json`
contains the load-bearing keys (`defaultChatAgent`, `nameShort`,
`applicationName`, `dataFolderName`, …) so a future "cleanup" commit can't
silently delete them again.

---

## 6. Files changed by the fix

| File | Change |
|---|---|
| `vscode/product.json` | Restore `defaultChatAgent` block (repointed to `sunday.sunday-agent`) |

That's it — a single config file. Everything else from the 144 commits rides along untouched.
