# Changelog

## 0.2.4

- Add `/advice` as an alias for `/advise` and route both commands through `session.send` so Stage 3 skill and PR-strategy advice appears directly in Copilot App and Copilot CLI chat, including before `.git/keel` has an open workstream.
- Add `--print` (`-p`) to `/advise` and `/advice` for 0-token deterministic advisor output via `session.log`.
- Wrap every `skills/*/SKILL.md` frontmatter `description` in double quotes so YAML colons parse cleanly and `/keel` loads reliably.
- Enforce double-quoted skill descriptions and 1-to-1 `extension.json` command handler bindings in `tests/validate.mjs`.

## 0.2.3

- Resolve existing path ancestors with `realpathSync.native` in `canonicalComparePath` so Windows 8.3 short paths, junctions, and symlinks match.
- Add a regression test for `canonicalComparePath` on directory junctions and symlinks when child directories do not exist yet.

## 0.2.2

- Read active workstream context automatically in `keel_advise_skills` and `/advise` when `description` is omitted.
- Add unit tests for workstream-backed `/advise` synthesis.
- Add cross-platform CI on `windows-latest` and `ubuntu-latest`, tag-verified GitHub Release automation, and workflow validation checks in `tests/validate.mjs`.

## 0.2.1

- Shorten always-loaded skill descriptions to 32 words or fewer and front-load trigger branches.
- Deduplicate `/grill-docs` and dual-launch child-session steps into single sources of truth.
- Remove `extension.json` schema parameter names from skill prose and enforce that check in `tests/validate.mjs`.
- Add explicit `Done when:` completion criteria to all procedural skill stages and steps.

## 0.2.0

- Add `/keel` orchestrator with GitHub (`#142`) and Azure DevOps (`AB#1234`) intake, parallel `Learn` and per-ticket `Autopilot` child sessions, and sibling worktree management (`/wt`).
- Add `/grill-docs` with an `auto` frontier subagent panel and a taste-only human gate.
- Add `/carve` spike splitter with a 100%-accounted hunk ledger (`slice`, `rewrite`, `drop`) and `stack-top` drift auditing.
- Add `/teach-me`, the `keel-learn` canvas, and the `skill-flow-atlas` canvas.
- Add `keel_advise_skills` (`/advise`) for `pstack` and `mattpocock-skills` routing and PR strategy selection.
- Add dormant `extensions/keel/extension.json` sidecar (`schemaVersion: 1`, `initialization: "module"`) for zero-process startup overhead.
