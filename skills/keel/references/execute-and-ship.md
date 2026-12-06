# Execute, Orchestrate & Ship

## 1. Dual Launch on Plan Lock

1. **Companion Teach Session (Copilot App)**:
   - Generate the `teach` kickoff prompt from `keel_workstream` (`packet`).
   - Spawn `create_session` (`name: "Learn: <Title>"`, `coordinate_with_creator: false`, `kickoff: { mode: "interactive", prompt }`) and record its ID (`record_learn_session`).
2. **Ticket Worker Fan-Out (`1 ticket = 1 branch = 1 PR`)**:
   - Query `keel_workstream` (`frontier`) for unblocked `ready` slices, and generate each slice's standalone prompt via `keel_workstream` (`packet`).
   - **GitHub Copilot App (`create_session` present)**:
     - *Parallel ready slices*: spawn one `create_session` per ready slice (`workspace_type: "worktree"`, `coordinate_with_creator: true`, `notify_on_idle: "once"`, `kickoff: { mode: "autopilot", prompt }`).
     - *Stacked slices*: spawn Layer 1 first; end the turn and resume on its idle notification; verify its pushed branch via `get_session`; record the slice state in `keel_workstream` (`update_slice`); then spawn Layer 2 with `base_branch` set to Layer 1's branch.
   - **Copilot CLI (`create_session` absent)**:
     - Ensure `<repo>.worktrees\<slug>-<sliceId>` via `keel_worktree` (`ensure`) and dispatch background `task` workers (`mode: "background"`) with the generated ticket prompt.

## 2. Lean-Autopilot Worker Rules

Inside each ticket worker:
- Stay strictly within the slice's **file fence** (plus matching test files); message the coordinator if cross-fence edits appear necessary.
- Drive `mattpocock-skills:tdd` for feature seams or `pstack:tdd` for bug regressions; check live diagnostics via `porthole_problems` when connected.
- Run the slice's **exit predicate**, strip slop (`deslop` + `no-comments`) on AI-heavy diffs, and run Matt's two-axis `code-review` (`Standards` + `Spec`), plus `thermos` or `benchmark-checklist` when stamped on the slice.
- Cap self-fix retries at **two rounds**; escalate unresolved blockers with exact command output.

## 3. Forge-Native PRs & Rebase Freshness

- **GitHub**: Format PRs with `pr` + `technical-writing` + `unslop` (honoring the App's PR assessment setting). Link dependent layers with `pr-stack`. Arm `babysit` or `manage_agent_merge` only after the full stack is open and requested.
- **Azure DevOps**: Open PRs via `az repos pr create --source-branch <branch> --target-branch <base> --work-items <id>`. Chain stacked slices with `--target-branch <parent-branch>` and retarget onto `main` as lower PRs merge.
- **Rebase check**: Record `(baseSha, headSha, branch, prUrl)` in `keel_workstream` (`update_slice`). Re-run the slice's **exit predicate** whenever rebasing changes either SHA.
