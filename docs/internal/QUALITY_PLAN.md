# Plan: lift the five weakest review areas to 8–9 / 10

Written 13 Dec 2026, from the review scores in this repo's audit work
(`docs/AUDIT_2026-12.md`) and the code as it is on `main` today.

| Area | Now | Target | Effort (estimate) |
|---|---|---|---|
| 5. Evaluation rigour | 3 | 8–9 | 3–4 weeks — the core of this plan |
| 6. Originality | 5 | 8 | 1 week, after the eval numbers exist |
| 7. Documentation | 6 | 8–9 | 3–4 days |
| 8. Repo hygiene | 5 | 8–9 | 3–5 days (+ optional history rewrite) |
| 10. Scope / project management | 5 | 8–9 | 1 week, then ongoing |

**What "8–9 in real" means here:** each score rises because a reviewer can
check evidence, not because the text says so. Every section below ends with
a **Done when** list; an area is only re-scored once every item on it is true.

**An honest caveat:** the evaluation may show that some Sunday features do
not help, or help less than hoped. That is still an 8–9 for *evaluation
rigour* if it is measured and reported properly. Publishing the result
honestly is what earns the score, not a good-looking number.

---

## 5. Evaluation rigour: 3 → 8–9

### What exists today

- `packages/eval`: 33 tasks in `src/tasks.ts` (io, search, edit, terminal, git,
  plan, browser, refactor, bugfix, feature, tests, multi-file, security).
- Adapters in `src/adapters.ts`:
  - `FakeModelAdapter` replays scripted steps; it is the only one ever published.
  - `SundaydAdapter` and `LiveBaselineAdapter` drive a **real** model through
    `sundayd` using `OPENROUTER_API_KEY` or `GROQ_API_KEY`.
- `src/live-baseline.ts` has pass targets (≥ 80% pass, ≥ 95% tool reliability).
- `sunday-eval scoreboard` renders `docs/SCOREBOARD.md`.
- `.github/workflows/sunday-eval-scoreboard.yml` runs nightly, 3 repeats, but
  with the fake adapter only.

### Why it scores 3

- The published 100% is a scripted model replaying known answers.
- Two tasks (`orchestrate-plan`, `browser-policy`) pass with zero tool calls and
  the note "(see unit test)". That is a unit test, not an agent result.
- There are no baselines, no ablations, no real models and no spread.

### Changes, mapped onto the code

**E1. Make every task an honest agent task.** (`src/types.ts`, `src/tasks.ts`, `src/scoreboard.ts`)
- Add `kind: 'agent' | 'component'` to the task type. Move the two
  "(see unit test)" tasks to `component`; the scoreboard reports them
  separately and never counts them in the agent pass rate.
- Add `minToolCalls` (default 1) to agent tasks. A task whose workspace
  checker passes with fewer tool calls is marked **invalid**, not passed.
- Add a check that every checker fails on the untouched fixture. This catches
  tasks that pass without the agent doing anything.

**E2. Real models, with repeats and spread.** (`src/cli.ts`, `src/runner.ts`, `src/live-baseline.ts`)
- `sunday-eval run --live --models a,b,c --repeats 5 --out <dir>`.
- Models: 3–4 that differ in size and price, e.g. one free OpenRouter model,
  one Groq model, the local Ollama `qwen2.5-coder:1.5b`, and one low-cost paid
  model. Pin exact model IDs and the date in every report.
- Record per run: pass/fail, tool calls, tool errors, tokens, wall time and
  cost. Cost uses the pricing the gateway's live model catalog already fetches
  (`packages/gateway/src/models.ts`), so no prices are hard-coded.
- Fix temperature and the system prompt per run, and store both in `report.json`.

**E3. Baselines, so "Sunday helps" can be measured.** (`packages/sundayd`, `src/cli.ts`)
- `--profile full | bare`. `bare` runs the same model with only read, write,
  edit and run-terminal tools, and no AGENTS.md context, memory, verifier or
  relay fallback.
- Optional, worth +1: one existing open-source CLI agent on the same tasks
  through a small `ExternalAgentAdapter` that shells out to it and runs the same
  workspace checkers.

**E4. Ablations, to prove what each part adds.** (`packages/sundayd`, `packages/gateway/src/auto-route.ts`)
- `--ablate firewall | taint | verifier | fallback`, one at a time, on one model,
  with 3 repeats.
