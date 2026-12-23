# Accept agent tests as evidence, never as observation

[Observed checks](0007-observed-checks.md) made results trustworthy, but only for things an exit code can settle. Real projects also need someone to look: a deployed service, a screen, the quality of an answer. Forcing those into a command produced scripts that always passed, or a plan-wide switch that trusted every report.

A ticket now names each result that needs judgement. An agent tests it in two steps. `test` records the fingerprint of the code and prints a brief. `prove` accepts the result only if the fingerprint is the same. The brief stands alone, so a fresh agent can follow it.

- **A pass needs more than a failure.** It needs the method, the expected and actual results, and evidence. Keel copies files, but only records links, and the audit says when a link is all there is. A failure or "unclear" is accepted with less, because nobody gains by faking one.
- **Unclear is not a pass.** Outages belong here, so an unstable environment neither passes nor fails the code.
- **A deployed test names the running build**, and it must be the ticket's commit. Testing an older build is the most likely honest mistake. A later commit needs a new test even if its files are the same, because the service reports a commit, not its files.
- **Dropped requirements stay visible.** A plan may ask for less after work starts, but only with a reason that the audit shows.
- **The audit never mixes the two.** It lists agent-tested results separately from checks that Keel saw.

Keel cannot tell whether the judgement was good or whether an independent tester was really independent. It records who claimed what, so a person can check.

We considered having Keel start the tests itself. That would need knowledge of every deployment system, and it would hide costly commands from the user's approval.