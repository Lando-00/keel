import { resolveProfile } from "./profiles.mjs";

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
    "wide-refactor": "Renames, retypes, or migrates a shared symbol across many call sites",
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

const SMALL_EDIT = /\b(typos?|spelling|punctuation|one[- ]line|single[- ]line|trivial|small (edit|change|task)|docs[- ]only)\b/i;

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
    if (active.size === 0 && !SMALL_EDIT.test(body)) active.add("architecture-boundary");
    return [...active];
}

function unavailableReason(inventory, id) {
    if (inventory === undefined) return;
    const [source] = id.split(":");
    const plugin = inventory.plugins.find(item => item.name === source);
    if (!plugin || plugin.installed === false) return "plugin not installed";
    if (plugin.installed == null || plugin.enabled == null) return "plugin status unknown";
    if (!plugin.enabled) return "plugin disabled";
    const skill = inventory.skills.find(item => item.id === id);
    if (!skill) return "skill missing";
    if (!skill.enabled) return "skill disabled";
    if (skill.userOnly == null) return "unknown invocation policy";
    if (skill.userOnly) return "user-only";
}

export function eligibleRecommendations(ids, inventory) {
    if (!inventory) return [...ids];
    const selected = new Set();
    for (const id of ids) {
        const matches = inventory.skills.filter(s => s.id === id || s.id.endsWith(`:${id}`));
        if (matches.length !== 1) {
            throw new Error(`Skill '${id}' is ${matches.length ? "ambiguous" : "missing"}. Use an available qualified skill or omit recommendations.`);
        }
        const qualified = matches[0].id;
        const reason = unavailableReason(inventory, qualified);
        if (reason) throw new Error(`Cannot assign '${qualified}': ${reason}.`);
        selected.add(qualified);
    }
    return [...selected];
}

