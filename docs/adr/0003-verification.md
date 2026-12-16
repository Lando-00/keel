# Keep verification separate from delivery progress

An open pull request can have a failed check. A completed implementation can need a new review after a rebase. Keel v0.3.0 will track worker progress, pull request status, and verification separately rather than let the last update overwrite all three.

| Observation | Effect |
| --- | --- |
| Worker finishes | End the attempt. Do not infer a pull request or a passing verdict. |
| Forge reports an open, closed, or merged pull request | Update delivery status. Preserve the outcome of the checks. |
| All required checks and the file fence pass for the current target, base SHA, and head SHA | Derive verified status for that exact combination. |
| Target, base SHA, or head SHA changes | Keep prior evidence as stale. Block stacking and acceptance until fresh checks pass. |
| A late result names an old attempt or revision | Reject it without changing the current record. |

Require the revisions that the worker tested. Never assign the latest revisions to a result that lacks them. Unknown live revisions cannot establish verification. Read legacy records as observations and reconcile them before granting readiness. The frontier, packets, and status summaries must agree even when an old record says both `verified` and `staleAfterRebase`.
