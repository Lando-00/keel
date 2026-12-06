---
name: keel
description: Automated 10x engineering orchestrator across GitHub and Azure DevOps: auto-grill with frontier subagents, advise pstack/Matt skills, spawn a parallel Teach session, and run per-ticket Autopilot child sessions. Use for /keel or picking up work items.
user-invocable: true
metadata:
  author: Lando-00
  version: 0.2.0
---

# Keel — Automated 10x Engineering Orchestrator

Drive work items from intake to verified PRs with **minimal human-in-the-loop friction**, reusing the best of `mattpocock-skills`, `pstack`, `porthole`, and GitHub Copilot App across both **GitHub** and **Azure DevOps**.

Search for deferred `keel_workstream`, `keel_advise_skills`, `keel_worktree`, and `keel_carve` tools via `tool_search_tool` first.

---

## Stage 1: Intake & Repo/Forge Sync

1. Call `keel_workstream({ action: "open", ref, title })` — resolves GitHub issues/PRs (`#142`, URLs) **and** Azure DevOps work items (`AB#1234`, `dev.azure.com/.../_workitems/edit/1234`), and detects `forge` (`github` | `azdo` | `local`).
2. If `docs/agents/issue-tracker.md` or `docs/agents/domain.md` is missing in the repo, call `keel_workstream({ action: "init_tracker_docs", trackerMode: "auto" })` so Matt's skills and `GLOSSARY.md` conventions work out-of-the-box.
3. Restate the goal, problem, and expected blast radius in 2–3 plain sentences.
   - If resuming an active workstream already in `execute` or `carve`, jump straight to that stage!
   - If the request is a **bug / regression**, load `diagnosing-bugs` first to get a deterministic red repro command, then jump to Stage 3 (`single-surgical`).

---

## Stage 2: Auto-Grill with Docs (`grill-docs`)

Load the `grill-docs` skill in **`auto` mode** by default (unless the user explicitly asked for manual conversational grilling):
1. Dispatch a multi-vendor frontier subagent panel to trace the codebase (`how`, `why`, `blast-radius`, `research`) and autonomously answer every technical/architectural question with cited `file:line` proof.
2. Update `GLOSSARY.md` inline and write any qualifying 3-bar ADR in `docs/adr/`.
3. Surface **only** genuine human taste / UX / scope choices at the end in a single `ask_user` call (with recommended defaults), recording every answer in `keel_workstream`.

---

## Stage 3: Spec, Skill Advisor & Lean-Autopilot Ticket Blueprint

1. **Run the Skill Advisor**: Call `keel_advise_skills({ description, stage: "both" })`.
   - Run any high-value **Spec-Creation** `pstack` skills it flags before locking the plan (e.g., `codebase-design` + `architect` / `arena` for cross-cutting boundaries; `interrogate` for security/concurrency specs; `prototype` for isolated UX/state probes).
2. **Choose PR Count & Strategy** (see [`references/pr-strategies.md`](references/pr-strategies.md)):
   - `single-surgical` (1 PR) | `spike-then-carve` (1 unmerged Prototype PR -> `/carve`) | `prefactor-then-feature` (2 PRs) | `tracer-slices` (2–5 vertical PRs) | `expand-migrate-contract` (1 + N parallel + 1) | `parallel-integration`.
3. **Lock the Lean-Autopilot Ticket DAG**:
   Call `keel_workstream({ action: "set_strategy", strategy, rationale, slices })` where every ticket slice defines:
   - `sliceId`, `title`, `summary`, `dependsOn` (acyclic DAG)
   - `ownedGlobs` (**disjoint** across parallel tickets — `keel_workstream` enforces this!)
   - `exitPredicate` (exact checkable test/build/probe command)
   - `recommendedSkills` (from `keel_advise_skills` — selective `thermos` / `benchmark-checklist` / UI check only where signals apply, **no** blanket swarm bloat)
   - `maxFixRounds: 2` (2-retry cap before escalating a blocker)
   *(Optional: if the user asked to publish issues to GitHub Issues, ADO Boards, or `.scratch/`, mirror the slices per `docs/agents/issue-tracker.md`.)*

---

## Stage 4: Automated Launch — Companion `Teach` Session + Per-Ticket Child Sessions

Read [`references/execute-and-ship.md`](references/execute-and-ship.md) and launch immediately once the plan is set:

### A. Spawn the Parallel Companion `Teach` Session (Copilot App)
Whenever `create_session` is available (unless single-line trivial edit or user opted out):
1. Call `keel_workstream({ action: "packet", packetTarget: "teach" })` to build the learning kickoff prompt.
2. Call `create_session`:
   - `name`: `"Learn: <Short Title>"`
   - `coordinate_with_creator`: `false` (independent so user Q&A never interrupts Autopilot workers)
   - `kickoff`: `{ mode: "interactive", prompt: <teachPacket> }`
3. Record its ID via `keel_workstream({ action: "record_learn_session", learnSessionId })`.

### B. Spawn One `Autopilot` Child Session Per Ready Ticket
1. Query `keel_workstream({ action: "frontier" })`.
2. **If `strategy === "spike-then-carve"` and no spike exists yet**:
   - Build `packetTarget: "spike"` and launch 1 `autopilot` child session (`coordinate_with_creator: true`, `notify_on_idle: "once"`). When it finishes and records `record_spike`, invoke `carve` to split it into clean slice sessions!
3. **For all ready frontier tickets (`ready[]`)**:
   - **In GitHub Copilot App (`create_session` available)**:
     - For each ready ticket, call `keel_workstream({ action: "packet", packetTarget: "ticket", sliceId })`.
     - Spawn `create_session` (`workspace_type: "worktree"`, `coordinate_with_creator: true`, `notify_on_idle: "once"`, `base_branch`: omitted for trunk slices, or set to parent slice's pushed `branch` for stacked layers, `kickoff: { mode: "autopilot", prompt: <ticketPacket> }`).
     - Record `childSessionId` and `state: "in_progress"` via `update_slice`, then **end your turn cleanly** to await idle notifications (never poll in a sleep loop!).
     - As each child notifies idle, verify its reported SHA/PR, mark `update_slice`, recompute `frontier`, and spawn any newly unblocked downstream layers!
   - **In Copilot CLI (`create_session` absent)**:
     - Create `<repo>.worktrees\<slug>-<sliceId>` via `keel_worktree({ action: "ensure", ... })` and dispatch parallel background `task` workers (`mode: "background"`) with the exact same `ticketPacket`!
