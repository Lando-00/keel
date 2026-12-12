# keel

[![CI](https://github.com/Lando-00/keel/actions/workflows/ci.yml/badge.svg)](https://github.com/Lando-00/keel/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Lando-00/keel)](https://github.com/Lando-00/keel/releases)

Automated 10x engineering workflow plugin for **GitHub Copilot CLI** and **GitHub Copilot App**, built to work seamlessly across **GitHub** and **Azure DevOps** (`az boards` / `az repos`) while orchestrating:

- **`mattpocock-skills@mattpocock`** (`grilling`, `domain-modeling`, `GLOSSARY.md` & ADRs, `research`, `prototype`, `codebase-design`, `mattpocock-skills:tdd`, `mattpocock-skills:teach`, `code-review`, `pr`, `/wayfinder`, `/retro`)
- **`pstack@pstack-claude`** (`how`, `why`, `pstack:teach`, `blast-radius`, `diagnosing-bugs`, `architect`, `arena`, `interrogate`, `pstack:tdd`, `thermos`, `deslop`, `no-comments`, `make-pr-easy-to-review`, `technical-writing`, `unslop`)
- **`porthole@porthole-marketplace`** (`porthole_annotate`, `porthole_tour`, `porthole_problems`, `/walkthrough`, `/diagram`, `/vsreview`)
- **GitHub Copilot App native multi-session tools** (`create_session`, `pr-stack`, `orchestrate`, `open_canvas`)

---

## Install on Any Machine (Home or Work Laptop)

```powershell
# 1. Install Keel (auto-updates at session start via marketplace.json)
copilot plugin marketplace add Lando-00/keel
copilot plugin install keel@keel-marketplace

# 2. Companion plugins (if not already installed on that laptop)
copilot plugin marketplace add mattpocock/skills
copilot plugin install mattpocock-skills@mattpocock

copilot plugin marketplace add michael-denyer/pstack-claude
copilot plugin install pstack@pstack-claude

copilot plugin marketplace add Lando-00/porthole
copilot plugin install porthole@porthole-marketplace
```

### Lazy / Dormant Architecture (Zero Startup Overhead)
`extensions/keel/extension.json` uses Copilot SDK's request-driven activation (`"schemaVersion": 1`, `"initialization": "module"`). `keel` stays **`dormant` (0 background Node processes)** at startup and wakes up in milliseconds on the first command, tool call, or canvas open.

---

## Core Workflows & Commands

### Skills (Copilot App + Copilot CLI)

| Skill | What it does |
| --- | --- |
| **`/grill-docs [auto] <goal>`** | Sharpens plans while updating `GLOSSARY.md` & `docs/adr/`. In **`auto` mode** (`/grill-docs auto`), dispatches a multi-vendor **frontier subagent panel** to answer every technical/codebase question autonomously with cited `file:line` proof—surfacing **only** genuine human taste choices at the end! |
| **`/keel <issue \| AB#id \| goal>`** | End-to-end automated orchestrator: **1. Intake (GitHub `#142` or ADO `AB#1234`) -> 2. Auto-Grill -> 3. Spec + `keel_advise_skills` + Lean-Autopilot Ticket DAG -> 4. Spawns 1 interactive `Learn` child session + 1 `Autopilot` child session per ticket!** |
| **`/teach-me [topic]`** | Companion codebase teacher (auto-loaded in the parallel `Learn` child session): combines `pstack:teach` (`how`+`why`), Matt's active-recall retrieval quizzes, the interactive **`keel-learn` Canvas**, and Porthole VS Code tours. |
| **`/carve <pr \| branch>`** | Splits a **Big Prototype / Spike PR or branch** (GitHub or ADO) into 2–5 clean PRs with a 100%-accounted hunk ledger (`slice`, `rewrite`, `drop`), per-slice Autopilot child sessions, and a `stack-top` drift audit. |

### Slash Commands (Copilot App + Copilot CLI)

| Command | Purpose |
| --- | --- |
| `/workitem` | Inspect or manage workstreams (0 tokens): `status`, `list`, `open <ref>`, `use <slug>`, `frontier`, `packet [teach\|ticket <id>\|spike]`, `init-ado`, `doctor` |
| `/wt` | Manage sibling worktrees strictly under `<repo>.worktrees\<slug>` (0 tokens): `list`, `audit`, `ensure <slug> [baseRef]`, `rm <slug> [--force]` |
| `/advise [--print] [summary]`, `/advice [--print] [summary]` | Run Stage 3 `pstack` and `mattpocock-skills` skill plus PR-strategy advisor in chat (syncs conversation context when no workstream exists yet; pass `--print` for a 0-token log) |
| `/carve-status` | Show pinned spike snapshot, hunk counts, and carve ledger summary (0 tokens) |

### Built-In Interactive Canvases (Copilot App)

- **`skill-flow-atlas`** (*Skill Flow Atlas*) — Interactive 6-stage workflow diagram, ordered scenario stepper (*Auto-Grill -> Parallel Tickets + Teach*, *Big Prototype PR -> /carve*, *Fast Bug Fix*, *Work Laptop ADO*), 6 PR strategies rubric, and collision index.
- **`keel-learn`** (*Keel Learning Studio*) — Interactive architecture & data-flow diagram, `GLOSSARY.md` concept cards, and active-recall quiz studio driven live by your parallel `Learn` child session.

---

## Azure DevOps (Work Laptop) Quickstart

Inside any Azure DevOps repository at work:

```text
/workitem init-ado
```

Keel detects your `dev.azure.com` / `visualstudio.com` remote, scaffolds `docs/agents/issue-tracker.md` (`az boards work-item` + `az repos pr` + optional `.scratch/` sub-slices) and `docs/agents/domain.md`, wires `AGENTS.md`, and resolves `AB#1234` work items automatically in `/keel`!

---

## Local Validation & Tests

```powershell
node tests/validate.mjs
node --test tests/*.test.mjs
```
