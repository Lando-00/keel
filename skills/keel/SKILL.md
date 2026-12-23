---
name: keel
description: "Coordinate work that needs several workers, several PRs, or must survive a restart, on GitHub or Azure DevOps. Not for a single ordinary change."
user-invocable: true
metadata:
  author: Lando-00
  version: 0.7.0
---

# Keel

Keel remembers the plan, keeps workers out of each other's files, and runs the checks that decide when work is done. The code enforces those rules, so this guide covers only judgment.

**Is Keel needed?** One change in one checkout needs no workstream. Do it directly, prove it works and say so. Use Keel when work splits across workers or PRs, or must survive a restart. If the user asks for Keel by name, use it.

Load `keel_workstream` with `tool_search_tool`. Load `keel_carve` only to split a prototype.

## Stage 1: Understand

1. To continue saved work, use `resume` with the user's own words as the goal, and follow [recovery](references/recovery.md). Do not replan finished decisions.
2. Otherwise state the outcome, how it will be proven and any limits. Read the code before planning. If `open` says similar work is unfinished, offer to continue it.
3. Settle questions yourself by running or reading something. When several need real digging, or the design is contested, use `grill-docs`: it answers what evidence can settle and brings the user only the rest.
4. If the goal is to improve something, aim for 100x. Measure first, find what limits it, and question whether that part needs to exist. If you stop short, show the limit: the measurement, what you tried, and what would have to change to pass it. "Too hard" is not proof. Never weaken a check to reach a number.

Record a decision or fact only when a worker must know it and could not see it in the code. Record a question only if it is a product choice still waiting for the user.

**Done when:** you can say what success looks like and which command or screenshot would show it.

## Stage 2: Plan

Call `open` with the title and tickets together. Keel saves the user's own words and puts them in every ticket, so summarize the outcome without copying each rule. If this chat covered other work first, pass only the words about this goal as `request`. For each ticket give the outcome, its files including tests, and how it will be proven. Usually that is an exact command that fails without the change. For results a command cannot settle, have an agent test it. See [choosing proof](references/proof.md) when the project is new to you or a plain test command is not enough.

Prefer the fewest tickets that can be reviewed alone. Choose the split with [PR strategies](references/pr-strategies.md). Add a dependency only when one ticket needs another's code. Two workers cost more than one, so split for speed or independence, not neatness.

Mark tickets local only when the user does not want anything pushed. Name a risk on a ticket only if you can point at it in this work. Then `keel_advise_skills` can suggest a method.

**Done when:** every ticket has an outcome, files and a way to prove it that suits this project.

## Stage 3: Build

1. Call `begin` for each ticket worth starting now. When you will do the first ticket yourself, start it in the same `open` call. It reserves the work, prepares a checkout and returns the full ticket. For App sessions that make their own checkout, ask for a host checkout.
2. Start one worker per `acquired: true`, and pass the ticket unchanged. Add only context the ticket lacks. If you are doing the work yourself, follow the ticket.
3. Let workers work. They finish with the `done` command in the ticket, which runs the check. Read the result rather than asking for a report. If a ticket needs an independent test, give its test brief to a fresh agent.
4. Open PRs only when asked or already agreed. For stacks, landing and stopped workers, see [delivery](references/delivery.md).

By default, do not send another agent to check finished work. Check it yourself: a second script that works the answer out another way is faster and catches as much. Use a challenger when the user asks for one, or before something that cannot be undone, such as deleting data, moving money, changing who has access, or publishing a release. Ask for every problem at once, and stop after two rounds. **Use a challenger from a different company than your own model. If none is available, use a fresh agent and say so.** An objection counts when it comes with a failing example or a measurement. Otherwise it is an opinion.

**Done when:** the workstream is `complete`. The last `done` says so, and says where the work is, so a separate audit adds nothing. After several workers or a restart, run `audit`. If it says tickets were not tested together, combine them on one branch and run the `verify` command there. An empty queue is not completion.

## Report

Check the result against the user's own words, not just the tickets. Then tell them what now works, how it was shown, and anything unproven or waiting on them. List the choices you made for them, so they can overrule any. Separate what Keel saw pass from what an agent tested, and mention anything else the audit lists: proof that was self-reported, weak or dropped, a check the worker edited, or work not tested together. Leave out ticket, attempt and revision numbers unless asked.