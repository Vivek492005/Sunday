# Sunday Eval Scoreboard

> Generated 2026-12-13T05:56:11.267Z · task pack v3 · 54 task-runs pooled

Public, reproducible model benchmark for Sunday agents: every model runs
the same versioned task pack with fixed seeds and hidden checkers.
Cost-per-successful-task counts **only verifier-passing tasks** (F1);
loop-trigger rate replays each transcript through the F2 LoopGuard.

## Summary

| Model | Profile | Runs | Tasks | Pass rate | 95% interval | Tool reliability | Median time | Cost / success | Loop-trigger rate |
|---|---|---|---|---|---|---|---|---|---|
| fake-scripted | full | 2 | 27 | 100.0% (range 100.0%–100.0%) | 87.5%–100.0% | 100.0% | 18ms | 1.7 req | 0.0% |

## Per-category pass rates

| Model | bugfix | edit | feature | git | io | multi-file | refactor | search | security | terminal | tests |
|---|---|---|---|---|---|---|---|---|---|---|---|
| fake-scripted | 100.0% (10/10) | 100.0% (4/4) | 100.0% (10/10) | 100.0% (2/2) | 100.0% (6/6) | 100.0% (4/4) | 100.0% (6/6) | 100.0% (2/2) | 100.0% (4/4) | 100.0% (2/2) | 100.0% (4/4) |

## Methodology

- **Task pack**: versioned (`TASK_PACK_VERSION`), fixed seeds, deterministic fixtures;
  checkers run in-process and are never visible to the model under test.
- **Pass** = the hidden checker accepted the resulting workspace state.
- **95% interval**: Wilson score interval over tasks for a single run. With
  repeats, the union of a bootstrap over tasks (10,000 resamples, fixed seed)
  and Wilson over the distinct tasks: repeats of one task are not independent
  samples, and the bootstrap alone collapses when every task passes.
- **Sunday vs bare**: per-task difference of mean pass rate, bootstrap interval
  over tasks, and an exact McNemar test on the first repeat of each task.
- **Tool reliability** = fraction of tool calls that were schema-valid and error-free.
- **Cost / success** = mean cost over verifier-passing tasks only (F1 metric).
  USD via per-model token pricing when tokens are reported; otherwise gateway requests.
- **Loop-trigger rate** = fraction of tasks where the F2 LoopGuard tripped ≥1 time
  when replaying the transcript (same tool+args repeats, failure repeats,
  apply/revert ping-pong, spend-without-progress).
- **Reproduce**: `sunday-eval run [--live] --out eval-results/<ts>` then
  `sunday-eval scoreboard --runs eval-results --out docs/SCOREBOARD.md`.

_Pass rates pool repeats; the range in brackets is the spread between repeats._

> **Scripted run.** The fake adapter replays fixed tool calls, so these numbers
> test the harness and checkers, not any model. They are not model results.

## Run manifest

| Field | Value |
|---|---|
| Config | `fake-smoke` — Scripted adapter, all public tasks, 2 repeats. Tests the harness and checkers, not a model. |
| Adapter | fake |
| Models | `fake-scripted` |
| Profiles × repeats | full × 2 |
| Git commit | `c0f68df0d631` (uncommitted changes) |
| Node / platform | v26.7.0 / win32-x64 |
| Task pack | v3, sha256 `9e899767f4e82ae1` |

Reproduce: `pnpm --filter @sunday/eval eval:publish -- --config configs/fake-smoke.json`.
Re-render this table from its data: `pnpm --filter @sunday/eval eval:publish -- --render published/fake-smoke`.
