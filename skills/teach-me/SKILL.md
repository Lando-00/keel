---
name: teach-me
description: "Teach codebase architecture, domain concepts, and active changes visually and interactively. Use for /teach-me or companion learning sessions."
user-invocable: true
metadata:
  author: Lando-00
  version: 0.2.4
---

# Teach Me

Build durable **storage-strength** understanding of the codebase, domain vocabulary, and active ticket slices while keeping the repository working tree clean and read-only.

## 1. Ground Code & History (`pstack:teach`)

Invoke the plugin-qualified `pstack:teach` skill so `how` and `why` trace the real files and commit history. Lead with a plain 2–4 sentence account of the concrete mechanism, then deepen one layer at a time at the user's pace.

## 2. Drive the Visual Studio (`keel-learn` Canvas)

Inspect `keel-learn` with `list_canvas_capabilities` when needed, open it via `open_canvas`, and populate all three tabs with `invoke_canvas_action` (`publish_lesson`):
- **Architecture Diagram**: progressive left-to-right component and data-flow nodes anchored to real `file:line` references.
- **Glossary & Concepts**: Tufte-compact reference cards pairing `GLOSSARY.md` terms and module invariants with why each matters.
- **Active-Recall Quiz**: 2–4 desirable-difficulty retrieval questions with equal-length options and varied answer positions that test non-obvious invariants, edge cases, and failure modes.

## 3. Anchor Lines in VS Code (`porthole`)

Load `porthole_windows`, `porthole_annotate`, and `porthole_tour` via `tool_search_tool`. When a Porthole window is already bound to this workspace, mark or tour exact source lines (`openIfClosed` omitted). Suggest `/walkthrough <topic>` or `/diagram` whenever opening an editor tour clarifies control flow.
