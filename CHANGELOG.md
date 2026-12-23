# Changelog

## 0.7.2

- `verify` saves nothing if the plan changes while it runs. Before, it could record a new check as passed without running it.
- A test report closes only the job it came from. If several jobs were saved for one test, name yours with `prove --run`. A late report could erase a newer job. The audit lists jobs of finished tickets whose result nobody collected (`openJobs`).
- A crash at any moment while taking or clearing a lock now clears itself. Two badly timed crashes could block a workstream for good. An unfinished lock from v0.7.1 or older is never removed automatically, because that Keel may still be using it. Keel says how to clear it.
- If new tests cannot start on the old code, for example because they import something new, Keel says it cannot tell whether they would catch a mistake. It used to count that as proof.
- Test projects such as `src/Foo.Tests/` are recognised.
- The evaluation script fails if Keel stops refusing empty repositories.
- A `request` that is not text is refused with a clear message, before a workstream is created.

## 0.7.1

- `verify` can renew a ticket that an older Keel finished when its checkout is gone. Run it on an up-to-date base branch with `--review "<what you saw>"`. It runs that ticket's checks there, and refuses if none of the ticket's files changed since it started. Before, such a ticket waited forever.
- The audit says what to do next about finished work that no longer counts, and lists tickets renewed this way under `recheckedLater`.
- The glossary says ticket, as the rest of Keel does.

## 0.7.0

**Finishing work**

- Keel runs each ticket's check itself and ties the result to the exact files. A worker can no longer finish by saying the tests passed. Set `proof: "reported"` to trust workers; the audit flags those tickets.
- Workers finish with one command, `done -- <check>`. They need no attempt IDs, revisions, delivery keys or evidence files.
- Checks run only from the top of the checkout, so the same words cannot start a different program in a subfolder.
- `open` can start the first ticket in the same call.
- Tickets can list folders and patterns such as `src/*` as their files.
- `open` accepts tickets, so a plan takes one call. `begin` reserves a ticket, prepares its checkout and returns the instructions.
- Finished work reopens if its check later fails, its plan changes, or untested commits are added. Run `done` again to finish it.
- Work is refused when its commit lacks a file that was tested, such as one Git ignores, or when a merge leaves the finished version behind.
- Tickets can pass alone and still break each other. The audit says when they were not tested together, and `verify` runs every check on the combined work once all of it is there. If that fails, the work stays open until it passes.
- The audit shows when a ticket edited the script that checks it.
- If files are written while a check runs, Keel asks for one more run.
- Checks refuse common package installs and inline shell commands, because your command approval sees only the outer Keel command. A timeout stops everything the check started.

**Proving what a command cannot**

- A ticket can ask an agent to test something, such as a deployed service or a screen, and hand in evidence. It can require a fresh agent or a deployed build of the exact commit.
- "Could not tell" never passes. Editing the code or losing the evidence reopens the ticket, until its PR merges.
- Long jobs survive a restart. Their link is saved and the result is collected later, unless the code or the question has changed.
- The audit marks evidence that is only a link, because Keel does not open or keep it.
- Keel points out a new test that also passes on the old code.
- The audit lists agent-tested results, weak tests and any required proof that was dropped after work started.
- Agents learn how each project is tested and choose the least that proves the change.

**Planning**

- Grilling sends separate questions to subagents and asks you only what evidence cannot settle. It ends with a list of what was decided for you.
- Agents check their own work first. They call in a challenger when you ask, or before something that cannot be undone. It comes from a different company than the agent's own model, and needs a failing example.
- Improvement goals aim for 100x, or show the measured limit.
- Starting a goal that matches unfinished work offers to continue it.

**Fewer commands**

- Five commands remain: `/keel`, `/keel-resume`, `/keel-status`, `/keel-grill` and `/keel-help`. `/keel-status` replaces `/keel-workstream`, and `/keel-help` includes `/keel-setup`.
- Removed: `/keel-setup`, `/keel-advice`, `/keel-teach`, `/keel-carve`, `/keel-carve-status`, `/keel-wt`, `/keel-workstream`, `/workitem`, `/wt`, `/advise`, `/advice` and `/carve-status`. Ask for these in your own words. Agents still have the tools.