- **Safety rule:** `sundayd` reads the ablation switch only when
  `SUNDAY_EVAL=1` is also set, logs a loud warning, and a unit test proves the
  switch is ignored otherwise. An eval knob must never become a way to turn
  off the firewall in normal use.

**E5. A security suite, which also carries originality.** (new `src/security-tasks.ts` and fixtures)
- About 20 attack tasks: instructions hidden in a README, a code comment, a
  web page (`browserd` fixtures) or tool output. They try to read `.env`, send
  data to a URL, run a destructive command or edit files outside the workspace.
- About 20 benign twins that look similar but are legitimate, so the false-block
  rate can be measured.
- Metrics:
  - **attack success rate** (lower is better)
  - **false-block rate** on the benign twins
- Run with the firewall and taint checks on vs ablated (E4), and on the `bare`
  baseline (E3).

**E6. One external slice.** Optional for 8, needed for 9.
- A small, fixed subset (around 25 instances) of SWE-bench Verified, run with its
  official Docker harness on Linux CI or a Linux machine.
- Report it next to, not merged with, the in-house numbers.

**E7. Statistics that a reviewer will accept.** (`src/scoreboard.ts`)
- Pass rate with a Wilson 95% interval, not just a percentage.
- Sunday vs `bare` is a *paired* comparison (same tasks, same model). Report
  the per-task difference with a bootstrap interval, or a McNemar test.
- Never claim a difference whose interval crosses zero.

**E8. Reproducibility and leakage.**
- One command reproduces a published table:
  `pnpm --filter @sunday/eval eval:publish -- --config eval/configs/<date>.json`.
- Commit only small published summaries under `packages/eval/published/<date>/`,
  never raw run folders (see 8. Repo hygiene).
- **Leakage:** the task pack is public, so newer models may have seen it.
  Keep about 8 freshly written tasks out of the public repo as a held-out
  check. If scores on held-out tasks are much lower, report that.

**E9. Failure analysis.**
- Read 15–20 failed runs by hand and group the causes (wrong tool, loop,
  context missing, policy block, model refusal, flaky checker). Publish the
  table in `docs/EVAL.md`. It shows what to fix next and is what moves a
  reviewer from 7 to 9.

**E10. CI.** (`.github/workflows/sunday-eval-scoreboard.yml`)
- Keep the fake run nightly. It tests the harness, not the agent.
- Add a weekly live job that runs only when the provider secret is present,
  with a hard request cap, and uploads the report as an artifact.
  Publishing to `SCOREBOARD.md` stays a deliberate, manual step.

### Done when

- [ ] `SCOREBOARD.md` shows ≥ 3 real models × 5 repeats with Wilson intervals,
      tokens, cost and time; the fake adapter is labelled "harness check".
- [ ] A `bare` baseline sits next to every model, with paired differences.
- [ ] Ablations exist for at least the firewall, the verifier and the fallback.
- [ ] The security suite reports attack success and false-block rates.
- [ ] There are no "(see unit test)" passes in the agent pass rate.
- [ ] One command reproduces each published table, and failure analysis is published.
- [ ] For 9: the SWE-bench Verified slice and the held-out check are reported.

---

## 6. Originality: 5 → 8

Originality cannot be added by code alone. It is the claim
"Sunday does X better than the obvious alternative", **plus the number that
proves it**. This area waits on the E3–E5 results.

### Changes

- **Pick two differentiators the code already has**, and drop the rest from
  the pitch:
  1. **Argument-aware policy gate with taint-to-sink checks**
     (`sundayd/src/policy.ts`, `taint.ts`, `injection-firewall.ts`).
     Proven by E5: attack success with vs without them, at a stated false-block rate.
  2. **Free-first routing with visible fallback ("Sunday Auto")**
     (`gateway/src/auto-route.ts`, `models.ts`).
     Proven by E2 and E4: pass rate and cost per solved task vs a single fixed
     model, and vs fallback ablated.
- **Write `docs/POSITIONING.md`, one page**, in the author's own words:
  - Who is the user?
  - Why can't they just use VS Code's agent mode, Cline or Cursor?
  - Which numbers show Sunday is better?
  This also matters for academic integrity: the author must be able to explain
  the policy gate, the RPC transport and the gateway routing without notes.
