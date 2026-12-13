# Published eval results

Only results someone has decided to publish live here: small `report.json` and
`RESULTS.md` summaries, one folder per run set, named `<date>-<what>`.

Raw runs go to `packages/eval/eval-results/`, which git ignores. To publish a run,
copy its summary here and say in the folder name which adapter or models it
used.

| Folder | What it is |
|---|---|
| `2026-10-01-fake-scripted` | Harness check with the scripted fake adapter (no real model). It shows that the harness and checkers work. It says nothing about agent quality. |
