export const PLUGINS = {
    keel: {
        id: "keel",
        label: "Keel v0.4",
        subtitle: "Start with /keel-help. Choose a workflow, check companions and resume saved work.",
        badge: "KEEL",
        tone: "teal",
    },
    mattpocock: {
        id: "mattpocock",
        label: "Matt Pocock Skills",
        subtitle: "Grilling, GLOSSARY.md/ADRs, seam TDD, active-recall teach & 2-axis review",
        badge: "MATT",
        tone: "amber",
    },
    pstack: {
        id: "pstack",
        label: "pstack",
        subtitle: "how/why/blast-radius, multi-model architect/arena/interrogate & thermos",
        badge: "PSTACK",
        tone: "purple",
    },
    porthole: {
        id: "porthole",
        label: "Porthole",
        subtitle: "Optional session-bound VS Code walkthroughs, annotations, diffs & LSP problems",
        badge: "PORTHOLE",
        tone: "blue",
    },
    app: {
        id: "app",
        label: "Copilot App / CLI",
        subtitle: "Capability-driven dispatch: App worktree sessions, CLI /keel-wt + task, or manual packet",
        badge: "HOST",
        tone: "green",
    },
};

export const SCENARIOS = {
    all: {
        id: "all",
        label: "Full v0.4 Deterministic Flow",
        summary:
            "Complete v0.4.0 workflow across GitHub & Azure DevOps: capability profiles, glob-aware fences, atomic claims (cap 2), non-mutating reconcile, SHA-bound verdicts & configured-base PR stacks.",
        steps: [],
    },
    "auto-tickets": {
        id: "auto-tickets",
        label: "1. Standard -> Atomic Claim & Verify",
        summary:
            "Default v0.4 flow (profile: standard, learn: false): auto-grill -> taste gate -> disjoint glob fences incl. tests -> atomic claim (cap 2, exclusiveResources[], acquired: true) -> App/CLI worker -> reconcile -> fence+SHA audit -> PR stack.",
        steps: [
            "keel-entry",
            "grill-docs-auto",
            "taste-gate",
            "skill-advisor-spec",
            "spec-tickets-out",
            "strat-tracer",
            "atomic-claim",
            "ticket-sessions",
            "tdd-matt",
            "reconcile-gate",
            "tdd-pstack",
            "review-gates",
            "ship-pr",
            "ship-stack",
        ],
    },
    "spike-and-carve": {
        id: "spike-and-carve",
        label: "2. Spike -> /keel-carve + Opt-In Learn",
        summary:
            "High cross-layer uncertainty: auto-grill -> unmerged spike off configured baseBranch -> /keel-carve 100% hunk ledger -> atomic claim per slice (opt-in learn: true child or inline) -> committed fence diff & stack-top drift audit -> verified stack.",
        steps: [
            "keel-entry",
            "grill-docs-auto",
            "taste-gate",
            "spec-tickets-out",
            "strat-spike-carve",
            "companion-teach",
            "spike-build",
            "carve-skill",
            "atomic-claim",
            "ticket-sessions",
            "tdd-pstack",
            "review-gates",
            "ship-pr",
            "ship-stack",
        ],
    },
    "quick-bug": {
        id: "quick-bug",
        label: "3. Quick Bug Fix (profile: quick)",
        summary:
            "Small regression loop (profile: quick): red repro -> explicit fence incl. test -> atomic claim (acquired: true) -> pstack:tdd -> committed fence audit + SHA verdict -> 1 PR off configured baseBranch.",
        steps: [
            "keel-entry",
            "diagnose-bug",
            "spec-tickets-out",
            "strat-single",
            "atomic-claim",
            "ticket-sessions",
            "tdd-matt",
            "tdd-pstack",
            "review-gates",
            "ship-pr",
        ],
    },
    "ado-work": {
        id: "ado-work",
        label: "4. ADO / CLI Fallback & Reconcile",
        summary:
            "Recover an interrupted Azure DevOps slice. Run /keel-workstream reconcile before retrying. Use a CLI task when App sessions are unavailable. Retarget stacked PRs to the configured baseBranch.",
        steps: [
            "repo-setup",
            "keel-entry",
            "grill-docs-auto",
            "taste-gate",
            "skill-advisor-spec",
            "spec-tickets-out",
            "strat-tracer",
            "atomic-claim",
            "ticket-sessions",
            "reconcile-gate",
            "tdd-pstack",
            "review-gates",
            "ship-pr",
            "ship-stack",
        ],
    },
};

export const PIPELINE_LANES = [
    { col: 0, title: "0. Setup & Intake", subtitle: "GitHub, ADO & Host" },
    { col: 1, title: "1. Grill & Ground", subtitle: "Auto panel & taste gate" },
    { col: 2, title: "2. Policy & Fences", subtitle: "Profiles, globs & DAG" },
    { col: 3, title: "3. Strategy & Joins", subtitle: "Verified stack vs join" },
    { col: 4, title: "4. Claim & Reserve", subtitle: "Cap 2, resources, Learn" },
    { col: 5, title: "5. Run, Reconcile & Audit", subtitle: "App/CLI, fence & SHA" },
    { col: 6, title: "6. Verify & Ship", subtitle: "Drift gate, PRs & retro" },
];

