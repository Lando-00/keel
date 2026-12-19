---
name: keel
description: "Plan, claim, reconcile, and verify work across GitHub and Azure DevOps with isolated App or CLI workers and optional teaching."
user-invocable: true
metadata:
  author: Lando-00
  version: 0.6.0
---

# Keel

Load `keel_workstream`, `keel_advise_skills`, `keel_worktree`, and `keel_carve` via `tool_search_tool`.

Use Keel for substantial features and long-running work, not routine edits. Offer `/keel-help` for examples or `/keel-setup` for optional companions. Respect explicit requests first, then the selected workstream's settings. Never install or activate a companion implicitly.

## Stage 1: Intake

1. Open or resume the workstream with `keel_workstream` (`open` or `status`). Honor a supplied slug throughout. On `/keel-resume`, reconcile first and continue the recorded stage rather than reopening or replanning.
2. State the outcome and relevant risks briefly. Skip repeated introductions on resume.
3. Route by starting state:
   - **Resume or wake**: Run `resume` for the explicit project and slug. Follow [the execution guide](references/execute-and-ship.md). Never infer completion from the queue or chat.
   - **Explore**: Record findings and supporting evidence. Stop before production dispatch.
   - **Bug or regression** -> ensure repo tracker docs exist (`keel_workstream` `init_tracker_docs`), use `diagnosing-bugs` if available or reproduce directly, then jump to Stage 3 (`single-surgical`).
   - **Feature, design, or refactor** -> continue to Stage 2.

**Done when:** An active workstream is recorded in `keel_workstream` and the starting route is stated.

## Stage 2: Grill & Domain Alignment

Invoke the `grill-docs` skill (`auto` mode by default; `interactive` mode only when the user explicitly requests back-and-forth Q&A).

**Done when:** Every technical branch is settled with cited evidence, `GLOSSARY.md` and qualifying ADRs are updated, and zero open `product` questions remain in `keel_workstream`.

## Stage 3: Spec, Skill Stamp & PR Strategy

1. Call `keel_advise_skills` with the requested profile and available host tools. Use `quick` for small regressions, `standard` by default, or `full` for extended risk review. `learn` adds teaching to standard delivery. Users can also request teaching with any profile. Run only relevant, available skills.
2. Select the PR strategy and count using [`references/pr-strategies.md`](references/pr-strategies.md).
3. Lock the policy and slice graph with `set_strategy`. Separate required existing inputs from new outputs. Declare a new project only for intentional greenfield work. Record explicit no-push requests on the affected slices. Declare source and test ownership, exclusive resources and a checkable exit command. Parallel file fences must not overlap. Reserve dependencies for code prerequisites.
4. Give each slice one evidence owner, an outcome, invariants, scope, exit checks and a stop condition. Suggest methods rather than prescribing them. Choose parallelism according to dependencies, available resources and complexity. Leave numeric ceilings unset unless explicitly requested. Preserve user restrictions. Schedule only on request.

**Done when:** `keel_workstream` holds a locked strategy and an acyclic, file-fenced slice graph (or explicit spike hypotheses for `spike-then-carve`).

## Stage 4: Claim, launch and verify

Follow [the execution guide](references/execute-and-ship.md). Reconcile before resuming. Make an atomic `claim` before launching each worker. Spawn only on `acquired: true`. If requested (`/keel-teach` or Learn opt-in), open or reuse one interactive Learn child from an App orchestrator, or teach inline on CLI, child, or standalone chats.

**Done when:** `audit` reports `complete` on current evidence. No-push work needs current local proof. Published work needs verified open PRs or confirmed merges. Never merge automatically. Learn is optional. Exploration requires recorded findings.
