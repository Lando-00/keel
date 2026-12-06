# PR Decomposition Strategies

Choose the **simplest strategy that keeps every reviewable PR coherent, green, and honest about risk**. Never split a 120-line single-seam change into artificial micro-PRs, and never ship a 1,500-line multi-concern ball of mud as one review PR.

## Decision Matrix

| Signal | Best Strategy | Typical PR Count |
| --- | --- | --- |
| <=1 module seam, clear behavior, <=~300 net logic LOC, 0 spike unknowns | `single-surgical` | 1 PR |
| Cross-layer fog (DB + API + UI + auth/perf) where upfront slicing risks wrong seams | `spike-then-carve` | 1 unmerged Spike PR/branch -> 2–5 carved PRs |
| Existing code is tangled; a pure refactor makes the feature small and obvious | `prefactor-then-feature` | 2 PRs (or 3 if cleanup trails) |
| Well-understood architecture, separable user-visible increments | `tracer-slices` | 2–5 stacked or sequential PRs |
| Breaking rename, type change, or schema migration across dozens of callers | `expand-migrate-contract` | 3+ PRs (`1 expand` + `N migrate` + `1 contract`) |
| Disjoint subsystems unlocked by one shared contract that need unified QA before main | `parallel-integration` | 1 contract commit + N worker branches -> integration PR |

---

## Strategy Runbooks

### 1. `single-surgical`
- Create one sibling worktree `<repo>.worktrees/<slug>`.
- Drive `mattpocock-skills:tdd` (for feature behavior at the module seam) or `pstack:tdd` (for a bug regression test).
- Run `code-review`, clean up with `deslop` / `no-comments` when the diff warrants it, and open 1 ready PR.

### 2. `spike-then-carve` (Big Prototype PR -> Breakdown)
Use when **learning by building** beats speculative planning:
1. **Build the Spike fast in `<repo>.worktrees/<slug>-spike` (`spike/<slug>`)**:
   - Focus strictly on proving the `spikeHypotheses` end-to-end across real layers.
   - Skip premature abstractions; allow temporary wiring or hardcoded scaffolding where unrelated to the hypothesis.
   - Optionally open a **Draft PR** titled `spike(<scope>): <goal> [DO NOT MERGE - carve source]` when CI, preview deployments, or visual review on the full integrated change add value.
2. **Harvest what the spike proved**:
   - Record validated facts, discovered edge cases, and any concise state-machine/type snippet in `keel_workstream({ action: "record_spike", ... })` and `resolve_decision`.
3. **Carve into clean PRs with `/carve`**:
   - Invoke the `carve` skill (`keel_carve` `inventory` -> `plan` -> slice builds -> `audit` `stack-top`).
   - Supersede and close the Draft Spike PR only after all carved PRs are open and the stack-top residual audit has zero `unaccountedDrift`.

### 3. `prefactor-then-feature`
 Kent Beck's rule: *make the change easy, then make the easy change*.
- **PR 1 (`refactor(...)`)**: Extract the deep module/seam (`codebase-design`) with **zero behavior change**. Existing tests prove safety; reviewers approve in minutes.
- **PR 2 (`feat(...)`)**: Stack on PR 1 (or branch off `main` once PR 1 lands) and implement the new behavior cleanly with `mattpocock-skills:tdd`.

### 4. `tracer-slices`
Vertical bullets, never horizontal layer dumps ("all DB models in PR 1, all APIs in PR 2, all UI in PR 3" leaves PRs 1–2 untestable dead weight):
- **PR 1**: Thinnest complete end-to-end path (1 happy-path case from storage -> domain -> UI/CLI -> test, gated or minimal).
- **PR 2..N**: Each slice widens one coherent capability, edge case, or policy with its own behavior test.
- Prefer independent PRs off `main` when slices touch disjoint files; use a stack (`pr-stack` in App or `--base <parent-branch>` in CLI) only when slice `k+1` genuinely depends on slice `k`'s code.

### 5. `expand-migrate-contract`
Follow `principle-migrate-callers-then-delete-legacy-apis`:
- **PR 1 (Expand)**: Introduce the new type/column/endpoint alongside the old one (dual-read/write or adapter) so `main` stays 100% green.
- **PR 2..K (Migrate)**: Migrate callers in bounded batches by package or subsystem (`tddMode: "none-mechanical"` when existing tests + compiler cover the cutover). Independent batches run in parallel worktrees!
- **PR K+1 (Contract)**: Delete the legacy path, shims, and dead flags once zero callers remain.

### 6. `parallel-integration`
When parallel workers need a shared staging ground before hitting `main`:
- Cut integration branch `int/<slug>` with the agreed shared types/interfaces committed first (`architect` scaffold).
- Spawn fresh subagents/sessions per ready slice in `<repo>.worktrees/<slug>-<sliceId>` off `int/<slug>`.
- Merge completed slices into `int/<slug>`, run full two-axis `code-review` (and `thermos` if high risk) across `main...int/<slug>`, and ship.
