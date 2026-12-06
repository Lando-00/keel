---
name: carve
description: Break down a big prototype PR, spike branch, or oversized diff (on GitHub or Azure DevOps) into clean stacked or parallel PRs with 100% hunk accounting and per-slice Autopilot child sessions. Use for /carve.
user-invocable: true
metadata:
  author: Lando-00
  version: 0.2.0
---

# Carve — Big Prototype PR Breakdown -> Automated Slice Sessions

Turn a working but oversized **Prototype / Spike PR or branch** (on **GitHub** or **Azure DevOps**) into 2–5 small, clean, independently reviewable PRs—spawning one `autopilot` child session per slice with zero silently dropped guards.

Search for deferred `keel_carve`, `keel_workstream`, `keel_advise_skills`, and `keel_worktree` tools via `tool_search_tool` first. Read [`references/carve-playbook.md`](references/carve-playbook.md) for split-hunk, bridge-shim, and rewrite patterns.

## Step 1: Pin & Inventory the Prototype Diff
1. Ensure an active workstream exists in `keel_workstream` (`open` one if `/carve` was invoked standalone).
2. Commit any uncommitted spike edits onto a `spike/<slug>` branch first so the source snapshot is immutable.
3. Call `keel_carve({ action: "inventory", prNumber, spikeRef, baseRef })`:
   - Fetches GitHub PRs (`refs/pull/<n>/head`), Azure DevOps PRs (`az repos pr show` source branch), or any local/remote `spikeRef` into `refs/keel/spikes/<slug>`.
   - Emits deterministic hunk units `H001..Hnnn` across all modified, added, deleted, renamed, and binary files.

## Step 2: Lock a 100% Hunk Ledger & Lean-Autopilot Slice DAG
Load `codebase-design` + `principle-sequence-verifiable-units`:
1. Harvest proven data shapes, edge-case guards, and architectural lessons from the spike into `keel_workstream({ action: "resolve_decision", ... })`.
2. Map **100% of `H001..Hnnn`** in `keel_carve({ action: "plan", slices, ledger })`:
   - `slice`: `{ disposition: "slice", slices: ["01-seam"] }` (or `slices: ["01-seam", "02-core"], splitNote: "..."` when one contiguous hunk spans two stacked PRs).
   - `rewrite`: `{ disposition: "rewrite", slices: ["02-core"], reason: "...", verification: "..." }` — prototype shortcut replaced by clean TDD code; names the behavioral test + review check.
   - `drop`: `{ disposition: "drop", reason: "..." }` — temporary debug logging or spike scaffolding excluded.
3. Also register the slice DAG in `keel_workstream({ action: "set_strategy", strategy: "spike-then-carve", rationale, slices })` so each slice gets a self-contained Lean Autopilot `packet` (`exitPredicate`, `recommendedSkills`, `maxFixRounds: 2`).

## Step 3: Spawn Per-Slice Autopilot Child Sessions (or CLI Worktrees)
- **If no Companion `Learn` session exists yet** and `create_session` is available, spawn `Learn: <Title>` (`mode: "interactive"`, `coordinate_with_creator: false`, `packetTarget: "teach"`).
- **In GitHub Copilot App (`create_session` available)**:
  - For independent slices off `baseRef`: spawn parallel `create_session` workers (`mode: "autopilot"`, `notify_on_idle: "once"`), passing `keel_workstream({ action: "packet", packetTarget: "ticket", sliceId })`.
  - For stacked slices (`pr-stack` on GitHub; chained `--target-branch` on ADO): spawn bottom-to-top, waiting for each parent slice to commit, pass `keel_carve({ action: "audit", mode: "slice", sliceId })`, and push its branch before creating the next child session with `base_branch`!
- **In Copilot CLI**:
  - Create `<repo>.worktrees\<slug>-<sliceId>` via `keel_worktree` and dispatch background `task` subagents per slice, running `mattpocock-skills:tdd`, `keel_carve(mode: "slice")`, `deslop`, and 2-axis `code-review`.

## Step 4: Stack-Top Residual Audit & Spike Closeout
1. At the top slice (or temporary local merge ref when slices are independent off `main`), run `keel_carve({ action: "audit", mode: "stack-top", headRef: "<topHead>" })`.
2. **Hard gate**: Require `unaccountedDrift` to be empty (`[]`) and confirm every `accountedRewrites` entry passed its behavioral test + `code-review`.
3. Link the stack (`pr-stack` on GitHub or PR links on ADO) and close/abandon the unmerged Spike PR.
