# keel

[![CI](https://github.com/Lando-00/keel/actions/workflows/ci.yml/badge.svg)](https://github.com/Lando-00/keel/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Lando-00/keel)](https://github.com/Lando-00/keel/releases)

Keel runs work that is too big for one agent session: several workers, several pull requests, or a job that must survive a restart. It works in the Copilot App and Copilot CLI, with GitHub or Azure DevOps.

For one ordinary change, use normal chat. Keel adds nothing there.

## Use it

Say what you want in your own words.

| You want to... | Type |
| --- | --- |
| Build something large | `/keel Add saved searches. Keep it local.` |
| Continue after a restart | `/keel-resume the saved searches feature` |
| See where things stand | `/keel-status` |
| Settle a design first | `/keel-grill Should saved searches follow the user or the project?` |
| See the commands and check your setup | `/keel-help` |

`/keel-resume` on its own continues the only unfinished goal, or shows you a list. `/keel-grill` answers what it can from evidence and asks you only what is left. Start with `interview` to be asked one question at a time.

For anything else, just ask: "split this prototype into PRs", "teach me how this works", "set up Azure DevOps for Keel".

## What it guarantees

- **Checks are seen, not claimed.** Keel runs each ticket's check itself and ties the result to the exact files. Edit a file afterwards and the result no longer counts.
- **Judgement needs evidence.** When no command can settle a result, an agent tests it and hands in what it saw. "Could not tell" never passes. The audit separates what Keel saw from what an agent tested.
- **Nothing required is dropped quietly.** If a plan stops asking for proof after work has started, the audit says what was dropped and why.
- **Workers stay apart.** Each ticket has its own checkout and its own files.
- **Restarts are safe.** Plans, running workers and results are saved in the repository's Git folder. Keel never starts a second worker while the first might still be running.
- **Nothing is merged for you.** Local-only work is never pushed.

## How a ticket runs

The coordinating agent makes a plan, then calls `begin`. Keel reserves the ticket, creates a checkout and returns the instructions. The worker builds the change and runs the command printed in the ticket:

```powershell
node keel-cli.mjs done --summary "Added the toggle" --review "Read the whole diff" -- node --test tests/theme.test.js
```

Keel runs the check. If it passes on the current files, the ticket is finished. No IDs, revision numbers or evidence files are needed.

The check command stays visible in the command line, so your usual command approval still applies. Keel refuses package installs and inline shell commands there, so a check cannot hide one.

### When a command is not enough

Keel has no built-in idea of how your project is tested. The agent learns that from your repository and picks the least that proves the change.

| The result is... | Proof |
| --- | --- |
| Settled by an exit code | A command that Keel runs |
| Something to look at or judge | An agent test, with evidence |
| Something you want someone else to check, or a step that cannot be undone | The same, by a fresh agent that did not write the code |
| Only true once deployed | A test of the running service, matched to the ticket's commit |

`test <name>` pins the code and prints a brief that any agent can follow. `prove <name>` records the result and keeps a copy of the evidence. A long job can be saved with `test <name> --run <link>`, so a restart collects it instead of starting it again.

Keel keeps a copy of evidence files. It does not open links, and the audit marks results backed only by one. It can check that evidence was handed in for this exact code. It cannot check that the agent judged it well, or that the tester really was a different agent.

If a new test also passes on the old code, Keel points that out. It never blocks, because a refactor should pass both.

Tickets can pass alone and still break each other. The audit says when that has not been tested. `verify` runs every ticket's checks on the combined work, and refuses while any of it is unfinished or missing. It cannot repeat an agent's test, so the audit says when that was not redone. If an older Keel finished a ticket and its checkout is gone, run `verify` on the base branch to check that ticket again. The audit tells you when.

Some things Keel cannot catch: a check that passes only because of something on your machine that Git does not track, or someone who tampers with the machine or with Keel's saved records.

`node scripts/keel-cli.mjs --help` lists every command.

## Install

```powershell
# 1. Install Keel (auto-updates at session start via marketplace.json)
copilot plugin marketplace add Lando-00/keel
copilot plugin install keel@keel-marketplace

# Optional manual installation instead of the setup conversation
copilot plugin marketplace add mattpocock/skills
copilot plugin install mattpocock-skills@mattpocock

copilot plugin marketplace add michael-denyer/pstack-claude
copilot plugin install pstack@pstack-claude

copilot plugin marketplace add Lando-00/porthole
copilot plugin install porthole@porthole-marketplace
```

After installing Keel, start a new session. `/keel-help --print` shows the commands and a setup report without a model turn. `/keel-help` explains them in chat. Review the proposed commands and choose which companions to install, or keep Keel alone. Discovery never installs anything.

`/keel-help defaults standard adaptive off` saves a profile, adaptive parallelism and Learn choice under `COPILOT_HOME/keel/defaults.json` (normally `~/.copilot/keel/defaults.json`). Replace `adaptive` with a number to set an explicit worker limit for new runs. Use `on` for teaching. The `learn` profile requires `on`.

User-only commands such as `/mattpocock-skills:teach` remain manual.

Keel starts no background process until you use it.

## Settings

| Setting | Effect |
| --- | --- |
| `/keel-help defaults standard adaptive off` | Save your usual profile, worker limit and teaching choice |
| Profile `quick`, `standard`, `full` | How much planning and review large work gets |
| Profile `explore` | Record findings only, no production work |
| `maxConcurrentWorkers` | A hard limit on workers. Otherwise Keel adapts |
| `proof: "reported"` | Accept a worker's word for its checks. The audit flags it |

## Long or unattended runs

Say so when you start: `/keel Build saved searches. Continue unattended and open PRs for review.` Keel schedules wake-ups only when you ask, only in the App, and only on its own session. If only you can unblock the work, it tells you once and pauses.

## Azure DevOps

Ask Copilot to "set up Azure DevOps for Keel". It detects the organization, writes a short tracker guide if you have none, and accepts `AB#1234` in `/keel`.

## Optional companions

Keel works alone and does not choose skills for you. Copilot already sees [Matt Pocock's skills](https://github.com/mattpocock/skills) and [pstack](https://github.com/michael-denyer/pstack-claude) if you install them, and you can ask for one by name. [Porthole](https://github.com/Lando-00/porthole) adds VS Code walkthroughs.

## Is it actually better?

`scripts/scorecard.mjs` runs the same jobs on two versions of Keel and prints the difference:

```powershell
node scripts/scorecard.mjs <older checkout> <newer checkout>
```

## Develop

```powershell
node tests/validate.mjs
node --test tests/*.test.mjs
```

Design decisions are in [docs/adr](docs/adr). Terms are in [GLOSSARY.md](GLOSSARY.md).