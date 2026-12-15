# Fork-era maintainer docs (archived)

Until December 2026 the repository vendored the full VS Code source in
`vscode/` and built a second IDE from it (the `ide-v1.0.0` release). That fork
was removed from `main`; the Sunday IDE is now only `packages/sunday-ide`,
which bundles VS Code's backend pieces (language servers, js-debug, ripgrep,
file watcher) instead of forking the editor.

These documents only make sense for the fork and are kept as a record:

- [UPGRADE.md](UPGRADE.md) — upstream VS Code upgrade rehearsal
- [WORKBENCH_DEPENDENCY_MAP.md](WORKBENCH_DEPENDENCY_MAP.md) — map of the fork's workbench code
- [SAFE_CHANGE_GUIDELINES.md](SAFE_CHANGE_GUIDELINES.md) — checklist before editing the fork
- [BETA_RELEASE_CHECKLIST.md](BETA_RELEASE_CHECKLIST.md) — the 1.0-beta release procedure

The fork's source is still in git history (last commit that contains it:
the parent of the commit that removed it).
