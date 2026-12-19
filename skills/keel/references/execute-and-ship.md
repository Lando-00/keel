# Execute and ship

## 1. Recover before resuming

After a restart or compaction, confirm the project root and slug. Run `resume` and read the returned `RESUME.md` summary, then inspect the relevant decision, slice and evidence records. Saved JSON is authoritative, not chat or Markdown. Keep the slug explicit even when another workstream is active. Use a stable decision key when recording a decision. Do not repeat settled questions.

Check available host sessions and forge status against the attempt, delivery key, repository, checkout, pinned base and live Git history. Send only supported observations to `resume` with explicit apply and current revisions. Verify the worker's acknowledgement, not just its title. No unique proof means no retry. A timeout, missing session or idle notification does not prove a stop. Refresh on a revision conflict.

Keep ambiguous reservations. Use `park` with a reason, owner and human, dependency or external unblock condition. Only `release` after confirming a failed launch or stopped worker. Preserve changes. `unpark` requires matching proof and never starts a worker. Continue independent work when ownership and resources allow. With an open PR, resume the existing branch rather than creating a new one.

**Done when:** Each interrupted attempt has an identified owner, a confirmed release, or a reported blocker. Exploration stops with recorded findings.

## 2. Claim before launch

1. Refresh the configured workstream base. Check `frontier` for candidates. A single unmerged parent must have a published, currently verified tip. For multiple parents, wait until the refreshed base contains every confirmed landing commit, including squash results. Run `preflight` with the expected project root, intended local or remote launch and the loaded skill's version. Compare the reported checkout, branch, pinned tree, remote and required inputs. Never copy or commit missing files automatically. If the remote lacks local inputs, offer an explicit local run or a user-created baseline.
2. Select useful work, not every eligible task. Call `claim` with a unique attempt ID and current slice revision. On recovery include the latest snapshot revision and the same live observations. Refresh after each claim. The claim reserves a slot and exclusive resources. Only a fresh `acquired: true` permits a launch.
3. Pass the actual ticket packet, including delivery key, slug, slice, attempt and pinned base, to one worker. Use a coordinated App worktree session on the pinned branch or a CLI worker in an isolated sibling checkout. Ask the worker to acknowledge the packet with its session and checkout identity before editing. With neither capability, hand off manually.
4. Confirm the checkout starts at the pinned revision and has its required inputs before editing. Remote workers must report that check from their own checkout. Record the worker identity, branch, path and delivery receipt with `update_slice` under the same attempt, delivery key and latest revision. Missing receipts remain uncertain. Reconcile instead of retrying a launch. On resume compare runtime versions with the loaded skill, not the latest marketplace listing.

For `/keel-teach` or Learn opt-in, follow [Keel Teach](../../teach-me/SKILL.md) to reuse or open a Learn chat as coordinator, or teach inline elsewhere. Never wait for a lesson to finish before continuing delivery.

**Done when:** Each launched worker has one claim and an isolated checkout. Unresolved launches retain their reservations.

## 3. Check the outcome once

Investigate freely. Before editing outside the fence, request `amend_ownership` with exact paths and a reason. Include tests. Only the coordinator may widen scope for a justified fix within the agreed goal. Do not override exclusions or ownership conflicts. Ask the user before changing the goal.

Start with the narrowest reproduction and a relevant smoke check. Expand coverage on failure, higher risk or broader claims. Run required exit and safety checks, review the diff against standards and the spec, and run any required carve audit. Report unavailable checks as blockers.

Reserve the desktop as an exclusive resource for one measurement owner. For speed claims, name the signal, warm up, pair before and after samples and report their spread. Cutting redundant window moves from 54 to zero does not prove higher FPS.

Use `record_retry` before each self-fix. Retry only with a new evidence digest or a materially different hypothesis. Stop on repeated work, lack of progress or an explicit user limit. Scale review to impact, not file count. Keep required review and checks.

For explicit no-push work, stop before publication. Do not copy, commit or push local changes without authorization. Use `complete_local` with the current attempt and revision, no-push confirmation, passing checks, review summary, outcome and a nonempty evidence file in the checkout. Record the tested source digest. If the pinned base, required inputs, fence or receipt changes, replace stale proof with fresh checks. Show unrelated edits without dispatching another worker.

For PR delivery, commit the changes and keep the checkout clean. Supply the tested target, base SHA, head SHA and complete check results to `update_slice`. Keel audits the committed diff against the fence, including deletions and both sides of moves. Record worker completion separately from PR status and verification.

Send one handoff with the attempt, tested head or digest, outcome, evidence path, limits and unresolved decisions. Until then, wake the coordinator only for blockers, decisions or invalidation. Do not poll a busy worker or relay host reminders as Keel updates. Reuse current proof unless missing, stale, contradictory or subject to an independent check.

**Done when:** The worker reports current local proof, a checked committed change or a concrete blocker.

## 4. Publish and confirm delivery

Skip this step for no-push work. Local completion never grants a PR verdict or unlocks Git dependencies. If the user later requests publication, verify the committed change first.

On GitHub, use the App or `gh` to open the PR. On Azure DevOps, use `az repos pr create --source-branch <branch> --target-branch <target> --work-items <id>`. For a stack, target the verified parent branch first. On either forge, after the parent merges, retarget the child onto the workstream's configured `baseBranch`. After a squash merge, restack only the child's changes.

Record the PR and its status. A change to the target or either SHA invalidates the verdict. Rerun all required checks before accepting the PR or unlocking dependents. Confirm the actual landing commit on the refreshed base before recording a merge.

Run `audit` with current PR and session observations before declaring completion. An empty queue can mean waiting. Never merge automatically. Learn never blocks delivery.

**Done when:** The audit says `complete`. Otherwise continue safe work or report the blocker once.

## 5. Optional App wakes

Only on explicit request, opt the workstream into scheduled recovery. Use `get_session_automation` first. If another schedule owns that session, leave it alone. Choose a useful cadence for the work and use `save_session_automation` on the coordinator session, not a new chat on each wake. Do not impose a wake count or expiry.

Pin the project root and slug in the wake prompt. Instruct the coordinator to read its own host schedule and the workstream's saved binding, call `resume` with the wake flag and matching IDs, then follow section 1. After creating the schedule, verify it on the host and record the actual automation ID, owning session ID and cadence with `schedule`. If creation or ownership is uncertain, inspect before retrying. A saved preference alone does not schedule anything.

During a wake, use the apply result's notification flag. Do not send another update when nothing requires attention. For `pause` (human input only) or `clear` (complete), verify the exact owner and automation ID again. Pause or clear only that automation, confirm on the host and record the result. If only clearing is supported, retain the cadence for explicit resumption. Keep external waits scheduled. If the host lacks controls or the new chat does not own the schedule, state that limitation and give `/keel-resume <slug>`. Do not claim a schedule was changed.

**Done when:** The host and saved binding agree, or the user knows how to continue manually.
