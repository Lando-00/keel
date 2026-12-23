# Choosing proof

Ask one question: what would convince the user that this works here? The repository answers it, not Keel.

## Learn how this project is tested

Look at what exists before inventing anything: agent instructions, the README, CI files, package scripts, test folders and any testing skills. If they answer the question, use them.

Write `docs/agents/testing.md` only when you had to work something out that the next agent would have to work out again, and no other guide holds it. Keep it to how to run the app, how to test it, what needs special access or money, and what an agent may use without asking. Add it to a ticket's files so it is reviewed. If a step in an existing guide is wrong, fix it there.

## Pick the least that proves the change

| The result is... | Prove it with |
| --- | --- |
| Settled by an exit code: tests, build, lint, types, a script | A command. Keel runs it |
| Something to look at or judge: a screen, a flow, answer quality | An agent test |
| Something the user wants someone else to check, or a step that cannot be undone | An independent test |
| Only true once deployed | A deployed test. Quick commands still come first |

Most tickets need only a command. Commands run from the top of the checkout, so name the package in the command when the repository has several, such as `npm --prefix web test`. A typo needs no deployment. If the project has no tests, write a small one, or run the thing and show what happened.

The worker may write its own commands and scripts, start services, or send a subagent. It may not skip a required proof. When a test needs money, a shared environment or someone's account, ask the user first unless the project's guide allows it.

## Costly tests

Put a slow or shared test on the ticket that completes the work, not on every ticket. Reserve a shared environment as an exclusive resource so two tickets do not deploy over each other. Save the job's link when it starts, so a restart collects the result instead of starting another. An outage is "unclear", not a failure.

Every edit or rebase expires a result. Finish the code first, then test. An independent test usually takes minutes. To check your own calculation or parsing, write a second script that does it another way. If a second independent test still fails, look at the finding yourself before paying for a third.