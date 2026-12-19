# keel

[![CI](https://github.com/Lando-00/keel/actions/workflows/ci.yml/badge.svg)](https://github.com/Lando-00/keel/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Lando-00/keel)](https://github.com/Lando-00/keel/releases)

Keel coordinates large features and long Autopilot runs in Copilot CLI and the Copilot App. For a short question or a small edit, use normal chat. Keel does not intercept every request.

## Start here

Type `/keel-help` for examples. Pick the command that matches your next step.

| You want to... | Example |
| --- | --- |
| Check a new laptop | `/keel-setup` |
| Explore an idea before coding | `/keel-grill auto Should saved searches follow the user or the project?` |
| Choose methods without launching workers | `/keel-advice Add saved searches` |
| Deliver a feature | `/keel Add saved searches. Stop before merging.` |
| Ask a question alongside the build | `/keel-teach Why is the second worker waiting?` |
| Find or inspect work | `/keel-workstream list` or `/keel-workstream status` |
| Continue after a restart | `/keel-resume saved-searches` |
| Inspect isolated checkouts | `/keel-wt list` |
| Split a prototype | `/keel-carve spike/search` then `/keel-carve-status` |

`/keel-resume saved-searches` checks the named workstream without changing the active selection. You can start in a new chat. Keel generates `RESUME.md` beside `BRIEF.md` in the common Git directory's `keel/workstreams/<slug>` folder. The JSON records are authoritative. Editing the brief does not grant permissions or change the plan.

## Unattended work

Try `/keel Build saved searches. Continue unattended, open PRs for review and wake when useful.` Keel does not merge automatically. Say **local only, no push** to keep work on disk. To inspect without continuing, use `/keel-workstream audit saved-searches`. A waiting or parked task is not a successful result.

The App coordinator uses session automations only when requested and available. It checks the bound project, workstream and schedule before acting. If only a human can unblock work, it notifies once and pauses its own schedule. Answer the question and explicitly resume. Copilot controls scheduling and reminders. The CLI does not install a background service.

```powershell
node scripts/keel-cli.mjs workitem resume saved-searches
node scripts/keel-cli.mjs workitem audit saved-searches
```

`resume` returns safe next actions and regenerates the brief. It does not start a worker. `audit` only reads. After checking worker identities, the coordinator can apply unique matches with fresh revisions. Preserve an uncertain worker's files, resources and slot. Use `park` with a reason, owner and observable condition. `unpark` requires matching evidence, not elapsed time. Independent work may continue.

## Optional companions and host tools

Keel does not bundle or modify these plugins:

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

# Optional manual installation instead of the setup conversation
copilot plugin marketplace add mattpocock/skills
copilot plugin install mattpocock-skills@mattpocock

copilot plugin marketplace add michael-denyer/pstack-claude
copilot plugin install pstack@pstack-claude

copilot plugin marketplace add Lando-00/porthole
copilot plugin install porthole@porthole-marketplace
```

After installing Keel, start a new session. `/keel-setup --print` shows a local report without a model turn. `/keel-setup` starts a guided conversation. Review the proposed commands and choose which companions to install, or keep Keel alone. Discovery never installs anything.

`/keel-setup defaults standard adaptive off` saves a profile, adaptive parallelism and Learn choice under `COPILOT_HOME/keel/defaults.json` (normally `~/.copilot/keel/defaults.json`). Replace `adaptive` with a number to set an explicit worker limit for new runs. Use `on` for teaching. The `learn` profile requires `on`.

The advisor checks local plugin and skill inventory on demand. A missing companion is not a reason to drop a required check. Confirm suggestions against skills available in the current session. User-only commands such as `/mattpocock-skills:teach` remain manual.

### On-demand activation
`extensions/keel/extension.json` uses Copilot SDK's request-driven activation (`"schemaVersion": 1`, `"initialization": "module"`). `keel` stays **`dormant` (0 background Node processes)** at startup and wakes up in milliseconds on the first command, tool call, or canvas open.

---

## Core Workflows & Commands

### Skills (Copilot App + Copilot CLI)

| Skill | What it does |
| --- | --- |
| **`/keel:grill-docs [auto] <goal>`** | `/keel-grill` selects Keel's interview. Add `auto` to investigate technical questions, update the glossary and record decisions before surfacing product choices. |
| **`/keel <issue \| AB#id \| goal>`** | Plan slices, reserve isolated workers, and verify each PR on GitHub or Azure DevOps. |
| **`/keel:teach-me [topic]`** | The skill behind `/keel-teach`. Ask about the code or discuss an alternative without changing the build. Canvas and Porthole are optional. |
| **`/keel:carve <pr \| branch>`** | Splits a **Big Prototype / Spike PR or branch** (GitHub or ADO) into reviewable PRs with a 100%-accounted hunk ledger (`slice`, `rewrite`, `drop`), per-slice Autopilot child sessions, and a `stack-top` drift audit. |

### Slash Commands (Copilot App + Copilot CLI)

| Command | Purpose |
| --- | --- |
| `/workitem` | Inspect or manage workstreams (0 tokens): `status`, `list`, `open <ref>`, `use <slug>`, `frontier`, `packet [teach\|ticket <id>\|spike]`, `init-ado`, `doctor` |
| `/workitem reconcile [slug]` | Compare records with live Git and report recovery actions without writing or launching workers. Run before resuming. |
| `/wt` | Manage sibling worktrees strictly under `<repo>.worktrees\<slug>` (0 tokens): `list`, `audit`, `ensure <slug> [baseRef]`, `rm <slug> [--force]` |
| `/advise [--print] [summary]`, `/advice [--print] [summary]` | Aliases of `/keel-advice`. Review recommendations without changing the workstream. Use `--print` for local output. |
| `/carve-status` | Show pinned spike snapshot, hunk counts, and carve ledger summary (0 tokens) |
| `/keel-teach [topic or question]` | Recommended entry point for companion teaching. Loads Keel `teach-me` in chat to open or reuse one Learn child for an App orchestrator's workstream, or teach inline on CLI, child, and standalone chats (no workstream required for inline questions; keeps `/pstack:teach` and `/mattpocock-skills:teach` separate) |

### Workflow controls

Choose `quick` for a focused regression, `standard` for normal planning and review, or `full` for extended risk checks. `explore` stops at recorded findings. `learn` adds teaching to standard delivery. Set `learn: true` to add teaching to another profile. The host determines how workers run: App worktree sessions, CLI task workers in sibling worktrees, or manual packets.

By default the coordinator chooses useful parallelism, not every eligible task. Pre-v0.6 saved numeric defaults and slice retry limits are ignored on read. Reaffirm limits explicitly with `set_strategy` using `maxConcurrentWorkers` or a slice's `maxFixRounds`. Set `adaptive: true` to clear numeric ceilings. Keep `exclusiveResources` and disjoint file ownership including tests. A single unmerged parent must be published and freshly verified. A join waits for every landing commit on the refreshed base.

The CLI and tool share a dispatcher. These commands print the same read-only JSON report:

```powershell
node scripts/keel-cli.mjs workitem reconcile
node scripts/keel-cli.mjs workitem --action reconcile
```

Pass structured fields with `--json`. To apply reviewed session attachments or verdict demotions, supply `apply: true` and `expectedRevisions`. Keep uncertain claims until you have evidence. Use `release` only for a confirmed failed launch or stopped worker.

`frontier` suggests candidates. Declare `requiredInputs` separately from writable paths. Use `newProject: true` for an intentionally empty tree. Check `preflight` with `repoRoot` and `launchMode` (`local` or `remote`). Local mode shows a cached remote tip. Remote mode checks the actual origin. Pass the same inputs to `claim` with the attempt ID and current revision. Only `acquired: true` allows a launch.

Attach the session with `update_slice` and the latest revision. Record the attempt's delivery key and confirmed, failed or uncertain status. A missing response is not a failed launch. Copilot owns the transport and its reminders. Keel cannot guarantee delivery or suppress host notifications. Use `reconcile` before retrying and inspect any version mismatch. Pass `loadedSkillVersion` from the loaded skill when known.

Use `amend_ownership` with exact `files` and a reason before editing additional paths. Uncontested paths within scope have no count limit. Only the coordinator may justify widening scope within the goal. Conflicts and protected paths still block. Changing the target, base or head requires fresh checks.

Assign one evidence owner per slice. Reuse current results and wait for one handoff unless a blocker, decision or invalidation needs attention. Use `record_retry` with a new `evidenceDigest` or a different `hypothesis` before each retry. Keel checks for repeated text across restarts. The worker must judge whether a new idea represents genuine progress.

For explicit no-push work, set `noPush: true` on the slice and use a local worker. Remote claims cannot provide a local receipt. Use `complete_local` with the current attempt and revision, passing tests, a clean review, an outcome and a retained checkout-relative evidence file. Keel checks the pinned base, required inputs and fenced files, including untracked files. Changes to those inputs or the evidence file make local completion stale. Unrelated edits remain visible without reopening work. Local completion never unlocks Git dependencies.

Published delivery requires a currently verified open PR or confirmed merge for every delivery slice. After a parent merges, retarget stacked PRs to the configured `baseBranch` on both forges. See [the execution guide](skills/keel/references/execute-and-ship.md).

### Built-In Interactive Canvases (Copilot App)

- **`skill-flow-atlas`** shows the v0.6.0 workflow, including claims, recovery, join rules and verification. Step through standard delivery, a spike with optional Learn, a regression or Azure DevOps recovery.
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