**Continuing work**

- `/keel-resume the face recognition feature` finds a goal by name. If several match, it shows them.
- Keel saves your request in your own words and puts it in every ticket. A new agent no longer works from another agent's summary.
- After a restart, a new agent can carry on in the same checkout.
- Local-only tickets can build on each other. Before, a dependent local ticket waited forever.
- Merging one local ticket no longer strands the others, and a ticket may improve a file its parent finished. Finished work stays finished after you merge it and delete its checkout and branch.
- Several workstreams can finish in the same repository, and no two tickets share a checkout.
- A stopped ticket or failed launch can be started again. An upgrade no longer blocks finished work.
- A lock left by a crashed process clears itself.

**Less to read**

- The guidance is about 10% shorter in total, and most of it now loads only when needed. Tickets state each fact once.
- The skill advisor is gone. In trials on a hard job, agents never loaded a skill it suggested, and did as well without it. Copilot still lists your installed skills.

**Fixes**

- Staged content that nobody tested no longer counts as complete.
- A merge must contain the verified work. Unrelated commits were accepted. If someone edited the tested files while merging, they are tested again first.
- Verification requires a branch built on the target it names.
- Files hidden with `skip-worktree` or `assume-unchanged` are included in ownership checks.
- Changing the files of a verified ticket is refused.
- Recovery applies the same first-checkout rules as a normal start. One rejected checkout no longer blocks the others.
- Parking on something that is not a ticket is refused instead of getting stuck.
- `init-ado` and tracker setup no longer overwrite your existing guide.
- The evaluation script no longer gives credit for refusing work for the wrong reason.

**Upgrading:** saved workstreams keep working. Local results recorded by older versions need one fresh check. `scripts/scorecard.mjs` compares two versions of Keel on the same jobs.

## 0.6.0

- Rebuild a workstream from saved decisions, live evidence and an automatically generated `RESUME.md`. Use `/keel-workstream audit` to distinguish waiting from completion.
- Keep uncertain deliveries reserved. Recover matching workers without launching duplicates and park blocked tasks while unrelated work continues.
- Choose parallelism, retries and uncontested file amendments by need. Old numeric defaults no longer impose ceilings. Explicit limits, permissions and ownership still apply.
- Support opt-in App wakes with schedule ownership checks. Unattended work may open PRs but never automatically merges them.

## 0.5.0

- Check the repository, pinned tree and required inputs before a worker starts. Explicitly distinguish new projects from missing source files.
- Allow a worker to claim up to three extra uncontested paths with a reason. Require new evidence or a changed hypothesis for each of at most two retries.
- Track attempt versions, delivery state and branch changes. Reconcile uncertain launches before retrying.
- Keep reviewed local results separate from PR verification. Recheck the scoped source and evidence file after changes. Give each ticket one evidence owner.

## 0.4.0

- Start with `/keel-help` or `/keel-setup`. Review optional companions and save personal defaults for new workstreams.
- Use `/keel-grill`, `/keel-advice`, `/keel-teach`, `/keel-resume`, `/keel-workstream`, `/keel-wt`, `/keel-carve` and `/keel-carve-status`. Existing entry points still work.
- Choose methods based on available skills. Keep user-only commands manual and leave routine tasks in normal chat.
- Reuse a Learn chat in the App or teach inline in a child session or CLI.

## 0.3.0