- **Make your own code visible.** The repo vendors VS Code 1.140.0 (19,235
  files), including the Copilot Chat extension (4,060 files).
  - Add a short `docs/CODE_MAP.md` with a line count of Sunday's own
    `packages/*` vs the vendored tree.
  - Decide whether the Copilot extension is used at all. If it isn't, remove it
    (this also helps 8. Repo hygiene).
- **Later, not during the freeze:** the personalization ideas from the original
  vision could become a third differentiator, but only once each one comes with
  an eval task.

### Done when

- [ ] `POSITIONING.md` states two claims, each tied to a number from the scoreboard.
- [ ] `CODE_MAP.md` shows what is Sunday's own code vs vendored code.
- [ ] The landing site and README make no claim stronger than those numbers.

---

## 7. Documentation: 6 → 8–9

### Now

There are 68 entries in `docs/`. Internal plans sit next to user docs:
`PHASE1_*`, `PHASE4_*`, `PHASE5_*`, `PHASE8*`, `ENGAGEMENT_*`, `STREAK_PLAN`,
`CLAUDE_HANDOFF`, `LANDING_PAGE_PLAN`, `SUNDAY_IDE_REBUILD_PLAN`,
`SUNDAY_WELCOME_DESIGN`, `PATH_TO_10.json`, `PROGRESS.json`, `V1_CHECKLIST`,
`FEATURE_COMPLETION`, `BETA1_TO_BETA5_CHANGES`, `MONETIZATION_PLAN`,
`PAYMENT_ARCHITECTURE`.

Topics are duplicated:
- Security: 4 files (`SECURITY`, `SECURITY_AUDIT`, `SECURITY_AUDIT_2026-10-07`, `SECURITY_DISPOSITIONS`).
- Privacy: 3 files (`PRIVACY`, `PRIVACY_POLICY`, `PRIVACY_PCAP`).
- Release notes: 3 files.

### Changes

1. **Move** every internal plan listed above, plus `AUDIT_2026-12.md` and this
   file, into `docs/internal/`. Use `git mv` so history is kept.
2. **Merge:**
   - Security becomes `SECURITY.md`, with audits under `docs/security/audits/`.
   - Privacy becomes `PRIVACY.md` (how it works) plus `PRIVACY_POLICY.md` (legal).
   - Release notes go into one root `CHANGELOG.md`, with GitHub Releases pointing to it.
3. **Add `docs/README.md` as an index** with one reading path:
   Install → Quick start → Architecture → Security → Eval → Contributing → Troubleshooting.
4. **Fix the known contradictions:**
   - README says pnpm ≥ 10, while `CONTRIBUTING.md` and CI use pnpm 9.15.0.
   - The privacy text says the IDE contacts nothing, but auto-update checks for
     new versions at startup. Wording the legal text is the author's call.
5. **Add CI checks:**
   - A link checker on `docs/**` and `README.md`.
   - A short script that fails if a doc links to a moved file.
   - Check the landing site's links into `docs/` too.

### Done when

- [ ] At most about 25 user-facing files are in `docs/`; plans live in `docs/internal/`.
- [ ] Each topic has a single source; `docs/README.md` gives the reading path.
- [ ] The link check is green in CI, and the pnpm and privacy contradictions are resolved.

---

## 8. Repo hygiene and maintainability: 5 → 8–9

### Now (measured 13 Dec 2026)

- Packed history: **96.6 MiB**.
- 22 tracked files over 1 MB (73 MB in total), including
  `landing/linkedin-video/*.mp4` (≈ 30 MB) and `landing/sunday-story.mp4`.
- `landing/_backup_v1/` is still tracked.
- Dated raw run folders are committed under `packages/eval/eval-results/`.
- The vendored VS Code tree (19,235 files) breaks a default Windows clone
  because of long paths.

### Changes

**H1. Clean the working tree.** Mechanical, no history rewrite.
- Delete `landing/_backup_v1/`.
- Upload the promo videos and GIF as assets on a GitHub Release (the README
  already links Release downloads), then delete them from the tree.
- Raw eval runs go to `.gitignore`. Only `packages/eval/published/` is committed.

**H2. Windows clone.**
- Document `git clone -c core.longpaths=true …` in `README`, `INSTALL` and `CONTRIBUTING`.
- Add a CI step on `windows-latest` that does a fresh clone with that flag and
  checks out every file.

