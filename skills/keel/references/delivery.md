# Delivery

## Pull requests

`done` verifies the committed work and names the branch and target. Open the PR with the App, `gh`, or `az repos pr create --source-branch <branch> --target-branch <target> --work-items <id>`. Record it with `update_slice`.

If the target moved, `done` says so. Rebase, then run it again. Local tickets can finish without rebasing unless the ticket they build on changed. Changing the target, base or head always needs fresh checks.

Stack a child on its verified parent branch. After the parent lands, retarget the child to the workstream's base branch. After a squash merge, restack only the child's own changes. Record a merge with the commit that actually landed. Never merge automatically.

## Local-only work

Workers may commit on their own branch. Nothing is pushed. A ticket can build on one finished local parent once that parent is committed. If it needs two or more, ask the user to merge those branches into the base branch first. That is their decision. To test finished tickets together without touching the base branch, merge them on a temporary local branch and run `verify` there.

## Changing scope

Before editing another file, a worker claims it with the `own` command in its ticket. Only the coordinator may widen scope, and only within the agreed goal. Ask the user before changing the goal.

## Stopped or stuck workers

`release` a ticket only when you know its worker stopped or never started. Its files stay on disk and the next `begin` makes a new checkout. A timeout or a quiet session proves neither.

`park` work that waits on a person, another ticket or an outside event, and say what would unblock it. Carry on with independent work.

## Measurements

Give the desktop, a port or a device to one ticket at a time as an exclusive resource. For a speed claim, measure before and after under the same conditions and report the spread.