---
name: carve
description: "Split a prototype, spike branch or oversized PR into reviewable PRs. Use for 'split this prototype into PRs' or a change too big to review. GitHub and Azure DevOps."
user-invocable: false
metadata:
  author: Lando-00
  version: 0.7.0
---

# Carve

Load `keel_carve`, `keel_workstream`, `keel_advise_skills`, and `keel_worktree` via `tool_search_tool`. Consult [`references/carve-playbook.md`](references/carve-playbook.md) for split-hunk, bridge-shim, and rewrite patterns.

## Step 1: Pin & Inventory Spike

1. Confirm which branch or PR is the prototype before changing any branch. Then open or load the active workstream in `keel_workstream`.
2. Commit any working-tree spike edits onto `spike/<slug>` so the source SHA is immutable.
3. Run `keel_carve` (`inventory`) against the prototype branch or PR.

**Done when:** `refs/keel/spikes/<slug>` is pinned and every changed, renamed, deleted, or binary file is indexed into `H001..Hnnn`.

## Step 2: Lock 100% Hunk Ledger & Slice Graph

Invoke `codebase-design` and `principle-sequence-verifiable-units`:
1. Harvest proven data shapes and edge-case lessons into `keel_workstream` (`resolve_decision` / `add_fact`).
2. Save the total hunk partition in `keel_carve` (`plan`), assigning every `H001..Hnnn` to `slice` (adding a `splitNote` when one hunk spans two stacked PRs), `rewrite` (naming its replacement reason and behavioral test), or `drop` (naming why the spike scaffolding is excluded).
3. Lock the matching slice DAG in `keel_workstream` (`set_strategy` -> `spike-then-carve`).

**Done when:** `keel_carve` (`plan`) succeeds with 100% of `H001..Hnnn` accounted for and acyclic slice dependencies locked in `keel_workstream`.

## Step 3: Build & Audit Slices

Start each slice with `begin`, as in [Keel's build stage](../keel/SKILL.md). The `done` command in each ticket runs the slice audit along with its checks. Open PRs as described in [delivery](../keel/references/delivery.md).

**Done when:** Every planned slice has an open PR, passes its `mode: "slice"` bleed/completeness audit, and passes its `rewrite` behavioral tests.

## Step 4: Stack-Top Drift Gate & Closeout

1. Run `keel_carve` (`audit`, `mode: "stack-top"`) at the top slice tip (or a temporary local merge commit when slices branch independently off trunk).
2. Port any forgotten prototype guard surfaced in `unaccountedDrift` into its owning slice, or explicitly record an intentional `drop`/`rewrite` update and re-audit.
3. Link the stack and close the unmerged Spike PR.

**Done when:** `mode: "stack-top"` reports zero `unaccountedDrift`, all `rewrite` verdicts are green, and the Spike PR is superseded.
