# Recovery

`resume` returns the saved plan, running workers and the next safe action. The saved records are right when chat or notes disagree.

For each running worker, look for its session by attempt or checkout:

- **Found:** pass what you saw back to `resume` with apply and the revisions it returned. Keep using that worker.
- **Known stopped or never started:** `release` it, then `begin` again.
- **Not sure:** leave the reservation alone and say what would settle it. Starting a second worker risks two agents editing the same files.

If one checkout is rejected, the others still recover. The reason is listed under skipped.

**Done when:** every interrupted ticket has a known worker, a release, or a stated blocker.

## Scheduled wakes

Only when the user asks. Create the schedule on the coordinator's own session with `save_session_automation`, then record it with `schedule`. Put the project path and workstream in the wake prompt. On each wake, resume with the wake flag and matching IDs, act on what is safe, and message the user only when the result says to notify. Pause when only a person can unblock the work. Clear it when the audit is complete. Leave schedules that belong to other work alone.