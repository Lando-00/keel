---
name: grill-docs
description: "Grill a plan or feature while maintaining GLOSSARY.md and ADRs; supports `auto` frontier-panel resolution before a final human taste gate."
user-invocable: true
metadata:
  author: Lando-00
  version: 0.4.0
---

# Grill Docs

Load `keel_workstream` via `tool_search_tool`. `/keel-grill` selects this skill, not Matt's interview. If companion skills are absent, ask one focused question at a time in interactive mode and maintain domain docs directly. If independent panelists are unavailable, label the result as a single-agent investigation, not a panel decision.

- **`auto` mode** (default when invoked with `auto` or from `keel`): execute Steps 1–5 below.
- **`interactive` mode** (when invoked without `auto` for live Socratic Q&A): run Step 1, then invoke `grilling` and `domain-modeling` together in frontier rounds. After the user confirms shared understanding, record each settled decision and seam in `keel_workstream` via `resolve_decision`.

## Step 1: Bootstrap Repo Docs

1. Open or load the active workstream in `keel_workstream`.
2. Initialize `docs/agents/issue-tracker.md` and `docs/agents/domain.md` via `keel_workstream` (`init_tracker_docs`) whenever either file is absent.
3. Read `GLOSSARY.md` (or `GLOSSARY-MAP.md`) and any touched `docs/adr/*.md` files.

**Done when:** Active workstream, tracker doc, and existing glossary vocabulary are loaded in context.

## Step 2: Partition the Decision Tree

Enumerate every unsettled question in the request and classify each into one of two buckets:
- **Empirical / Technical**: existing control flow, state lifecycles, caller blast radius, schema compatibility, SDK behavior, module seam placement, performance, error contracts.
- **Human Taste / Product**: user-visible behavior preferences, scope cutoffs, business rules, or choosing between two valid domain terms.

**Done when:** Every open question is explicitly classified as either Empirical/Technical or Human Taste/Product.

## Step 3: Frontier Subagent Panel (Empirical Resolution)

Resolve all Empirical/Technical questions through code and primary sources:
1. Select 2–3 distinct frontier model slugs from the `task` tool's `model` enum across different vendors (omit `model` when no explicit multi-vendor slugs apply).
2. Dispatch synchronous `task` subagents in parallel across distinct slices:
   - **Architecture & Seams**: trace runtime paths (`how`) and deep module boundaries (`codebase-design`).
   - **History & Blast Radius**: trace commit rationale (`why`) and downstream callers (`blast-radius`).
   - **External Specs**: verify third-party APIs or RFCs (`research`) when external dependencies exist.
3. Record each proven finding (`add_fact`) and settled technical choice (`resolve_decision`, authority `"frontier-panel"`) in `keel_workstream`. Flag cross-layer unknowns that require a full build for `spike-then-carve`.

**Done when:** Every Empirical/Technical branch is settled in `keel_workstream` with a concrete `file:line`, commit SHA, or command citation, leaving zero technical questions for the human.

## Step 4: Inline Glossary & ADR Sync

Apply `domain-modeling`:
- Write resolved ubiquitous domain terms directly into `GLOSSARY.md` (pure domain concepts, zero implementation details).
- Write an ADR under `docs/adr/NNNN-<slug>.md` only when a choice is hard to reverse, surprising without context, and a genuine trade-off.

**Done when:** `GLOSSARY.md` and any qualifying ADR reflect every domain term and architectural trade-off settled so far.

## Step 5: Taste Gate

1. Log remaining Human Taste/Product choices in `keel_workstream` (`add_question`).
2. When zero taste choices exist, report the settled summary and finish.
3. When 1–4 taste choices exist, present a brief summary of what the panel settled, call `ask_user` once with recommended defaults pre-selected, and record the user's answers (`resolve_decision`, authority `"human-taste"`).

**Done when:** Every Human Taste/Product question in `keel_workstream` is resolved.
