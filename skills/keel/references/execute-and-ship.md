# Execute and ship

## 1. Recover before resuming

Run `/workitem reconcile [slug]` before resuming or retrying an uncertain launch. The default report changes nothing. Compare local Git evidence with the forge and known workers. A timeout, missing session, or idle notification does not prove a worker stopped.

Keep ambiguous reservations. For a unique match, use `reconcile` with explicit apply and current revisions to attach the worker or invalidate stale evidence. Use `release` only after confirming a failed launch or stopped worker. Preserve branches and changes. Refresh after a revision conflict.

**Done when:** Each interrupted attempt has an identified owner, a confirmed release, or a reported blocker. Exploration stops with recorded findings.

## 2. Claim before launch

1. Refresh the configured workstream base. Check `frontier` for candidates. A single unmerged parent must have a published, currently verified tip. For multiple parents, wait until the refreshed base contains every confirmed landing commit, including squash results.
2. Call `claim` with a unique attempt ID and current slice revision. The claim pins the base and reserves a worker slot and all exclusive resources together. The default cap is two. Only `acquired: true` permits a launch. A replay never authorizes another worker.
3. Generate the ticket packet after claiming. Pass the pinned base and attempt identity to one isolated worker. With `create_session`, use a coordinated App worktree session in Autopilot mode on the pinned branch. Otherwise use `keel_worktree` to ensure a sibling worktree and launch a CLI `task` worker there. Without either capability, hand off the packet manually.
4. Confirm the checkout starts at the pinned revision. Record the worker identity, branch and path with `update_slice` under that attempt and the latest revision. Reconcile any uncertain result before retrying.

Only if the user requests Learn or invokes `/keel-teach`, check the workstream's recorded Learn session ID first. Verify it belongs to this workstream and is available before forwarding with `send_session_message`, and link back to the chat. Replace only a confirmed unavailable session, inspect existing sessions rather than retrying an uncertain launch blindly, and record the new ID after creating one interactive App child (`coordinate_with_creator: false`) with the Teach packet. In a child session, standalone chat, CLI, or unknown caller role, teach inline without spawning a grandchild. Learn stays read-only and never blocks delivery; Canvas and Porthole are optional.

**Done when:** Each launched worker has one claim and an isolated checkout. Unresolved launches retain their reservations.

## 3. Verify the committed change

Stay inside the file fence, including tests. Stop and report any missing path. Use available skills for seam TDD or regression testing. Run the exit command, review the diff against standards and the spec, and run any required carve audit. Report unavailable checks as blockers. Stop after the planned retry limit, normally two rounds.

Commit the changes and keep the checkout clean. Supply the tested target, base SHA, head SHA and complete check results to `update_slice`. Keel audits the committed diff against the fence, including deletions and both sides of moves. Record worker completion separately from PR status and verification.

**Done when:** The current comparison passes the fence audit and required checks, or the worker reports a concrete blocker.

## 4. Publish and confirm delivery

On GitHub, use the App or `gh` to open the PR. On Azure DevOps, use `az repos pr create --source-branch <branch> --target-branch <target> --work-items <id>`. For a stack, target the verified parent branch first. On either forge, after the parent merges, retarget the child onto the workstream's configured `baseBranch`. After a squash merge, restack only the child's changes.

Record the PR and its status. A change to the target or either SHA invalidates the verdict. Rerun all required checks before accepting the PR or unlocking dependents. Confirm the actual landing commit on the refreshed base before recording a merge.

**Done when:** Every delivery slice has a currently verified open PR or a confirmed merge. A live Learn session is never required.
