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
| **`/keel <issue \| AB#id \| goal>`** | Plan slices, reserve isolated workers, and verify each PR on GitHub or Azure DevOps. |
| **`/teach-me [topic]`** | Conversational, read-only codebase teaching (`/keel:teach-me` on CLI; recommended entry point is `/keel-teach`). Reuses one Learn child from an App orchestrator or teaches inline elsewhere. Canvas and Porthole are optional. |
| **`/carve <pr \| branch>`** | Splits a **Big Prototype / Spike PR or branch** (GitHub or ADO) into 2–5 clean PRs with a 100%-accounted hunk ledger (`slice`, `rewrite`, `drop`), per-slice Autopilot child sessions, and a `stack-top` drift audit. |

### Slash Commands (Copilot App + Copilot CLI)

| Command | Purpose |
| --- | --- |
| `/workitem` | Inspect or manage workstreams (0 tokens): `status`, `list`, `open <ref>`, `use <slug>`, `frontier`, `packet [teach\|ticket <id>\|spike]`, `init-ado`, `doctor` |
| `/workitem reconcile [slug]` | Compare records with live Git and report recovery actions without writing or launching workers. Run before resuming. |
| `/wt` | Manage sibling worktrees strictly under `<repo>.worktrees\<slug>` (0 tokens): `list`, `audit`, `ensure <slug> [baseRef]`, `rm <slug> [--force]` |
| `/advise [--print] [summary]`, `/advice [--print] [summary]` | Run Stage 3 `pstack` and `mattpocock-skills` skill plus PR-strategy advisor in chat (syncs conversation context when no workstream exists yet; pass `--print` for a 0-token log) |
| `/carve-status` | Show pinned spike snapshot, hunk counts, and carve ledger summary (0 tokens) |
| `/keel-teach [topic or question]` | Recommended entry point for companion teaching. Loads Keel `teach-me` in chat to open or reuse one Learn child for an App orchestrator's workstream, or teach inline on CLI, child, and standalone chats (no workstream required for inline questions; keeps `/pstack:teach` and `/mattpocock-skills:teach` separate) |

### Workflow controls

Choose `quick` for a focused regression, `standard` for normal planning and review, or `full` for extended risk checks. `explore` stops at recorded findings. `learn` adds teaching to standard delivery. Set `learn: true` to add teaching to another profile. The host determines how workers run: App worktree sessions, CLI task workers in sibling worktrees, or manual packets.

Set `maxConcurrentWorkers` (default 2) and each slice's `exclusiveResources` with `keel_workstream` action `set_strategy`. Parallel slices need disjoint explicit file fences including tests. A single unmerged parent must be published and freshly verified. A join waits for every landing commit on the refreshed base.

The CLI and tool share a dispatcher. These commands print the same read-only JSON report:

```powershell
node scripts/keel-cli.mjs workitem reconcile
node scripts/keel-cli.mjs workitem --action reconcile
```

Pass structured fields with `--json`. To apply reviewed session attachments or verdict demotions, supply `apply: true` and `expectedRevisions`. Keep uncertain claims until you have evidence. Use `release` only for a confirmed failed launch or stopped worker.

`frontier` suggests candidates. Call `claim` with the slice, attempt ID and current revision. Launch only on `acquired: true`. Use `update_slice` with that attempt and the latest revision. Keel audits the committed diff, including both paths of a rename. Record implementation, PR status and verification separately. Changing the target, base SHA or head SHA requires fresh checks.

Delivery requires a currently verified open PR or confirmed merge for every slice. After a parent merges, retarget stacked PRs to the configured `baseBranch` on both forges. See [the execution guide](skills/keel/references/execute-and-ship.md).

### Built-In Interactive Canvases (Copilot App)

- **`skill-flow-atlas`** shows the v0.3.0 workflow, including claims, recovery, join rules and verification. Step through standard delivery, a spike with optional Learn, a regression or Azure DevOps recovery.
- **`keel-learn`** shows architecture diagrams, `GLOSSARY.md` concept cards and recall questions when requested.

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
