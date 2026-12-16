# Reserve work before starting a worker

Two coordinators can read the same ready frontier. Replacing a file atomically protects readers from partial writes but cannot stop both coordinators from launching a worker. Keel v0.3.0 will serialize admission across the workstream, even for slices with separate records.

## Claim and launch

Under the workstream lock, reload the plan and records. Check slice membership, the [slice base](0001-slice-inputs.md), and the absence of another claim. Count reserved and running attempts against the worker limit. Reserve all requested exclusive resource names together or none at all.

Persist the attempt ID, pinned base, and reservations before releasing the lock. Pass that ID to the worker at launch, outside the lock. Record its identity under the same lock. Require the workstream, slice, current attempt, and expected record revision on worker updates. Reject superseded writes.

## Recover after interruption

Reconcile before resuming dispatch. Observe the checkout path and branch, Git revisions, pull request target and status, and available worker identities. Apply only differences if the record revision still matches. Otherwise, refresh the observations.

| Evidence | Action |
| --- | --- |
| One matching live worker, missing recorded session ID | Attach it to the existing attempt. |
| Confirmed failed launch or stopped worker | Release its reservations. Preserve any branch and changes for the next attempt. |
| Ambiguous identity, detached checkout, or missing evidence of a stop | Keep the reservation and report what needs confirmation. |
| Changed target or revisions | Invalidate the verdict and report the required work. |

A timeout alone cannot prove a worker stopped. This can delay a retry, but it prevents duplicate writers after a crash between launch and registration. Reconciliation never starts a worker, deletes work, rebases a branch, or retargets a pull request. Repeating it with unchanged evidence makes no further writes.
