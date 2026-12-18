# Execute and ship

## 1. Recover before resuming

Run `/keel-workstream reconcile [slug]` before resuming or retrying an uncertain launch. The default report changes nothing. Compare local Git evidence with the forge and known workers. A timeout, missing session, or idle notification does not prove a worker stopped.

Keep ambiguous reservations. For a unique match, use `reconcile` with explicit apply and current revisions to attach the worker or invalidate stale evidence. Use `release` only after confirming a failed launch or stopped worker. Preserve branches and changes. Refresh after a revision conflict.

**Done when:** Each interrupted attempt has an identified owner, a confirmed release, or a reported blocker. Exploration stops with recorded findings.

## 2. Claim before launch

1. Refresh the configured workstream base. Check `frontier` for candidates. A single unmerged parent must have a published, currently verified tip. For multiple parents, wait until the refreshed base contains every confirmed landing commit, including squash results. Run `preflight` with the expected project root, intended local or remote launch and the loaded skill's version. Compare the reported checkout, branch, pinned tree, remote and required inputs. Never copy or commit missing files automatically. If the remote lacks local inputs, offer an explicit local run or a user-created baseline.
2. Call `claim` with a unique attempt ID and current slice revision. The claim pins the base and reserves a worker slot and all exclusive resources together. The default cap is two. Only `acquired: true` permits a launch. A replay never authorizes another worker.
3. Generate the ticket packet after claiming. Pass the pinned base and attempt identity to one isolated worker. With `create_session`, use a coordinated App worktree session in Autopilot mode on the pinned branch. Otherwise use `keel_worktree` to ensure a sibling worktree and launch a CLI `task` worker there. Without either capability, hand off the packet manually.
4. Confirm the checkout starts at the pinned revision and has its required inputs before editing. Remote workers must report that check from their own checkout. Record the worker identity, branch, path and delivery receipt with `update_slice` under the same attempt, delivery key and latest revision. Missing receipts remain uncertain. Reconcile instead of retrying a launch. On resume compare runtime versions with the loaded skill, not the latest marketplace listing.

For `/keel-teach` or Learn opt-in, follow [Keel Teach](../../teach-me/SKILL.md) to reuse or open a Learn chat as coordinator, or teach inline elsewhere. Never wait for a lesson to finish before continuing delivery.

**Done when:** Each launched worker has one claim and an isolated checkout. Unresolved launches retain their reservations.

## 3. Check the outcome once

Investigate freely. Before editing outside the fence, request `amend_ownership` with the exact paths and reason. Include tests. The limit is three extra files per slice across restarts. Escalate conflicts, larger changes and product scope decisions.

Start with the narrowest reproduction and a relevant smoke check. Expand coverage on failure, higher risk or broader claims. Run required exit and safety checks, review the diff against standards and the spec, and run any required carve audit. Report unavailable checks as blockers.

Reserve the desktop as an exclusive resource for one measurement owner. For speed claims, name the signal, warm up, pair before and after samples and report their spread. Cutting redundant window moves from 54 to zero does not prove higher FPS.

Use `record_retry` before each self-fix. Retry only with a new evidence digest or a materially different hypothesis. Stop on a repeat or at the planned limit, never more than two retries per slice across attempts. Escalate with the failing check.

For explicit no-push work, stop before publication. Do not copy, commit or push local changes without authorization. Use `complete_local` with the current attempt and revision, no-push confirmation, passing checks, review summary, outcome and a nonempty evidence file in the checkout. Record the tested source digest. If the pinned base, required inputs, fence or receipt changes, replace stale proof with fresh checks. Show unrelated edits without dispatching another worker.

For PR delivery, commit the changes and keep the checkout clean. Supply the tested target, base SHA, head SHA and complete check results to `update_slice`. Keel audits the committed diff against the fence, including deletions and both sides of moves. Record worker completion separately from PR status and verification.

Send one handoff with the attempt, tested head or digest, outcome, evidence path, limits and unresolved decisions. Until then, wake the coordinator only for blockers, decisions or invalidation. Do not poll a busy worker or relay host reminders as Keel updates. Reuse current proof unless missing, stale, contradictory or subject to an independent check.

**Done when:** The worker reports current local proof, a checked committed change or a concrete blocker.

## 4. Publish and confirm delivery

Skip this step for no-push work. Local completion never grants a PR verdict or unlocks Git dependencies. If the user later requests publication, verify the committed change first.

On GitHub, use the App or `gh` to open the PR. On Azure DevOps, use `az repos pr create --source-branch <branch> --target-branch <target> --work-items <id>`. For a stack, target the verified parent branch first. On either forge, after the parent merges, retarget the child onto the workstream's configured `baseBranch`. After a squash merge, restack only the child's changes.

Record the PR and its status. A change to the target or either SHA invalidates the verdict. Rerun all required checks before accepting the PR or unlocking dependents. Confirm the actual landing commit on the refreshed base before recording a merge.

**Done when:** Every delivery slice has a currently verified open PR or a confirmed merge. A live Learn session is never required.
