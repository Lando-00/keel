export const SIGNAL_DEFINITIONS = {
    "ambiguous-product": "Requirements, UX, edge cases, or domain terms have unsettled choices",
    "unfamiliar-codebase": "Subsystem architecture or historical rationale is not yet grounded",
    "schema-or-api": "Modifies shared types, DB schemas, wire payloads, or public module contracts",
    "architecture-boundary": "Introduces new modules, state machines, or cross-layer interfaces",
    concurrency: "Touches async races, retries, locks, queues, streams, or state lifecycles",
    performance: "Targets latency, throughput, memory, bundle size, or hot loops",
    "security-or-auth": "Touches authentication, permissions, secrets, untrusted input, or crypto",
    bug: "Fixes broken behavior, regression, crash, or flaky test",
    ui: "Changes visual rendering, layout, interactive browser/desktop UX, or styling",
    "wide-refactor": "Renames, retypes, or migrates a shared symbol across 15+ call sites",
    "external-api": "Depends on third-party SDKs, cloud services, or external specs/docs",
    "prototype-spike": "High cross-layer integration uncertainty best proven in a throwaway spike first",
};

const KEYWORD_RULES = [
    { signal: "bug", regex: /\b(bug|fix|regression|crash|flake|flaky|broken|error|exception|race)\b/i },
    { signal: "concurrency", regex: /\b(race|concurrent|concurrency|lock|mutex|retry|queue|websocket|stream|async|worker|lease)\b/i },
    { signal: "performance", regex: /\b(perf|performance|slow|latency|throughput|benchmark|memory|optimize|cache|fps)\b/i },
    { signal: "security-or-auth", regex: /\b(auth|oauth|token|jwt|session|permission|rbac|secret|xss|csrf|sql injection|security|encrypt)\b/i },
    { signal: "schema-or-api", regex: /\b(schema|migration|endpoint|contract|api|wire|proto|graphql|column|table|serialize)\b/i },
    { signal: "ui", regex: /\b(ui|ux|canvas|component|modal|button|css|layout|screen|page|view|frontend|browser)\b/i },
    { signal: "wide-refactor", regex: /\b(rename across|all callers|repo-wide|wide refactor|deprecate|migrate callers|50\+ files)\b/i },
    { signal: "external-api", regex: /\b(sdk|rfc|documentation|upstream|azure|aws|stripe|webhook|oauth provider|third-party)\b/i },
    { signal: "prototype-spike", regex: /\b(spike|prototype|poc|unknown if|not sure if|cross-layer|de-risk)\b/i },
    { signal: "architecture-boundary", regex: /\b(architect|redesign|module|state machine|plugin|orchestrat|engine|boundary|seam)\b/i },
];

export function inferSignalsFromText(text = "", explicitSignals = []) {
    const active = new Set(
        (Array.isArray(explicitSignals) ? explicitSignals : []).filter(
            (s) => s in SIGNAL_DEFINITIONS,
        ),
    );
    const body = String(text || "");
    for (const rule of KEYWORD_RULES) {
        if (rule.regex.test(body)) active.add(rule.signal);
    }
    if (active.size === 0) {
        active.add("architecture-boundary");
    }
    return [...active];
}

/**
 * Deterministic Skill & Lean-Autopilot Advisor (`keel_advise_skills`).
 *
 * Maps a feature/spec/ticket description + signals + forge (`github` | `azdo` | `local`)
 * to the exact `pstack`, `mattpocock-skills`, `porthole`, and Copilot App skills
 * to run during Spec Creation vs. Ticket Execution—without mandatory swarm bloat.
 */