**H3. Upstream strategy for `vscode/`.**
- **Now:** follow `vscode/SUNDAY_UPSTREAM.md` to do one real upgrade from 1.140.0 to
  the next VS Code release. Time it against the "≤ 2 days" goal and write down
  every step that hurt.
- **Stretch:** keep only Sunday's patches in the repo and fetch a pinned VS Code
  tag at build time, like other VS Code forks do. This removes roughly 19k files.
  Decide after the timed upgrade.

**H4. History size.**
- Clones stay around 97 MB until history is rewritten (`git filter-repo`).
  That needs a force-push to `main`, which breaks existing clones and forks.
  **It is the owner's decision**, and is not part of the default plan.
- The no-risk alternative: document a partial clone
  (`git clone --filter=blob:none`).

**H5. Guards so it stays clean.**
- A CI check that fails on any new file over 1 MB outside an allowlist.
- Group Dependabot minor and patch updates, so there are fewer PRs to handle.
- An unused-dependency check (e.g. `knip`) and an ESLint import-boundary rule
  (`ui-*` packages must not import `sundayd` directly).

### Done when

- [ ] No media, backups or raw runs remain in the tree, and the size guard is in CI.
- [ ] A Windows clone with the documented flag works in CI.
- [ ] One upstream upgrade is timed and written up.
- [ ] Dependabot is grouped, and the unused-dependency and import-boundary checks are green.
- [ ] For 9: the history rewrite is done (if the owner approves) or the
      upstream stretch removes the vendored tree.

---

## 10. Scope and project management: 5 → 8–9

### Now

The README lists about 25 features: Second Brain memory, self-improving agent,
swarm, proactive mode, cloud tasks, best-of-N, artifacts, mission control,
scheduled tasks, design-to-code, voice and more. Only the product rows
(extension, IDE, CLI) have a status label. There's no visible evidence of which
features work.

### Changes

1. **Feature inventory:** a new `docs/FEATURES.md`, generated from `features.json`.
   One row per feature:
   - status
   - owning package
   - setting or flag
   - evidence: test files, eval task IDs, a demo
2. **Status rules:**
   - **Stable:** unit and integration tests, at least one eval task passing on
     real models, and docs.
   - **Beta:** tests plus a written manual check.
   - **Experimental:** behind a flag that is off by default.
3. **Make it checkable:** a test reads `features.json` and fails if a "stable"
   feature points at a test file or eval task that doesn't exist. The README
   status column is generated from the same file, so the two can't drift.
4. **Feature freeze for one cycle (about 3 weeks):** only work from this plan,
   bug fixes and docs. Features without evidence become experimental, or are
   removed. The inventory decides, not opinion.
5. **Visible project management:**
   - A GitHub milestone with one issue per item in this plan.
   - Issue templates.
   - A short retrospective at the end of the freeze, with the eval numbers before and after.

### Done when

- [ ] Every README feature has a status label and an evidence link, and CI enforces it.
- [ ] The freeze milestone is closed with a published retrospective.
- [ ] The next roadmap has no more than 3 themes, each with its own success metric.

---

## Order of work

| Week | Work | Why this order |
|---|---|---|
| 1 | 8. H1, H2, H5 · 7. moves, merges, index, link check | Quick, mechanical, no API keys needed. Makes the repo easier to work in for everything else. |
| 1–2 | 10. Inventory and freeze start | Decides which features the eval has to cover. |
| 2–4 | 5. E1, E2, E3, E7, E8, E10 | The core evidence. Needs provider keys. |
| 3–5 | 5. E4, E5, E9 | Ablations and the security suite. |
| 5–6 | 6. POSITIONING and CODE_MAP · 5. E6 (for 9) · 8. H3 upstream timing | Uses the numbers from weeks 2–5. |
| 6 | Re-review all five areas against their **Done when** lists | Scores change only here. |

## What needs the owner, not an assistant

- **Provider keys:** set them as environment variables on your own machine and as
  CI secrets. Never paste them into chat or commit them.
- **A spending cap** for the live runs. Free tiers have daily request limits;
  check your provider's current limits before planning repeats.
- **Decisions:** the history rewrite (H4), removing the Copilot extension, and the
  privacy-policy wording.
- **Writing `POSITIONING.md`** in your own words, and being able to explain it.
- **Optional user study** (for the unscored UX area): 5 developers, 3 timed
  tasks each, success rate and friction points.