export const NODES = [
    {
        id: "repo-setup",
        col: 0,
        row: 0.25,
        plugin: "keel",
        invocation: "On request. Use --print to inspect without a model turn.",
        command: "/keel-help  |  /keel-setup  |  /keel-workstream doctor",
        title: "Start here: /keel-setup",
        short: "See optional plugins and set defaults for future workstreams",
        whatItDoes:
            "Check which companions are installed before choosing any changes. Keep Keel alone or approve the ones you want. Example: /keel-setup defaults standard 2 off.",
        whenToUse: "Once per repo on a home or work machine.",
        whenToSkip: "Already configured repos.",
        artifacts: ["Companion report", "Optional personal defaults"],
        gotchas:
            "Host dispatch follows actual runtime capabilities (App sessions vs. CLI worktrees + task vs. manual), never forge identity. `extension.json` stays dormant until invoked.",
    },
    {
        id: "keel-entry",
        col: 0,
        row: 1.55,
        plugin: "keel",
        invocation: "User + Model skill (`/keel`)",
        command: "/keel AB#1234   |   /keel #142   |   /keel-workstream status",
        title: "/keel — Deterministic Orchestrator",
        short: "Opens workstream on configured baseBranch with profile & cap-2 policy",
        whatItDoes:
            "Opens or resumes a durable workstream in `<git-common-dir>/keel/`, records the configured `baseBranch`, fetches GitHub Issue or ADO Work Item metadata, and drives policy-checked planning, atomic claims, non-mutating reconciliation, and verified delivery.",
        whenToUse: "Default entry point for any feature, refactor, spike, exploration, or regression fix.",
        whenToSkip: "Trivial 1-line typo edits.",
        artifacts: ["<git-common-dir>/keel/workstreams/<slug>/workstream.json & BRIEF.md"],
        gotchas:
            "Defaults to `profile: 'standard'`, `learn: false`, and `maxConcurrentWorkers: 2`. Supports `AB#1234` and ADO work-item URLs natively.",
    },
    {
        id: "wayfinder-triage",
        col: 0,
        row: 2.85,
        plugin: "mattpocock",
        invocation: "User-only slash commands",
        command: "/mattpocock-skills:wayfinder  |  /mattpocock-skills:triage",
        title: "Multi-Week Fog (/wayfinder)",
        short: "Shared issue-tracker map of decision tickets when scope spans weeks",
        whatItDoes:
            "Charts an issue-tracker map of HITL/AFK decision tickets before spec creation when an initiative is too large and foggy for a single workstream.",
        whenToUse: "Sprawling multi-week greenfield architectures.",
        whenToSkip: "Normal features and multi-PR tasks (`/keel-grill auto` + `/keel` is faster).",
        artifacts: ["Parent `wayfinder:map` issue + child decision tickets"],
        gotchas: "`disable-model-invocation: true` — invoke directly as a slash command.",
    },

    {
        id: "grill-docs-auto",
        col: 1,
        row: 0.25,
        plugin: "keel",
        invocation: "User + Model skill (`/keel-grill auto`)",
        command: "/keel-grill auto <goal>",
        title: "/keel-grill auto (Frontier Panel)",
        short: "Resolves technical Qs via frontier subagents; explore profile stops here",
        whatItDoes:
            "Enumerates the design decision tree, dispatches a multi-vendor frontier subagent panel (`how`, `why`, `blast-radius`, `research`) to prove technical/architectural answers autonomously, and updates `GLOSSARY.md` + `docs/adr/`.",
        whenToUse: "Default for low-HITL technical grounding, or as the terminal phase for `profile: 'explore'`.",
        whenToSkip: "Use interactive `/keel-grill` (without `auto`) if you want back-and-forth Socratic Q&A.",
        artifacts: ["GLOSSARY.md", "docs/adr/NNNN-*.md", "Verified Fxx facts & Dxx technical decisions"],
        gotchas:
            "Under `profile: 'explore'`, the workstream ends cleanly with recorded findings and zero production worker dispatch.",
    },
    {
        id: "taste-gate",
        col: 1,
        row: 1.55,
        plugin: "mattpocock",
        invocation: "Single consolidated `ask_user` round",
        command: "grilling  +  domain-modeling  (final taste-only pass)",
        title: "Human Taste Gate (End of Grill)",
        short: "Surfaces ONLY the 1-4 genuine product/UX/taste calls with defaults",
        whatItDoes:
            "Presents only the questions no codebase trace or benchmark can answer (UX behavior, scope cutoffs, domain naming) with the frontier panel's recommended defaults so you confirm in seconds.",
        whenToUse: "Right after `/keel-grill auto` finishes autonomous technical resolution.",
        whenToSkip: "Pure bug fixes or refactors with zero product ambiguity.",
        artifacts: ["Settled product `Dxx` decisions — unlocks PR strategy & ticket locking"],
        gotchas: "`keel_workstream` blocks locking non-spike PR plans while any `product` question remains open.",
    },
    {
        id: "diagnose-bug",
        col: 1,
        row: 2.85,
        plugin: "mattpocock",
        invocation: "Model + User skill (`profile: 'quick'`)",
        command: "diagnosing-bugs  ->  pstack:tdd",
        title: "Diagnosing Bugs (Quick Red Loop)",
        short: "Locks one deterministic failing repro command before claiming a fix",
        whatItDoes:
            "Refuses to theorize until a single fast command reproduces the bug reliably, isolating the root cause before creating an explicitly fenced regression ticket under `profile: 'quick'`.",
        whenToUse: "Bugs, regressions, crashes, and flaky tests.",
        whenToSkip: "New features.",
        artifacts: ["Deterministic red repro command -> becomes ticket `exitPredicate`"],
        gotchas:
            "`profile: 'quick'` trims ceremony for small regressions, but never bypasses explicit file fences, atomic claims, SHA-bound evidence, or required review.",
    },

    {
        id: "skill-advisor-spec",
        col: 2,
        row: 0.25,
        plugin: "keel",
        invocation: "Ask before committing to a workflow",
        command: "/keel-advice Add saved searches",
        title: "Choose a method",
        short: "Compare available skills and see why others were skipped",
        whatItDoes:
            "Evaluates risk signals and resolves `{gates, workerMode, teachMode, unavailable}` from actual host capabilities: `quick` (small regression), `standard` (default review), `full` (extended risk gates), `explore` (findings only, no dispatch), and `learn` (standard + opt-in teaching). Explicit `learn: true` also opts in on other profiles.",
        whenToUse: "Automatically during `/keel` planning, or anytime via `/keel-advice` / `/advice`.",
        whenToSkip: "Never skip before locking a multi-ticket plan.",
        artifacts: ["Resolved profile policy (`workerMode`, `teachMode`, `gates`) + `recommendedSkills[]`"],
        gotchas:
            "Every delivery requires file fences, atomic claims, SHA-bound verdicts and review. Use App sessions or CLI worktrees with task workers. If neither is available, hand off a manual packet.",
    },
    {
        id: "spec-tickets-out",
        col: 2,
        row: 1.55,
        plugin: "mattpocock",
        invocation: "Keel DAG (`set_strategy`) + optional `/to-spec` / `/to-tickets`",
        command: "keel_workstream(set_strategy, slices, maxConcurrentWorkers: 2, profile, learn)",
        title: "Glob-Aware Fences, DAG & Resources",
        short: "Disjoint files+ownedGlobs (incl. tests), code dependsOn & exclusiveResources[]",
        whatItDoes:
            "Locks the acyclic code-dependency DAG in `keel_workstream`. Unions literal `files` and `ownedGlobs` including test paths (no test exemption), runs pairwise glob intersection to reject overlapping parallel fences (e.g. `src/**` vs `src/*.js`, Windows separator aliases, shared tests), and records `exclusiveResources[]` plus `maxConcurrentWorkers` (default `2`).",
        whenToUse: "Every production build before claiming workers.",
        whenToSkip: "Read-only `explore` runs that stop at recorded findings.",
        artifacts: ["Validated slice DAG + explicit file fences + `exclusiveResources[]` + `frontier`"],
        gotchas:
            "No fence means no automatic claim. Keep ordering-only preferences in plan order or `exclusiveResources[]`, not `dependsOn` code edges.",
    },
    {
        id: "architect-arena",
        col: 2,
        row: 2.85,
        plugin: "pstack",
        invocation: "Model + User skills",
        command: "codebase-design  +  architect (-> arena)  +  interrogate",
        title: "Multi-Model Architect & Interrogate",
        short: "Races >=2 competing module designs & red-teams contested specs",
        whatItDoes:
            "Triggered when `keel_advise_skills` detects cross-cutting boundaries, concurrency, or security: sketches deep interfaces (`codebase-design` + `architect`/`arena`) and tries to break them (`interrogate`).",
        whenToUse: "Non-trivial module boundaries, state machines, concurrency, and security/auth specs.",
        whenToSkip: "Routine CRUD slices inside existing clean seams.",
        artifacts: ["Agreed module test seams (`agreedSeams`) + synthesized interface contract"],
        gotchas: "Run before locking ticket fences so every worker codes against one contract.",
    },

    {
        id: "strat-single",
        col: 3,
        row: 0.15,
        plugin: "keel",
        invocation: "Strategy 1",
        command: "strategy: 'single-surgical'",
        title: "1. Single Surgical PR",
        short: "1 claimed worker off configured baseBranch -> 1 tight PR (<=300 LOC)",
        whatItDoes:
            "Claims one worker off the workstream's configured `baseBranch` (App child session or CLI `/keel-wt` + `task`), proves the exit predicate inside its explicit fence, and opens one cohesive PR.",
        whenToUse: "Bug fixes (`profile: 'quick'`) and small focused features.",
        whenToSkip: "Multi-concern >400 LOC changes.",
        artifacts: ["1 claimed attempt -> 1 verified PR targeting configured `baseBranch`"],
        gotchas: "Fastest path when seams are already clean; still requires explicit fence and SHA-bound verification.",
    },
    {
        id: "strat-spike-carve",
        col: 3,
        row: 1.15,
        plugin: "keel",
        invocation: "Strategy 2",
        command: "strategy: 'spike-then-carve'",
        title: "2. Big Prototype PR -> /keel-carve",
        short: "1 unmerged Spike off configured baseBranch -> /keel-carve into claimed slices",
        whatItDoes:
            "Proves cross-layer integration in 1 throwaway Spike branch/Draft PR off configured `baseBranch`, harvests proven facts, then runs `/keel-carve` to split 100% of hunks into clean claimed slice workers.",
        whenToUse: "High cross-layer uncertainty (DB + API + UI + auth/perf).",
        whenToSkip: "Known architecture where vertical tracer or parallel-integration slices are already clear.",
        artifacts: ["Pinned `refs/keel/spikes/<slug>` + `carve-plan.json`"],
        gotchas: "Works on both GitHub PRs and Azure DevOps branches/PRs; never merge the spike directly.",
    },
    {
        id: "strat-tracer",
        col: 3,
        row: 2.15,
        plugin: "keel",
        invocation: "Strategies 3 & 4 (Stack vs Join)",
        command: "prefactor-then-feature  |  tracer-slices",
        title: "3 & 4. Verified Stack vs All-Merged Join",
        short: "1 published verified parent stacks; 2+ parents wait for all-merged confirmed join",
        whatItDoes:
            "Start on the configured `baseBranch` without dependencies. With exactly one parent, stack on its published, freshly verified tip until it merges. With multiple parents, wait even if only one remains unmerged. Confirm every `landedSha` on the refreshed base before the join.",
        whenToUse: "Sequential prefactors, vertical tracer stacks, or diamond DAGs with multi-parent joins.",
        whenToSkip: "50+ file breaking signature renames (use Strategy 5).",
        artifacts: ["Verified parent-tip pins or confirmed `landedSha` join ancestry"],
        gotchas:
            "Never use a merge-base as integration for 2+ parents, and never stack on an unverified or open-only parent! Unknown landing evidence blocks for confirmation.",
    },
    {
        id: "strat-emc",
        col: 3,
        row: 3.15,
        plugin: "keel",
        invocation: "Strategies 5 & 6",
        command: "expand-migrate-contract  |  parallel-integration",
        title: "5 & 6. Parallel & Expand-Migrate",
        short: "Disjoint parallel batches capped by maxConcurrentWorkers & exclusiveResources[]",
        whatItDoes:
            "Runs disjoint parallel slices off configured `baseBranch` under `maxConcurrentWorkers` (default `2`) and `exclusiveResources[]` exclusions, then gates contract or joint-QA joins on confirmed all-merged `landedSha` ancestry.",
        whenToUse: "Repo-wide migrations (`expand-migrate-contract`) or independently tested subsystem modules (`parallel-integration`).",
        whenToSkip: "Localized 2-3 file changes.",
        artifacts: ["Disjoint parallel workers + confirmed all-merged join before contract/QA"],
        gotchas: "Delete legacy shims only in the final Contract slice after all migrate parents are confirmed merged.",
    },

    {
        id: "companion-teach",
        col: 4,
        row: 0.15,
        plugin: "keel",
        invocation: "Opt-In Learn (`/keel-teach`, `profile: 'learn'`, `learn: true`, or `/keel:teach-me`)",
        command: "/keel-teach [question]  |  learn: true  ->  1 App Learn child  |  inline elsewhere",
        title: "Opt-In Learn (/keel-teach)",
        short: "Disabled by default (learn: false); 1 App Learn child or inline elsewhere",
        whatItDoes:
            "Optional conversational teaching activated only on `/keel-teach`, `/keel:teach-me`, `profile: 'learn'`, or `learn: true`. An App orchestrator opens or reuses one interactive Learn child (`coordinate_with_creator: false`) via the workstream's recorded Learn session ID; child sessions, standalone chats, and CLI teach inline without spawning grandchildren. Keeps the repo read-only and leaves `keel-learn` Canvas and Porthole optional.",
        whenToUse: "When you want conversational architecture/domain explanations alongside or after a build.",
        whenToSkip: "Default `quick`, `standard`, `full`, and `explore` runs (`learn: false`).",
        artifacts: ["Recorded `learnSessionId` or inline chat answer + optional `keel-learn` diagram"],
        gotchas:
            "Discussion stays in the Learn chat unless you explicitly ask to send a proposal back. Workstream completion never requires a live Learn session.",
    },
    {
        id: "spike-build",
        col: 4,
        row: 1.15,
        plugin: "keel",
        invocation: "Spike Worker Session",
        command: "packetTarget: 'spike'  ->  record_spike",
        title: "Autonomous Spike Session",
        short: "Proves cross-layer hypotheses fast in an isolated spike worktree/PR",
        whatItDoes:
            "Runs one isolated spike worker off configured `baseBranch` to wire the end-to-end prototype, run CI/probes, and record proven `Fxx` facts + `headSha` back to the coordinator.",
        whenToUse: "Phase A of `spike-then-carve`.",
        whenToSkip: "Non-spike strategies.",
        artifacts: ["Unmerged `spike/<slug>` branch / Draft PR + recorded `headSha`"],
        gotchas: "Never merge the spike directly; feed its `headSha` into `/keel-carve`.",
    },
    {
        id: "carve-skill",
        col: 4,
        row: 2.15,
        plugin: "keel",
        invocation: "User + Model skill (`/keel-carve`)",
        command: "/keel-carve <pr-or-branch>   |   /keel-carve-status",
        title: "/keel-carve — Hunk-Ledger Splitter",
        short: "Splits Spike PR into 100%-accounted slices -> feeds atomic claim queue",
        whatItDoes:
            "Snapshots `refs/keel/spikes/<slug>` against configured `baseBranch`, inventories `H001..Hnnn`, enforces 100% hunk disposition (`slice`, `splitNote`, `rewrite`, `drop`), and hands fenced slices to the atomic claim scheduler.",
        whenToUse: "After `spike-build`, or anytime an existing PR/branch grew too big.",
        whenToSkip: "Greenfield tracer or parallel-integration slices.",
        artifacts: ["`carve-inventory.json` & `carve-plan.json`"],
        gotchas: "Independent of committed file-fence auditing; both must pass on carved slices. Supports GitHub and ADO.",
    },
    {
        id: "atomic-claim",
        col: 4,
        row: 3.15,
        plugin: "keel",
        invocation: "`keel_workstream(action: 'claim' | 'release')` under `workstream.lock`",
        command: "claim(sliceId, attemptId, expectedRevision)  ->  acquired: true | false",
        title: "Atomic Claim, Slots & Resources",
        short: "Cap default 2 + exclusiveResources[]; ONLY acquired: true authorizes spawn",
        whatItDoes:
            "Serializes reservations under `<git-common-dir>/keel/.../workstream.lock` with optimistic `expectedRevision` and `attemptId`. Recomputes frontier under lock, enforces `maxConcurrentWorkers` (default `2`) and `exclusiveResources[]` (skipping busy candidates without starving disjoint ones), and pins the live target SHA.",
        whenToUse: "Mandatory gate before spawning every production worker; `release` only after confirmed worker stop.",
        whenToSkip: "Never skip for production slices.",
        artifacts: ["Committed `revision + 1` slice record with `attempt { id, baseBranch, baseSha, claimedAt }`"],
        gotchas:
            "A repeated identical claim returns `acquired: false` (no duplicate spawn). Release capacity only on confirmed stop — never on PR creation. On uncertain spawn, run `/keel-workstream reconcile` before retrying.",
    },

    {
        id: "ticket-sessions",
        col: 5,
        row: 0.15,
        plugin: "app",
        invocation: "App `create_session(mode:'autopilot')` | CLI `/keel-wt` + `task` | Manual packet",
        command: "keel_workstream(action: 'packet', packetTarget: 'ticket', sliceId)",
        title: "Worker Dispatch (App / CLI / Manual)",
        short: "Capability-driven worker spawn after acquired: true (2-fix-round ceiling)",
        whatItDoes:
            "Dispatches one isolated worker per `acquired: true` claim using actual host capabilities: Copilot App worktree child session (`mode: 'autopilot'`, `notify_on_idle: 'once'`), CLI sibling worktree (`<repo>.worktrees\\<slug>`) + `task` agent, or a self-contained manual packet when neither host mechanism is available.",
        whenToUse: "Immediately after `claim` returns `acquired: true`.",
        whenToSkip: "When `acquired: false`, or on `profile: 'explore'`.",
        artifacts: ["Attached `childSessionId` / `worktreePath` / `branch` on the active `attemptId`"],
        gotchas:
            "Give one evidence owner the outcome, invariants, fence, checks and stop condition. Methods are suggestions. Request extra paths before editing, including tests. Wait for one handoff unless blocked, a decision is needed or evidence changes.",
    },
    {
        id: "tdd-matt",
        col: 5,
        row: 1.15,
        plugin: "mattpocock",
        invocation: "Qualified skill inside claimed worker",
        command: "mattpocock-skills:tdd  (seams)  |  pstack:tdd  (regressions)",
        title: "Seam & Regression TDD Inside Fence",
        short: "mattpocock-skills:tdd for features; pstack:tdd for bug repros (incl. test paths)",
        whatItDoes:
            "Inside the claimed worker, drives Red-Green-Refactor at the module's public seam (`mattpocock-skills:tdd`) or locks a minimal bug regression test (`pstack:tdd`), keeping every source and test edit strictly inside the declared fence.",
        whenToUse: "Every code-writing slice.",
        whenToSkip: "Pure mechanical file moves.",
        artifacts: ["Behavior/regression tests inside declared fence + clean working tree"],
        gotchas:
            "Always qualify `mattpocock-skills:tdd` vs `pstack:tdd`. Undeclared test paths fail the committed diff fence audit!",
    },
    {
        id: "reconcile-gate",
        col: 5,
        row: 2.15,
        plugin: "keel",
        invocation: "Non-mutating `/keel-workstream reconcile` (default `apply: false`)",
        command: "/keel-workstream reconcile [slug]  |  /keel-resume [slug]",
        title: "Non-Mutating /keel-workstream reconcile",
        short: "Read-only Git + PR/session check before retry, release, or guarded apply",
        whatItDoes:
            "Observes local Git refs, worktrees, dirty status, and optional coordinator PR/session facts without fetching, checking out, spawning, resetting, or writing JSON (`apply: false` default). Produces deterministic findings for claim-without-session, missing/detached/dirty trees, SHA drift, idle-without-PR, and orphan candidates.",
        whenToUse: "After any uncertain spawn, coordinator restart, or ref movement — always before retrying or releasing.",
        whenToSkip: "Normal green single-pass runs with no drift or interruption.",
        artifacts: ["Deterministic `{ workstream, findings[] }` report with `nextAction` per slice"],
        gotchas:
            "Absent App/forge evidence is `unknown`, never proof of inactivity or merge. Explicit `apply: true` only runs guarded updates for unique attempt matches and demotions.",
    },
    {
        id: "tdd-pstack",
        col: 5,
        row: 3.15,
        plugin: "pstack",
        invocation: "Pre-PR Fence Audit, Review & SHA Verdict",
        command: "git diff --name-only -z --no-renames baseSha...headSha --  ->  deslop -> code-review",
        title: "Fence Diff Audit, Review & SHA Verdict",
        short: "Audits committed diff against fence, runs 2-axis review, records SHA-bound verdict",
        whatItDoes:
            "Requires a clean worker tree, audits the committed `baseSha...headSha` diff (counting additions, deletions, and both sides of moves) against the explicit fence including tests (`fenceClean`), runs `exitPredicate`, strips slop (`deslop` + `no-comments`), runs 2-axis `code-review` (plus selective `thermos`), and records `baseSha` + `headSha` + `verifiedTargetBranch`.",
        whenToUse: "Every production worker before opening or merging a PR.",
        whenToSkip: "For explicit no-push work, use `complete_local` with passing checks, review and a receipt. Scoped drift invalidates local proof. It never unlocks Git dependencies.",
        artifacts: ["Independent `implementation` / `pr` / `verification` axes + SHA-bound `checks`"],
        gotchas:
            "Start with a focused reproduction and smoke check. Keep required checks. Allow at most two retries per slice with new evidence or a different hypothesis. An open PR is not a verdict.",
    },

    {
        id: "review-gates",
        col: 6,
        row: 0.15,
        plugin: "keel",
        invocation: "Verdict Freshness, Drift & Carve Audit Gate",
        command: "keel_workstream(frontier)  |  keel_carve(audit: 'stack-top')  |  /vsreview",
        title: "Verdict Freshness & Drift Gate",
        short: "Invalidates stale SHA verdicts on any base/head drift & audits carved stack-top",
        whatItDoes:
            "Tracks `implementation` (`planned`/`in_progress`/`blocked`/`done`), `pr` (`none`/`open`/`merged`), and `verification` (`pending`/`passed`/`failed`/`stale`) independently. Any base or head SHA change without full replacement evidence marks `verification: 'stale'`, preserves historical verified OIDs, and blocks descendants. On carved stacks, also diffs `spikeSha..stackTop` for zero `unaccountedDrift`.",
        whenToUse: "Before unlocking dependents, opening/updating PRs, or closing out a carved stack.",
        whenToSkip: "Never skip freshness checks for production delivery.",
        artifacts: ["Fresh SHA verdict or `verification: 'stale'` demotion + clean residual carve report"],
        gotchas:
            "A stale open PR must never unlock descendants or count as done. Reverify both `baseSha` and `headSha` to restore freshness.",
    },
    {
        id: "ship-pr",
        col: 6,
        row: 1.15,
        plugin: "mattpocock",
        invocation: "PR Body & Forge Creation",
        command: "pr + technical-writing + unslop  ->  gh pr / az repos pr --target-branch <base>",
        title: "Open PR (GitHub or ADO baseBranch)",
        short: "Opens forge-native PR targeting parent or configured baseBranch (never literal main)",
        whatItDoes:
            "Crafts a concise PR description (`pr` + `technical-writing` + `unslop`) and opens the PR via Copilot App / `gh pr create` (GitHub) or `az repos pr create --target-branch <parent-or-baseBranch> --work-items <id>` (Azure DevOps). Records PR URL independently of verification state.",
        whenToUse: "For every completed production slice.",
        whenToSkip: "Local-only spikes or `profile: 'explore'` runs.",
        artifacts: ["Open PR URL + `pr: 'open'` recorded on slice"],
        gotchas:
            "PR opening does not imply verification, and verified work may open a PR afterward. Never hardcode `main` when the workstream's configured `baseBranch` differs.",
    },
    {
        id: "ship-stack",
        col: 6,
        row: 2.15,
        plugin: "app",
        invocation: "Stack Linking, Parent-Merge Retarget & Confirmed Merge",
        command: "pr-stack (GitHub)  |  az repos pr update --target-branch <baseBranch> (ADO)",
        title: "Retarget, Restack & Confirmed Landing",
        short: "On parent merge: retarget, restack & reverify against configured baseBranch",
        whatItDoes:
            "Links dependent PRs into a GitHub Stack (`pr-stack`) or chained ADO PRs. When a parent merges, records its confirmed `landedSha`, requires children to retarget, restack, and reverify against the refreshed configured `baseBranch` on either forge, and unlocks multi-parent joins only when all parents are confirmed merged.",
        whenToUse: "All stacked PRs and multi-parent joins.",
        whenToSkip: "Single surgical PRs with no dependents.",
        artifacts: ["Confirmed `landedSha` per merged parent + freshly reverified child PRs"],
        gotchas:
            "Merge requires fresh checks and confirmed landing (`merged` is terminal). Completion requires current verified open PRs or confirmed merges, not a live Learn session.",
    },
    {
        id: "retro-correct",
        col: 6,
        row: 3.15,
        plugin: "mattpocock",
        invocation: "Post-Ship Environment Hardening",
        command: "/mattpocock-skills:retro   |   correct",
        title: "Retro & Structural Checks",
        short: "Encode lessons into lints, validate.mjs, or CODING_STANDARDS.md",
        whatItDoes:
            "Turns any agent friction from the run into deterministic checks (`correct`) or review rules (`/retro`) so the next batch runs cleaner.",
        whenToUse: "Whenever a worker hit a repo trap or needed manual recovery.",
        whenToSkip: "Zero-friction runs.",
        artifacts: ["Updated linter/tests or `CODING_STANDARDS.md`"],
        gotchas: "Prefer deterministic checks over bloating `AGENTS.md`.",
    },
];