export function adviseSkills({
    description = "",
    signals = [],
    forge = "github",
    stage = "both",
    profile,
    learn,
    capabilities = {},
    inventory,
} = {}) {
    const policy = resolveProfile({ profile, learn, capabilities });
    const detectedSignals = inferSignalsFromText(description, signals);
    const has = (s) => detectedSignals.includes(s);

    const specPhase = [];
    const ticketPhase = [];
    const optInHeavyGates = [];
    const skippedMethods = [];
    const explore = policy.profile === "explore";
    const tickets = stage !== "spec" && !explore;
    const companions = capabilities.companionSkills !== false;
    const direct = SMALL_EDIT.test(description)
        && !(Array.isArray(signals) && signals.includes("bug"))
        && !/\b(crash(?:es|ed)?|regression|broken|fail(?:s|ed|ure)?|exception|flaky|error|bug)\b/i.test(description)
        && detectedSignals.every(signal => signal === "bug" || signal === "ui");
    const risky = has("security-or-auth") || has("concurrency");

    function recommend(phase, ids, why, gate) {
        let selected;
        for (const id of ids) {
            const reason = unavailableReason(inventory, id);
            if (reason || selected) {
                if (inventory) skippedMethods.push({ skill: id, why: reason || `Already covered by ${selected}.` });
                continue;
            }
            selected = id;
            const [source, name] = id.split(":");
            phase.push({
                skill: !inventory && gate ? name : id,
                source,
                invocation: `model skill \`${id}\``,
                why: id === ids[0] ? why : `Fallback because the preferred provider is unavailable. ${why}`,
                ...gate,
            });
        }
    }

    if (companions && !direct && stage !== "ticket") {
        if (policy.profile !== "quick" || has("unfamiliar-codebase")) {
            recommend(specPhase, ["pstack:how"], "Trace the runtime path before choosing a change.");
            recommend(specPhase, ["pstack:why"], "Check the history behind existing constraints.");
        }
        if (has("schema-or-api") || has("wide-refactor") || has("security-or-auth")) {
            recommend(specPhase, ["pstack:blast-radius"], "Verify downstream behavior before changing a shared contract.");
        }
        if (has("external-api")) {
            recommend(specPhase, ["mattpocock-skills:research"], "Check external behavior against primary sources.");
        }
        if (has("architecture-boundary") || risky) {
            recommend(specPhase, ["pstack:architect", "mattpocock-skills:codebase-design"],
                "Define interfaces and state ownership before splitting tickets.");
        }
        if (risky) {
            recommend(specPhase, ["pstack:interrogate"],
                "Optional design challenge. Multiple reviewers spend extra model calls to reproduce failure cases.");
        }
        if (has("prototype-spike")) {
            recommend(specPhase, ["mattpocock-skills:prototype", "pstack:prototype"],
                "Resolve the integration question with throwaway code before committing to a design.");
        }
    }

    if (companions && !direct && tickets) {
        if (has("bug")) {
            recommend(ticketPhase, ["pstack:diagnosing-bugs", "mattpocock-skills:diagnosing-bugs"],
                "Find a repeatable failure before changing the code.");
            recommend(ticketPhase, ["pstack:tdd", "mattpocock-skills:tdd"],
                "Capture the regression in a failing test, then verify the fix.");
        } else if (has("wide-refactor")) {
            recommend(ticketPhase, ["pstack:principle-migrate-callers-then-delete-legacy-apis"],
                "Migrate callers in tested batches before removing the old API.");
        } else {
            recommend(ticketPhase, ["mattpocock-skills:tdd", "pstack:tdd"],
                "Test one new behavior at a time through the public interface.");
        }
        if (has("performance")) {
            recommend(ticketPhase, ["pstack:benchmark-checklist", "pstack:principle-explain-the-number"],
                "Compare baseline and head under the same workload and account for noise.");
        }
        if (policy.profile !== "quick") {
            recommend(ticketPhase, ["pstack:deslop", "pstack:no-comments"], "Remove unnecessary changes before review.");
            recommend(ticketPhase, ["mattpocock-skills:code-review"], "Check the diff against the spec and repository standards.");
            recommend(ticketPhase, ["mattpocock-skills:pr", "pstack:make-pr-easy-to-review", "pstack:technical-writing", "pstack:unslop"],
                "Explain the change, its impact and the evidence in the PR.");
        }
        if (risky) {
            recommend(optInHeavyGates, ["pstack:thermos"], "Review correctness and maintainability independently.", {
                when: "High-risk auth, security, or concurrency diff",
                cost: "Two additional review agents and their model calls.",
            });
        }
        if (has("concurrency")) {
            recommend(optInHeavyGates, ["pstack:create-formal-verification-skill"], "Prove a critical state invariant.", {
                when: "Tests cannot exhaust retry or state transitions",
                cost: "Build a model and run a separate verification tool.",
            });
        }
    }
    if (tickets && companions && !direct && has("ui")) {
        optInHeavyGates.push({
            skill: capabilities.canvases ? "browser canvas" : "UI verification",
            when: "Interactive UI surface changed",
            why: "Drive the rendered interface with an available browser or automation tool.",
            cost: "Start the application and exercise the changed flow.",
        });
    }

    let suggestedStrategy = "tracer-slices";
    if (has("prototype-spike")) suggestedStrategy = "spike-then-carve";
    else if (has("wide-refactor")) suggestedStrategy = "expand-migrate-contract";
    else if (direct || (has("bug") && !has("architecture-boundary"))) suggestedStrategy = "single-surgical";

    const forgeNotes = {
        azdo: "Azure DevOps detected: use `az boards` and `az repos pr`. Retarget stacked PRs to the configured base after the parent merges.",
        github: "GitHub detected: use `gh`. Retarget stacked PRs to the configured base after the parent merges.",
        local: "Local repository. Confirm the forge before publishing.",
    }[forge];

    const leanAutopilotChecklist = [];
    if (explore) {
        leanAutopilotChecklist.push("Record findings without dispatching production workers.");
    } else {
        if (direct) {
            leanAutopilotChecklist.push("Work directly and check the edit on the real artifact. For an existing ticket, keep its file fence and required checks.");
        } else {
            leanAutopilotChecklist.push(
                "Declare disjoint parallel file fences including tests and a checkable exit command.",
                "Reconcile before resuming. Launch only on a newly acquired claim.",
            );
        }
        if (tickets && !direct && !ticketPhase.some(item => item.skill.endsWith(":tdd"))) {
            leanAutopilotChecklist.push(has("bug")
                ? "Reproduce the failure, add a regression test and verify the fix."
                : "Test the expected behavior through the public interface before changing it.");
        }
        leanAutopilotChecklist.push(
            "Audit the committed diff and verify tests and review against the current target, base and head SHAs.",
            "Report blocked checks rather than skipping unavailable verification.",
        );
    }
    if (!direct && stage !== "ticket" && (has("ambiguous-product") || (!has("bug") && policy.profile !== "quick"))) {
        leanAutopilotChecklist.push("Use `/keel-grill auto` to resolve open requirements before locking the plan.");
    }
    if (!companions) skippedMethods.push({ skill: "Companion workflows", why: "Disabled by the host." });
    else if (direct) skippedMethods.push({ skill: "Companion workflows", why: "A small edit needs no extra workflow." });
    if (policy.learn) {
        leanAutopilotChecklist.push(policy.teachMode === "interactive-session"
            ? "Use Keel's teach-me skill to reuse or open a Learn chat as coordinator, or teach inline as a child."
            : "Use the Teach packet inline.");
        if (capabilities.porthole) leanAutopilotChecklist.push("Offer a Porthole walkthrough.");
    }
    if (policy.profile === "full" && tickets) {
        leanAutopilotChecklist.push("Review the detected risks and run applicable extended checks.");
    }

    return {
        ...policy,
        direct: direct && !explore && !policy.learn && policy.profile !== "full",
        detectedSignals,
        suggestedStrategy: explore ? "findings only" : suggestedStrategy,
        forge,
        forgeNotes,
        specPhase,
        ticketPhase,
        optInHeavyGates,
        skippedMethods,
        warnings: [...(inventory?.warnings ?? [])],
        leanAutopilotChecklist,
    };
}
