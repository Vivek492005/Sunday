# Sunday Maintainer Runbook

The bus-factor document: everything needed to keep Sunday alive if the
maintainer disappears.

## Secrets & keys

| Secret | Where it lives | Rotation |
|---|---|---|
| GitHub PAT | Never stored — one-time use via env passthrough, then discarded | N/A |
| OpenRouter API key | `OPENROUTER_API_KEY` env var on dev/release machines | Via provider dashboard |
| Groq API key | `GROQ_API_KEY` env var | Via provider dashboard |
| `SUNDAY_HOSTED_*` | Operator env (hosted gateway only) | Per deployment |

**Rule**: No secret is ever committed, logged, or stored in memory files.

## Cutting a release

1. Ensure `main` is green on all 3 CI platforms.
2. Bump versions: `packages/*/package.json` + root.
3. Update `CHANGELOG.md` with the release section.
4. Commit: `chore: release vX.Y.Z`.
5. Tag: `git tag vX.Y.Z` (must equal `packages/sunday-ide/package.json` version).
6. Push the tag — `sunday-ide-release.yml` builds Windows/macOS/Linux installers into a **draft** release, and `windows-package.yml` adds the agent VSIX.
7. Check every file in the draft (sizes, `SHA256SUMS-desktop.txt`), then publish it.
8. Confirm the website and README download links (`/releases/latest/download/...`) resolve.
9. Update `docs/maintainers/RELEASE_GATES.md` evidence.

## CI configuration

- `.github/workflows/product-tests.yml` — `pnpm -r test` on Windows, macOS and Linux.
- `.github/workflows/sunday-ide-release.yml` — desktop IDE installers (3 OSes) on `v*` tags.
- `.github/workflows/windows-package.yml` — Windows installer packaging.
- `.github/workflows/deploy-landing.yml` — landing page → GitHub Pages.
- Secrets needed: none for public builds (all read-only).

## Landing page

Source: `landing/` → deployed via `deploy-landing.yml` to
`https://vivek492005.github.io/Sunday/`. Push to `main` auto-deploys.

## Key contacts & accounts

- GitHub org/user: `Vivek492005`
- License: Apache-2.0, copyright "Sunday"
- The VS Code fork (`vscode/`) was removed in December 2026; see `docs/internal/fork-era/`.

## If something breaks

1. Check CI status on the latest `main` commit.
2. `git log --oneline -10` for recent changes.
3. Soak test: `node scripts/soak-test.mjs --duration=5m`.
4. Roll back: `git revert` the suspect commit, push, CI rebuilds.