export const PIPELINE_EDGES = [
    { from: "repo-setup", to: "keel-entry", label: "once" },
    { from: "wayfinder-triage", to: "keel-entry", label: "scoped" },

    { from: "keel-entry", to: "grill-docs-auto", label: "feature / explore" },
    { from: "keel-entry", to: "diagnose-bug", label: "quick bug" },

    { from: "grill-docs-auto", to: "taste-gate", label: "1-4 taste Qs" },
    { from: "taste-gate", to: "skill-advisor-spec", label: "aligned" },
    { from: "taste-gate", to: "architect-arena", label: "if complex" },
    { from: "skill-advisor-spec", to: "spec-tickets-out", label: "profile & policy" },
    { from: "architect-arena", to: "spec-tickets-out", label: "seams set" },
    { from: "diagnose-bug", to: "spec-tickets-out", label: "quick fence" },

    { from: "spec-tickets-out", to: "strat-single", label: "1 PR" },
    { from: "spec-tickets-out", to: "strat-spike-carve", label: "high fog" },
    { from: "spec-tickets-out", to: "strat-tracer", label: "stack / join" },
    { from: "spec-tickets-out", to: "strat-emc", label: "parallel batch" },

    { from: "strat-spike-carve", to: "companion-teach", label: "if learn: true" },
    { from: "strat-tracer", to: "companion-teach", label: "if learn: true" },
    { from: "strat-emc", to: "companion-teach", label: "if learn: true" },

    { from: "strat-single", to: "atomic-claim", label: "claim slot" },
    { from: "strat-tracer", to: "atomic-claim", label: "verified / joined" },
    { from: "strat-emc", to: "atomic-claim", label: "cap 2 + res" },
    { from: "strat-spike-carve", to: "spike-build", label: "spike worker" },
    { from: "spike-build", to: "carve-skill", label: "harvest SHA" },
    { from: "carve-skill", to: "atomic-claim", label: "claim slices" },

    { from: "atomic-claim", to: "ticket-sessions", label: "acquired: true" },
    { from: "ticket-sessions", to: "tdd-matt", label: "inside fence" },
    { from: "tdd-matt", to: "reconcile-gate", label: "reconcile" },
    { from: "reconcile-gate", to: "tdd-pstack", label: "fence + SHA" },

    { from: "tdd-pstack", to: "review-gates", label: "fresh verdict" },
    { from: "review-gates", to: "ship-pr", label: "open PR(s)" },
    { from: "ship-pr", to: "ship-stack", label: "retarget / join" },
    { from: "ship-stack", to: "retro-correct", label: "close loop" },
];

