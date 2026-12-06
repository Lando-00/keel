---
name: grill-docs
description: Sharpen a feature or plan with GLOSSARY.md and ADRs. Supports `auto` mode where frontier subagents answer technical questions and surface only genuine human taste decisions at the end. Use for /grill-docs, "grill with docs", or "grill with docs auto".
user-invocable: true
metadata:
  author: Lando-00
  version: 0.2.0
---

# Grill with Docs (`interactive` & `auto` Frontier Modes)

Sharpens a plan, ticket, or rough idea while maintaining Matt Pocock's repository artifacts (`GLOSSARY.md`, `docs/adr/NNNN-*.md`, `docs/agents/domain.md`, and `docs/agents/issue-tracker.md` across both **GitHub** and **Azure DevOps**).

Search for deferred `keel_workstream` and `keel_advise_skills` tools via `tool_search_tool` first.

## Mode Selection

- **`auto` mode (Default when user says `auto`, `grill-docs auto`, `grill with docs auto`, or asks for maximum automation)**:
  Run the **Autonomous Frontier Panel** below so subagents answer every technical, architectural, and codebase question with real evidence, surfacing **only** genuine human taste/product calls at the very end.
- **`interactive` mode (When user invokes `/grill-docs` without `auto` and wants conversational back-and-forth)**:
  Load `grilling` and `domain-modeling` together and walk the design tree in frontier rounds.

---

## `auto` Mode Workflow

### Step 1: Ensure Workstream & Repo Domain Docs
1. Call `keel_workstream({ action: "open", ref, title })` if no active workstream is open.
2. If `docs/agents/issue-tracker.md` or `docs/agents/domain.md` is missing, call `keel_workstream({ action: "init_tracker_docs", trackerMode: "auto" })` (auto-configures GitHub, Azure DevOps `az boards`/`az repos`, or local `.scratch/`).
3. Read `GLOSSARY.md` (or `GLOSSARY-MAP.md`) and relevant `docs/adr/*.md` if present.

### Step 2: Generate the Full Design Question Tree
Map every unsettled branch of the request and classify each question strictly:
- **`empirical / technical`** (80–90% of questions): Current subsystem flow, data lifecycles, caller blast radius, schema compatibility, third-party SDK behavior, module seam placement, performance bottlenecks, error handling contracts.
- **`taste / product`** (10–20% of questions): User-visible UX behavior, product scope cutoffs, business policy rules, or naming a core domain concept where two valid meanings exist.

### Step 3: Resolve Technical Branches via Frontier Subagent Panel
Never ask the human to answer an `empirical / technical` question!
1. Inspect the `model` enum on the `task` tool and select **2–3 distinct frontier models across different vendors** when available in this environment (for example, one each from available frontier Claude Opus, Gemini 4, GPT-6.2, or Grok 4.7 slugs; omit `model` to inherit the session model if no explicit slugs apply).
2. Dispatch those subagents **in parallel** (`mode: "sync"`):
   - Give each subagent a distinct investigation slice or adversarial lens (e.g., **Runtime Flow & Seams** using `how` + `codebase-design`; **History & Downstream Blast Radius** using `why` + `blast-radius`; **External Specs / Edge Cases** using `research` or `prototype` reasoning).
   - Require every answer to cite exact `file:line`, commit SHAs, or runnable command output.
3. Synthesize the panel's findings:
   - Call `keel_workstream({ action: "add_fact", claim, evidence })` for each verified codebase fact.
   - Call `keel_workstream({ action: "resolve_decision", topic, decision, rationale, authority: "frontier-panel", seam })` for each technical/architectural choice the evidence settled.

### Step 4: Update `GLOSSARY.md` & Draft ADRs Inline
Load `domain-modeling` rules:
- Update `GLOSSARY.md` inline (pure ubiquitous domain definitions, zero implementation details) for any new or disambiguated domain terms.
- Create an ADR in `docs/adr/NNNN-<slug>.md` **only** if a settled architectural choice passes all three bars: (1) hard to reverse, (2) surprising without context, and (3) a genuine trade-off between viable alternatives.

### Step 5: Single Final Taste Gate (`ask_user`)
- Log any genuine `taste / product` questions via `keel_workstream({ action: "add_question", questionKind: "product", question })`.
- If **zero** taste questions remain, report the autonomous summary (settled technical decisions, `GLOSSARY.md`/ADR updates, and recommended module seams) and proceed directly!
- If **1–4 taste questions** remain:
  - Present a concise summary of what the frontier panel already resolved on its own.
  - Call `ask_user` **once** bundling only those genuine human taste decisions, with the panel's recommended default pre-selected on every field!
  - Record the user's answers via `keel_workstream({ action: "resolve_decision", authority: "human-taste", questionId, ... })`.