export function adviseSkills({
    description = "",
    signals = [],
    forge = "github",
    stage = "both", // "spec" | "ticket" | "both"
} = {}) {
    const detectedSignals = inferSignalsFromText(description, signals);
    const has = (s) => detectedSignals.includes(s);

    const specPhase = [];
    const ticketPhase = [];
    const optInHeavyGates = [];

    // --- Spec-Creation Recommendations ---
    specPhase.push({
        skill: "how + why",
        source: "pstack",
        invocation: "model (`skill` tool)",
        why: "Ground runtime architecture (`how`) and git commit/PR rationale (`why`) before locking module seams.",
    });

    if (has("schema-or-api") || has("wide-refactor") || has("security-or-auth")) {
        specPhase.push({
            skill: "blast-radius",
            source: "pstack",
            invocation: "model (`skill` tool)",
            why: "Prove downstream consumer impact and the one safety fact via real code execution before finalizing the spec.",
        });
    }

    if (has("external-api")) {
        specPhase.push({
            skill: "research",
            source: "mattpocock-skills",
            invocation: "model (`skill` tool, background subagent)",
            why: "Verify external SDK/API/RFC behavior against primary sources rather than model memory.",
        });
    }

    if (has("ambiguous-product") || !has("bug")) {
        specPhase.push({
            skill: "grill-docs (auto or interactive)",
            source: "keel + mattpocock-skills",
            invocation: "`/grill-docs auto` or `grilling` + `domain-modeling`",
            why: "Resolve technical branches via frontier subagents, update `GLOSSARY.md` + `docs/adr/`, and surface only true human taste calls.",
        });
    }

    if (has("architecture-boundary") || has("concurrency") || has("security-or-auth")) {
        specPhase.push({
            skill: "codebase-design + architect (-> arena)",
            source: "mattpocock-skills + pstack",
            invocation: "model (`skill` tool)",
            why: "Sketch deep module interfaces and compare >=2 distinct candidate shapes across model families before writing ticket specs.",
        });
    }

    if (has("security-or-auth") || has("concurrency")) {
        specPhase.push({
            skill: "interrogate",
            source: "pstack",
            invocation: "model (`skill` tool)",
            why: "Adversarial multi-model red-team review of the spec/design where only runnable breakages survive.",
        });
    }

    if (has("prototype-spike")) {
        specPhase.push({
            skill: "prototype (or Keel `spike-then-carve`)",
            source: "mattpocock-skills + keel",
            invocation: "model (`skill` tool)",
            why: "Answer empirical behavior/UX questions with throwaway code first, then split cleanly with `/carve`.",
        });
    }

    // --- Ticket-Execution Recommendations (Stamped into Child Session Kickoffs) ---
    if (has("bug")) {
        ticketPhase.push({
            skill: "diagnosing-bugs -> pstack:tdd",
            source: "mattpocock-skills + pstack",
            invocation: "qualified model skills (`diagnosing-bugs`, `pstack:tdd`)",
            why: "Establish a tight red reproduction command first, then lock the fix with a minimal regression test.",
        });
    } else if (has("wide-refactor")) {
        ticketPhase.push({
            skill: "principle-migrate-callers-then-delete-legacy-apis",
            source: "pstack",
            invocation: "model (`skill` tool)",
            why: "Keep trunk green batch-by-batch via Expand -> parallel Migrate -> Contract.",
        });
    } else {
        ticketPhase.push({
            skill: "mattpocock-skills:tdd",
            source: "mattpocock-skills",
            invocation: "qualified model skill (`mattpocock-skills:tdd`)",
            why: "Red-Green-Refactor one behavior at a time at the agreed public module seam.",
        });
    }

    if (has("performance")) {
        ticketPhase.push({
            skill: "benchmark-checklist + principle-explain-the-number",
            source: "pstack",
            invocation: "model (`skill` tool)",
            why: "Vet baseline vs. head measurement noise, limiters, and whether the intended work actually ran.",
        });
    }

    ticketPhase.push({
        skill: "deslop + no-comments + code-review",
        source: "pstack + mattpocock-skills",
        invocation: "model (`skill` tool)",
        why: "Strip AI slop/workaround comments and run Matt's parallel 2-axis review (`Standards` + `Spec`) before opening the PR.",
    });

    ticketPhase.push({
        skill: "pr + technical-writing + unslop",
        source: "mattpocock-skills + pstack",
        invocation: "model (`skill` tool)",
        why: "Write a crisp PR body with visual diff/flow sketch, before/after proof, and one-way/two-way door blast radius.",
    });

    // --- Opt-In Heavy Gates (Lean Autopilot keeps these selective, never blanket!) ---
    if (has("security-or-auth") || has("concurrency")) {
        optInHeavyGates.push({
            skill: "thermos",
            when: "High-risk auth, security, or concurrency diff",
            why: "Dispatches `pstack:thermo-nuclear-review-subagent` + `code-quality-review-subagent`.",
        });
    }
    if (has("concurrency")) {
        optInHeavyGates.push({
            skill: "create-formal-verification-skill",
            when: "Subtle state machine, lock-free/retry protocol, or invariant tests cannot exhaust",
            why: "Model-checks or proves the critical state invariant.",
        });
    }
    if (has("ui")) {
        optInHeavyGates.push({
            skill: "browser canvas / UI verification (optional swarm)",
            when: "Interactive UI surface changed",
            why: "Drive the live rendered UI in Browser Canvas or Playwright rather than trusting unit tests alone.",
        });
    }

    // Suggest PR strategy based on signals
    let suggestedStrategy = "tracer-slices";
    if (has("prototype-spike")) suggestedStrategy = "spike-then-carve";
    else if (has("wide-refactor")) suggestedStrategy = "expand-migrate-contract";
    else if (has("bug") && !has("architecture-boundary")) suggestedStrategy = "single-surgical";

    const forgeNotes =
        forge === "azdo"
            ? "Azure DevOps detected: use `az boards` / `az repos pr` (or local `.scratch/` sub-slices). Skip GitHub-only `babysit`, `fix-ci`, and App `pr-stack` REST calls; stack branches via `create_session(base_branch)` + `az repos pr create --target-branch`."
            : "GitHub detected: use Copilot App `create_session` per ticket, `pr-stack` for dependent stacks, and `gh` CLI.";

    const leanAutopilotChecklist = [
        "Checkable exitPredicate on every ticket (exact test/build/probe command, never vague prose).",
        "Disjoint ownedGlobs per parallel ticket so concurrent child sessions never edit the same file.",
        "2-fix-forward retry ceiling per ticket before reporting a concrete blocker to the coordinator.",
        "Spawn 1 interactive `Learn: <Title>` child session (`teach-me` + `keel-learn` canvas + `porthole`) alongside the `autopilot` ticket sessions.",
    ];

    return {
        detectedSignals,
        suggestedStrategy,
        forge,
        forgeNotes,
        specPhase: stage === "ticket" ? [] : specPhase,
        ticketPhase: stage === "spec" ? [] : ticketPhase,
        optInHeavyGates,
        leanAutopilotChecklist,
    };
}
