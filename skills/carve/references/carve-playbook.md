# Carve Playbook — Splitting Messy Prototype Diffs Cleanly

## 1. Carve by Concept & Seam, Never by Raw File Count

A prototype diff mixes three things together:
1. **Structural enablers** (types, interfaces, config wiring, refactors to existing callers).
2. **Core domain & integration fixes** (including 2-line edge-case guards discovered the hard way during the spike!).
3. **Spike scaffolding** (throwaway UI harnesses, verbose debug logs, hardcoded test tokens, bypassed checks).

Order slices so reviewers never have to take a change on faith:
1. **Prefactor / Seam extraction** (`refactor`): behavior-preserving structural prep.
2. **Domain model & pure logic** (`feat`): state machine / core module + fast unit/seam tests (`mattpocock-skills:tdd`).
3. **Adapter / API / storage wiring** (`feat`): boundary integration + contract tests.
4. **UI / CLI surface & flag enablement** (`feat`): end-to-end user-facing behavior.

## 2. Handling Shared Files & Same-Hunk Splits

Real spikes routinely touch one file (e.g., `src/index.ts`, `schema.ts`, or a router) on behalf of multiple slices:
- **Separate hunks in one file**: Assign `H004` to `01-seam` and `H005` to `03-api`. In Slice `01`, apply only `H004` (e.g., via targeted edits rather than whole-file `git checkout spike -- file`).
- **One contiguous hunk containing lines for two stacked slices**: Assign `slices: ["01-seam", "02-core"]` with a concrete `splitNote` (e.g., `"01-seam adds Clock parameter; 02-core adds lease-expiry branch"`). `keel_carve` allows partial hunk presence in `01-seam` when `splitAcrossSlices: true`, and verifies full convergence in Step 4 (`mode: "stack-top"`).

## 3. Keeping Every Intermediate PR Green (Bridge Shims)

Never open an intermediate stacked PR that fails compilation or tests "until PR 3 lands":
- Keep new code behind an internal module boundary, optional parameter default, or feature flag until the wiring slice lands.
- If Slice 1 introduces a new interface and Slice 2 migrates callers, keep a tiny default adapter in Slice 1 (`addedCleanFiles` permits clean helper/shim files!) and remove it in Slice 2 or 3.

## 4. Honest `rewrite` vs. `drop` Rules

- **Mark `drop`** only for code whose behavior should **not** exist in production (temporary console traces, mock endpoints, throwaway HTML sandboxes).
- **Mark `rewrite`** whenever production behavior **should** exist, even if implemented completely differently from the prototype (for example, replacing a messy 80-line nested `if/else` in the spike with a clean table-driven state machine in a new module).
- Mechanical diff comparison cannot prove a `rewrite` preserved behavior. Always pair every `rewrite` ledger entry with:
  1. A behavioral test exercising the exact edge case the prototype hit, and
  2. Explicit inspection in two-axis `code-review` (and `thermos` / `blast-radius` when high risk).

## 5. Independent Slices vs. Linear Stack Caveat

- `mode: "stack-top"` assumes the top branch (`headRef`) contains the cumulative tree of all slices (true automatically for linear PR stacks `S1 -> S2 -> S3` and integration branches).
- If you split a prototype into **independent non-stacked PRs** all branched directly off `main`, create a temporary local merge throwaway (`git checkout -B tmp/carve-verify main && git merge --no-edit feat/s1 feat/s2 ...`) and run `keel_carve({ action: "audit", mode: "stack-top", headRef: "tmp/carve-verify" })` before deleting `tmp/carve-verify`. That verifies the union of your independent PRs reproduces 100% of the non-dropped prototype diff AND catches merge conflicts between sibling PRs early!
