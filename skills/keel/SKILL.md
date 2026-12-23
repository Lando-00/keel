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
2. Otherwise state the outcome, how it will be proven and any limits. Read the code before planning.
3. Settle technical questions yourself by running or reading something. Ask the user only about product choices, together, with a recommendation. For a large or contested design, use `grill-docs`.

Record a decision or fact only when a worker must know it and could not see it in the code. Record a question only if it is a product choice still waiting for the user.

**Done when:** you can say what success looks like and which command or screenshot would show it.

## Stage 2: Plan

Call `open` with the title and tickets together. Keel saves the user's own words and puts them in every ticket, so summarize the outcome without copying each rule. If this chat covered other work first, pass only the words about this goal as `request`. For each ticket give the outcome, its files including tests, and exact commands in the verification list. Those commands are what Keel accepts as proof, so choose ones that fail without the change.

Prefer the fewest tickets that can be reviewed alone. Choose the split with [PR strategies](references/pr-strategies.md). Add a dependency only when one ticket needs another's code. Two workers cost more than one, so split for speed or independence, not neatness.

Mark tickets local only when the user does not want anything pushed. Name a risk on a ticket only if you can point at it in this work. Then `keel_advise_skills` can suggest a method.

**Done when:** every ticket has an outcome, files and a command that proves it.

## Stage 3: Build

1. Call `begin` for each ticket worth starting now. It reserves the work, prepares a checkout and returns the full ticket. For App sessions that make their own checkout, ask for a host checkout.
2. Start one worker per `acquired: true`, and pass the ticket unchanged. Add only context the ticket lacks. If you are doing the work yourself, follow the ticket.
3. Let workers work. They finish with the `done` command in the ticket, which runs the check. Read the result rather than asking for a report.
4. Open PRs only when asked or already agreed. For stacks, landing and stopped workers, see [delivery](references/delivery.md).

Judge other agents' objections on evidence. An objection with a failing example is a bug. One without is an opinion. Ask one fresh reviewer to look at risky or visible work, for two rounds at most.

**Done when:** `audit` reports `complete`. An empty queue is not completion.

## Report

Check the result against the user's own words, not just the tickets. Then tell them what now works, how it was shown, and anything unproven or waiting on them. If the audit lists self-reported checks, say so. Leave out ticket, attempt and revision numbers unless asked.