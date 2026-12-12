---
name: keel
description: "Orchestrate end-to-end engineering work items across GitHub and Azure DevOps: auto-grill, lock ticket graphs, and launch parallel Teach plus Autopilot sessions."
user-invocable: true
metadata:
  author: Lando-00
  version: 0.2.4
---

# Keel

Load `keel_workstream`, `keel_advise_skills`, `keel_worktree`, and `keel_carve` via `tool_search_tool`.

## Stage 1: Intake

1. Open or resume the workstream with `keel_workstream` (`open` or `status`).
2. State the user's goal, the root problem, and the expected blast radius in three sentences.
3. Route by starting state:
   - **Active workstream in `carve` or `execute`** -> jump directly to Stage 4.
   - **Bug or regression** -> ensure repo tracker docs exist (`keel_workstream` `init_tracker_docs`), invoke `diagnosing-bugs` to establish one deterministic **red** reproduction command, then jump to Stage 3 (`single-surgical`).
   - **Feature, design, or refactor** -> continue to Stage 2.

**Done when:** An active workstream is recorded in `keel_workstream` and the starting route is stated.

## Stage 2: Grill & Domain Alignment

Invoke the `grill-docs` skill (`auto` mode by default; `interactive` mode only when the user explicitly requests back-and-forth Q&A).

**Done when:** Every technical branch is settled with cited evidence, `GLOSSARY.md` and qualifying ADRs are updated, and zero open `product` questions remain in `keel_workstream`.

## Stage 3: Spec, Skill Stamp & PR Strategy

1. Call `keel_advise_skills` on the workstream summary. Execute any Spec-Creation skills it flags (`codebase-design` + `architect` / `arena` for module boundaries; `interrogate` for security or concurrency; `prototype` for isolated state or UI probes).
2. Select the PR strategy and count using [`references/pr-strategies.md`](references/pr-strategies.md).
3. Lock the strategy and acyclic ticket DAG in `keel_workstream` (`set_strategy`), giving every slice a disjoint **file fence**, a checkable **exit predicate**, and its advised skill stamp. Mirror slices to the configured tracker when requested.

**Done when:** `keel_workstream` holds a locked strategy and an acyclic, file-fenced slice graph (or explicit spike hypotheses for `spike-then-carve`).

## Stage 4: Dual Launch & Verification

Follow [`references/execute-and-ship.md`](references/execute-and-ship.md) to spawn the parallel **Companion Teach** session alongside **Autopilot** ticket workers, advance the **ready frontier** on idle notifications, and verify every PR before landing.

**Done when:** The Companion Teach session is live, every ticket slice (or spike -> `carve` stack) has an open, verified PR at its current HEAD SHA, and any repo-environment lesson is surfaced for `/mattpocock-skills:retro` or `correct`.
