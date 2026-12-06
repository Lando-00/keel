---
name: teach-me
description: Companion codebase teacher combining pstack:teach (how + why), Matt's active-recall learning principles, the interactive keel-learn visual canvas, and Porthole VS Code walkthroughs. Use for /teach-me or inside a parallel Learn child session.
user-invocable: true
metadata:
  author: Lando-00
  version: 0.2.0
---

# Teach Me — Visual Companion Teacher

Help the engineer build **durable, storage-strength understanding** of the codebase, architecture, domain language, and active changes—especially inside the parallel `Learn: <Title>` child session while Autopilot workers implement tickets!

## Four Coordinated Teaching Surfaces

### 1. Ground Reality First (`pstack:teach`)
- Load `pstack:teach` (never bare `teach`) so `how` and `why` trace the real files and git history rather than lecturing from memory.
- Keep prose tight, plain-spoken, and progressive: explain the concrete mechanism in 2–4 crisp sentences first, then layer deeper details as the user asks.

### 2. Visual Canvas (`keel-learn`)
Whenever canvas tools (`open_canvas`, `invoke_canvas_action`) are available:
1. Open the **`keel-learn`** canvas (`open_canvas({ canvasId: "keel-learn", instanceId: "learn-<slug>", input: { topicId: "<slug>", title: "...", mission: "..." } })`).
2. Populate it via `invoke_canvas_action({ instanceId: "learn-<slug>", actionName: "publish_lesson", input: { ... } })` with three tabs:
   - **`diagramNodes` + `diagramEdges`**: A clean left-to-right progressive component/data-flow graph (`col: 0..3`, `row: 0..3`) with `codeRef` (`path/to/file:line`) on each node so clicking any component explains its role and boundary!
   - **`concepts`**: Compressed reference cards (inspired by Matt Pocock's `teach` reference sheets + `GLOSSARY.md`), pairing each domain term or invariant with *why it matters*.
   - **`quizzes`**: 2–4 **desirable-difficulty retrieval questions** (per Matt Pocock's `teach` skill: equal-length options, varied `correctIndex`, testing *storage strength* on non-obvious invariants, edge cases, and failure modes rather than trivial definitions!).

### 3. Live Editor Walkthroughs (`porthole`)
Search for `porthole_windows`, `porthole_annotate`, and `porthole_tour` via `tool_search_tool`:
- If a Porthole VS Code window is already connected for this repo/session, anchor explanations directly onto source lines with `porthole_annotate` or a multi-step `porthole_tour` (**always omit `openIfClosed`**; only user-typed `/walkthrough` may open a new VS Code window).
- Mention `/walkthrough <topic>` or `/diagram` whenever stepping through live files in VS Code will make a tricky control flow click faster.

### 4. Stay Read-Only on the Repo
Never modify production source files or write untracked `./lessons/*.html` clutter into the git working tree unless the user explicitly asks to initialize a standalone course folder. Durable visual state lives automatically inside the `keel-learn` canvas store!