export const CARVE_DEEP_DIVE_STEPS = [
    {
        step: 1,
        nodeId: "grill-docs-auto",
        phase: "Auto-Grill & Lock Spike Hypotheses",
        cmd: "/keel-grill auto  ->  set_strategy('spike-then-carve')",
        detail:
            "Frontier subagents answer technical codebase questions, you settle only product taste, and Keel locks the empirical hypotheses the Spike exists to prove.",
    },
    {
        step: 2,
        nodeId: "spike-build",
        phase: "Isolated Spike Worker Session",
        cmd: "packetTarget: 'spike'  ->  App child session or CLI /keel-wt + task",
        detail:
            "Builds the messy end-to-end prototype off configured `baseBranch`, runs full CI/probes, and records proven findings + `headSha` (with optional `learn: true` study if opted in).",
    },
    {
        step: 3,
        nodeId: "carve-skill",
        phase: "Pin Snapshot & Hunk Inventory (GitHub or ADO)",
        cmd: "keel_carve({ action: 'inventory', spikeRef: 'spike/...', baseRef: '<baseBranch>' })",
        detail:
            "Pins `refs/keel/spikes/<slug>` against the configured `baseBranch` and parses every changed, added, deleted, renamed, or binary file into `H001..Hnnn`.",
    },
    {
        step: 4,
        nodeId: "carve-skill",
        phase: "100% Hunk Ledger + Disjoint File Fences",
        cmd: "keel_carve({ action: 'plan', slices: [...], ledger: {...} })",
        detail:
            "Maps every hunk to `slice` (+ `splitNote` when spanning 2 PRs), `rewrite` (+ behavioral test proof), or `drop` (+ reason), and attaches explicit file fences including tests.",
    },
    {
        step: 5,
        nodeId: "atomic-claim",
        phase: "Atomic Claim -> Per-Slice Workers",
        cmd: "claim(sliceId, attemptId, expectedRevision)  ->  acquired: true  ->  App/CLI worker",
        detail:
            "Claims each ready slice under `workstream.lock` (single published verified parent or confirmed all-merged join, cap 2, `exclusiveResources[]`), then runs TDD, committed diff fence audit, carve slice audit, and 2-axis `code-review`.",
    },
    {
        step: 6,
        nodeId: "review-gates",
        phase: "Verdict Freshness, Stack-Top Drift Gate & Retarget",
        cmd: "keel_carve({ action: 'audit', mode: 'stack-top', headRef: 'HEAD' })",
        detail:
            "Confirms fresh SHA verdicts, diffs `spikeSha..stackTop` for zero `unaccountedDrift`, retargets/restacks/reverifies against configured `baseBranch` on parent merge, and closes the Spike PR.",
    },
];

