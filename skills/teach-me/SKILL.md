---
name: teach-me
description: "Teach codebase architecture, domain concepts, and active changes visually and interactively. Use for /teach-me or companion learning sessions."
user-invocable: true
metadata:
  author: Lando-00
  version: 0.3.0
---

# Teach Me

Teach only on request. Use an interactive child if available or the Teach packet inline on CLI. Keep the repository read-only. Learning never blocks delivery.

## 1. Ground Code & History (`pstack:teach`)

Use `pstack:teach` when available. Otherwise trace the relevant files and commit history directly. Explain one concrete behavior in plain language.

**Done when:** The explanation cites the code and distinguishes observed behavior from inferred intent.

## 2. Drive the Visual Studio (`keel-learn` Canvas)

If Canvas is available, inspect `keel-learn` with `list_canvas_capabilities`, open it and use `publish_lesson`. Otherwise present the same material inline:
- **Architecture Diagram**: progressive left-to-right component and data-flow nodes anchored to real `file:line` references.
- **Glossary & Concepts**: Tufte-compact reference cards pairing `GLOSSARY.md` terms and module invariants with why each matters.
- **Active-Recall Quiz**: 2–4 desirable-difficulty retrieval questions with equal-length options and varied answer positions that test non-obvious invariants, edge cases, and failure modes.

**Done when:** The learner has a diagram, terms and recall questions in chat or on Canvas.

## 3. Anchor Lines in VS Code (`porthole`)

If Porthole is available, load `porthole_windows`, `porthole_annotate`, and `porthole_tour` via `tool_search_tool`. Use only an already bound window. Otherwise cite the exact lines inline.

**Done when:** The learner can locate the relevant source without opening another tool.
