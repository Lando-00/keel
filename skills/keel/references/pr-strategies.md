# PR Decomposition Strategies

Keep changes under ~300 logic lines at a single module seam in one surgical PR; slice larger, riskier, or multi-concern changes along clean seams using the matrix below.

## Decision Matrix

| Signal | Strategy | PR Topology |
| --- | --- | --- |
| <=1 seam, <=~300 logic LOC, clear behavior | `single-surgical` | `main -> feat/<slug>` (1 PR) |
| Cross-layer fog (DB + API + UI + auth/perf) | `spike-then-carve` | Unmerged `spike/<slug>` -> `/keel-carve` -> 2–5 PRs |
| Tangled target module where a seam makes the feature tiny | `prefactor-then-feature` | `01-refactor` (0 behavior change) -> `02-feature` |
| Clear domain rules, separable end-to-end user increments | `tracer-slices` | 2–5 narrow vertical slices (parallel off `main` or stacked) |
| Breaking rename, type, or schema cutover across 15+ callers | `expand-migrate-contract` | `01-expand` -> parallel `02a..02k-migrate` -> `03-contract` |
| Disjoint subsystems sharing one new contract needing joint QA | `parallel-integration` | `int/<slug>` contract commit <- N parallel workers -> `main` |

## Strategy Notes

- **`spike-then-carve`**: Prove only the open empirical hypotheses in `<repo>.worktrees/<slug>-spike` (optional Draft PR labeled `[DO NOT MERGE - carve source]`), record findings in `keel_workstream` (`record_spike`), then invoke `carve`.
- **`tracer-slices`**: Cut **vertical** tracer bullets (storage + domain + UI/CLI + behavior test). Branch independently off `main` whenever file fences are disjoint; stack only when slice `k+1` imports code introduced in slice `k`.
- **`expand-migrate-contract`**: Follow `principle-migrate-callers-then-delete-legacy-apis` — keep `main` green at every step by deleting the legacy path only in the final Contract PR once zero callers remain.
