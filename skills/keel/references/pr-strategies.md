# PR Decomposition Strategies

Keep one reviewable change together. Split by independent outcomes and risk, not line counts or a fixed number of PRs.

## Decision Matrix

| Signal | Strategy | PR Topology |
| --- | --- | --- |
| One clear behavior | `single-surgical` | `<base> -> feat/<slug>` (1 PR) |
| Cross-layer uncertainty | `spike-then-carve` | Unmerged `spike/<slug>` -> `/keel-carve` -> reviewable PRs |
| Tangled target module where a seam makes the feature tiny | `prefactor-then-feature` | `01-refactor` (0 behavior change) -> `02-feature` |
| Clear domain rules, separable end-to-end user increments | `tracer-slices` | Independent vertical slices or a verified stack |
| Breaking rename, type, or schema cutover across callers | `expand-migrate-contract` | `01-expand` -> parallel migrations -> contract |
| Disjoint subsystems sharing one new contract needing joint QA | `parallel-integration` | `int/<slug>` contract commit <- N parallel workers -> `main` |

## Strategy Notes

- **`spike-then-carve`**: Prove only the open empirical hypotheses in `<repo>.worktrees/<slug>-spike` (optional Draft PR labeled `[DO NOT MERGE - carve source]`), record findings in `keel_workstream` (`record_spike`), then invoke `carve`.
- **`tracer-slices`**: Cut **vertical** tracer bullets (storage + domain + UI/CLI + behavior test). Branch independently off `main` whenever file fences are disjoint; stack only when slice `k+1` imports code introduced in slice `k`.
- **`expand-migrate-contract`**: Follow `principle-migrate-callers-then-delete-legacy-apis` — keep `main` green at every step by deleting the legacy path only in the final Contract PR once zero callers remain.