export const STRATEGY_CARDS = [
    {
        id: "single-surgical",
        nodeId: "strat-single",
        name: "1. single-surgical",
        prs: "1 Claimed Worker -> 1 PR",
        trigger: "<= 1 module seam, <= ~300 logic LOC, zero cross-layer fog",
        topology: "<baseBranch> -> feat/<slug>",
        bestFor: "Bug fixes (`profile: 'quick'`), focused enhancements, localized refactors",
    },
    {
        id: "spike-then-carve",
        nodeId: "strat-spike-carve",
        name: "2. spike-then-carve",
        prs: "1 Spike -> 2-5 Claimed Slices",
        trigger: "Cross-layer uncertainty (DB + API + UI + auth/perf) where upfront slicing guesses wrong",
        topology: "<baseBranch> -> spike/<slug> (unmerged) -> /keel-carve -> S1 -> S2 -> S3",
        bestFor: "Hard integrations, novel UX/state flows, risky architectural bets",
    },
    {
        id: "prefactor-then-feature",
        nodeId: "strat-tracer",
        name: "3. prefactor-then-feature",
        prs: "2 Sequential Claimed Workers",
        trigger: "Target code is shallow/tangled; extracting a seam first makes the feature trivial",
        topology: "<baseBranch> -> 01-refactor (verified) -> 02-feature (retarget on merge)",
        bestFor: "Adding features into legacy or tightly coupled modules",
    },
    {
        id: "tracer-slices",
        nodeId: "strat-tracer",
        name: "4. tracer-slices",
        prs: "2-5 Workers (Verified Stack or Join)",
        trigger: "Clear domain model, separable vertical user-visible increments",
        topology: "1 published verified parent stacks; 2+ parents wait for all-merged <baseBranch>",
        bestFor: "Multi-part product features with settled requirements",
    },
    {
        id: "expand-migrate-contract",
        nodeId: "strat-emc",
        name: "5. expand-migrate-contract",
        prs: "1 Expand -> N Parallel (Cap 2) -> 1 Contract",
        trigger: "Breaking rename, type change, or schema migration across dozens of call sites",
        topology: "01-expand (merged) -> [02a..02k disjoint fences] -> all-merged join -> 03-contract",
        bestFor: "Zero-downtime, always-green repo-wide refactors",
    },
    {
        id: "parallel-integration",
        nodeId: "strat-emc",
        name: "6. parallel-integration",
        prs: "N Disjoint Workers -> All-Merged Join",
        trigger: "Independent subsystem modules unlocked by 1 shared contract needing joint QA before ship",
        topology: "<baseBranch> <- [worker-a, worker-b, worker-c] (cap 2, resources[]) -> confirmed join",
        bestFor: "Large specs with independent subsystem modules and strict file fences",
    },
];

export const STAGES = PIPELINE_LANES;
export const EDGES = PIPELINE_EDGES;
export const QUICK_SCENARIOS = SCENARIOS;

export function getAtlasNodeById(nodeId) {
    return NODES.find((n) => n.id === nodeId) || null;
}