- Add deterministic file-ownership fencing (`extensions/keel/lib/fencing.mjs`): paired segment-automaton glob intersection across parallel slices (including test paths), strict path normalization, and `git diff --name-only -z --no-renames` committed-diff audits catching renames, deletions, and undeclared tests.
- Add revision-guarded slice state machine and deterministic frontier scheduler (`extensions/keel/lib/state-machine.mjs`, `extensions/keel/lib/frontier.mjs`): separate implementation, PR, and SHA-bound verification states; stale verdict demotion on target/base/head drift; single-parent published verified stacking; multi-parent all-merged join waits; bounded concurrency (`maxConcurrentWorkers`, default `2`); and `exclusiveResources[]` scheduling.
- Add read-only Git observation and crash-recovery classification (`extensions/keel/lib/reconcile.mjs`) plus `/workitem reconcile` and `keel_workstream` `claim`, `release`, and `reconcile` actions (report-only by default, revision-checked `apply: true`).
- Serialize all workstream and slice mutations under the shared common-Git-dir lock with PID/owner-aware lock safety, idempotent claim replay (`acquired: true | false`), and backward-compatible v2 fixture reads without disk rewrite (`extensions/keel/lib/store.mjs`).
- Add capability-aware workflow profiles (`quick`, `standard`, `full`, `explore`, `learn`) with opt-in Learn (`extensions/keel/lib/profiles.mjs`), uniform App/CLI delivery completion contracts, non-`main` `baseBranch` ADO retargeting in `forge.mjs` and `execute-and-ship.md`, and updated v0.3.0 Skill Flow Atlas visualization (`extensions/keel/lib/atlas-data.mjs`).
- Add `GLOSSARY.md`, `docs/adr/0001..0004`, `docs/plans/v0.3.0-deterministic-workflow-core.md`, and 50 new tests including a full multi-process Git lifecycle simulation suite (`tests/v3-*.test.mjs`, 63 tests total).

## 0.2.4

- Add `/advice` as an alias for `/advise` and route both commands through `session.send` so Stage 3 skill and PR-strategy advice appears directly in Copilot App and Copilot CLI chat, including before `.git/keel` has an open workstream.
- Add `--print` (`-p`) to `/advise` and `/advice` for 0-token deterministic advisor output via `session.log`.
- Wrap every `skills/*/SKILL.md` frontmatter `description` in double quotes so YAML colons parse cleanly and `/keel` loads reliably.
- Enforce double-quoted skill descriptions and 1-to-1 `extension.json` command handler bindings in `tests/validate.mjs`.

## 0.2.3

- Resolve existing path ancestors with `realpathSync.native` in `canonicalComparePath` so Windows 8.3 short paths, junctions, and symlinks match.
- Add a regression test for `canonicalComparePath` on directory junctions and symlinks when child directories do not exist yet.

## 0.2.2

- Read active workstream context automatically in `keel_advise_skills` and `/advise` when `description` is omitted.
- Add unit tests for workstream-backed `/advise` synthesis.
- Add cross-platform CI on `windows-latest` and `ubuntu-latest`, tag-verified GitHub Release automation, and workflow validation checks in `tests/validate.mjs`.

## 0.2.1

- Shorten always-loaded skill descriptions to 32 words or fewer and front-load trigger branches.
- Deduplicate `/grill-docs` and dual-launch child-session steps into single sources of truth.
- Remove `extension.json` schema parameter names from skill prose and enforce that check in `tests/validate.mjs`.
- Add explicit `Done when:` completion criteria to all procedural skill stages and steps.

## 0.2.0

- Add `/keel` orchestrator with GitHub (`#142`) and Azure DevOps (`AB#1234`) intake, parallel `Learn` and per-ticket `Autopilot` child sessions, and sibling worktree management (`/wt`).
- Add `/grill-docs` with an `auto` frontier subagent panel and a taste-only human gate.
- Add `/carve` spike splitter with a 100%-accounted hunk ledger (`slice`, `rewrite`, `drop`) and `stack-top` drift auditing.
- Add `/teach-me`, the `keel-learn` canvas, and the `skill-flow-atlas` canvas.
- Add `keel_advise_skills` (`/advise`) for `pstack` and `mattpocock-skills` routing and PR strategy selection.
- Add dormant `extensions/keel/extension.json` sidecar (`schemaVersion: 1`, `initialization: "module"`) for zero-process startup overhead.
