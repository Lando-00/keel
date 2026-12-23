# Recovery

`resume` returns the saved plan, what was running and the next safe action. The saved records are right when chat or notes disagree.

First decide whether each interrupted worker is gone. **If the user says the machine, app or session stopped, every local worker is gone.** Take their word and do not investigate processes. Otherwise look for the session once.

- **Gone, with a local checkout:** continue in that checkout, yourself or with a new worker given the same ticket. Read what is already there, finish it, and run the ticket's `done` command. Nothing needs releasing.
- **Gone, with nothing worth keeping, or never started:** `release` it, then `begin` again for a clean checkout.
- **Still running:** keep it. If its session is not linked, pass what you saw to `resume` with apply and the revisions it returned.
- **Cannot tell:** leave it alone and say what would settle it. A second worker in the same files loses work. Carry on with independent tickets.

**Done when:** every interrupted ticket is being worked on, released, or has a stated blocker.

## Scheduled wakes

Only when the user asks. Create the schedule on the coordinator's own session with `save_session_automation`, then record it with `schedule`. Put the project path and workstream in the wake prompt. On each wake, resume with the wake flag and matching IDs, act on what is safe, and message the user only when the result says to notify. Pause when only a person can unblock the work. Clear it when the audit is complete. Leave schedules that belong to other work alone.