# Releasing the Sunday desktop app

The checklist for every `vX.Y.Z` desktop release. Work through it in order.
If a step fails, stop there and fix it; don't skip ahead.

## Four states of "done"

Say exactly which state something is in. A commit is not a release.

| State | Means | Evidence |
|---|---|---|
| **Built** | The code compiles and its tests pass on a machine. | Local test and build output. |
| **Pushed** | The commit is on `main` and CI is green on Windows, macOS and Linux. | The green CI runs for that commit. |
| **Verified** | The packaged app was launched and used, not just built. | The smoke gate below, plus the full app check. |
| **Live** | Users get it: the release is published, the site shows it, and the in-app updater offers it. | `node scripts/check-release.mjs --published` passes. |

v2.2.0 and v2.3.0 went out "built and pushed" with the Windows agent unable
to start. Every check here is meant to stop that from happening again.

## Before tagging

0. **Repository secret `SUNDAY_GOOGLE_CLIENT_SECRET`** (once). Google requires
   the client secret of Sunday's "Desktop app" OAuth client to finish a
   sign-in, even with PKCE. Copy it from Google Cloud Console > APIs & Services
   > Credentials > the Desktop client, and add it under the repository's
   Settings > Secrets and variables > Actions. The release workflow builds it
   into the app and stops if it is missing. For a local build, set the same
   variable in your environment before `pnpm build`; never commit it.
1. **CI is green on all three OSes** for the commit you will tag: product
   tests, repo health, and the IDE's own workflows.
2. **Full test suite.** Run `pnpm -r test` from the repo root. Failures that
   only happen on one machine (for example the symlink test without Developer
   Mode) must be named in the release notes' "not verified" section.
3. **Full app check on Windows, in dev and packaged.** All checks must pass in
   both:
   ```
   cd packages/sunday-ide
   pnpm build && node scripts/feature-check.mjs
   pnpm package:win && node scripts/feature-check.mjs --packaged dist-installer/win-unpacked/Sunday.exe
   ```
4. **Version and notes.**
   - Bump `packages/sunday-ide/package.json`.
   - Write `docs/releases/X.Y.Z.md`.
   - Turn `## Unreleased` in `CHANGELOG.md` into `## X.Y.Z — YYYY-MM-DD`, and
     put X.Y.Z first on its "Full release notes" line.
   - Update the website pages (`landing/src/`), then rebuild them with
     `node landing/scripts/build.mjs`.
5. **Version check.** `node scripts/check-release.mjs` must pass. It compares
   the notes, the changelog and every website page with the app's version.
   CI runs it on every push and again before a tag builds.
6. Commit as `chore(release): X.Y.Z`, push, and wait for CI to go green.

## Tag and build

7. Push the tag `vX.Y.Z`. It must equal the app version; `prepare` refuses
   anything else. `sunday-ide-release.yml` then:
   - builds and unit-tests the app on Windows, macOS and Linux;
   - **runs the smoke gate** on each packaged app (launch, open a folder, one
     window only, one full agent turn through the real daemon, no console
     errors);
   - uploads the installers and `SHA256SUMS-desktop.txt` to a **draft**.

   If the smoke gate fails, nothing reaches the draft. Download the
   `smoke-shots-<OS>` artifact: it has a screenshot for each failed check
   and the app's last output. Fix the code, delete the draft and the tag, and
   tag again. Reusing the version is safe only while the draft is
   unpublished, because the updater sees published releases only.

## Publish

8. **Check the draft.** It needs all 9 files. Every installer's SHA-256 must
   match `SHA256SUMS-desktop.txt` and GitHub's own digest.
9. **Publish** the draft as the latest release.
10. **Live check.**
    ```
    node scripts/check-release.mjs --published
    ```
    It confirms that the latest release is vX.Y.Z with every installer, the
    live site says "vX.Y.Z is out", and the GitHub About text names no other
    version. The site deploy takes a minute or two after the push.
11. **Hosted gateway**, if `packages/hosted-gateway` changed: redeploy it
    (see `packages/hosted-gateway/DEPLOY.md`). Then check that `/health`
    reports the new commit.

## After the release

- Update `docs/internal/PROGRESS.json`.
- Statuses in `docs/features.json` move only with evidence. Nothing is
  "Stable" until live-model eval runs are published.
- Anything the release could not verify (macOS or Linux by hand, a real
  model, code signing) stays listed in the release notes. Signing options
  and their costs: [CODE_SIGNING_OPTIONS.md](CODE_SIGNING_OPTIONS.md).
