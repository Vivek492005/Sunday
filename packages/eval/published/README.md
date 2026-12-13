# Published eval results

Each folder is one published run set, made by one command from a config in
[`../configs/`](../configs/):

```sh
pnpm --filter @sunday/eval build
pnpm --filter @sunday/eval eval:publish -- --config configs/<name>.json
```

A folder holds only small, reviewable files:

- `summary.json`: per-task outcomes for every model, profile and repeat, plus a
  manifest (git commit, Node version, task-pack version and a hash of the task
  pack including its checker code).
- `SCOREBOARD.md`: rendered from `summary.json` alone. A test re-renders every
  folder and fails if the table was edited by hand or no longer matches.

Raw run folders go to `packages/eval/eval-results/`, which git ignores.

| Folder | What it is |
|---|---|
| `fake-smoke` | Scripted adapter, all public tasks, 2 repeats. Tests the harness and checkers; says nothing about any model. |
| `2026-10-01-fake-scripted` | An older harness check in the previous format (`report.json` + `RESULTS.md`). Kept for history. |

No live-model results are published yet.
