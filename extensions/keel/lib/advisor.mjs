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

// Each entry needs a named risk. Ordinary work gets no extra skills.
const SPEC_METHODS = [
    ["prototype-spike", ["mattpocock-skills:prototype", "pstack:prototype"], "Answer the open question with throwaway code before committing to a design."],
    ["unfamiliar-codebase", ["pstack:how"], "Trace the runtime path before choosing a change."],
    ["architecture-boundary", ["pstack:architect", "mattpocock-skills:codebase-design"], "Agree the interfaces before splitting tickets."],
    ["schema-or-api", ["pstack:blast-radius"], "Check what depends on the shared contract."],
    ["wide-refactor", ["pstack:blast-radius"], "Check every caller before a wide change."],
    ["external-api", ["mattpocock-skills:research"], "Check external behavior against primary sources."],
];
const TICKET_METHODS = [
    ["bug", ["pstack:diagnosing-bugs", "mattpocock-skills:diagnosing-bugs"], "Find a repeatable failure before changing the code."],
    ["wide-refactor", ["pstack:principle-migrate-callers-then-delete-legacy-apis"], "Move callers in tested batches, then delete the old API."],
    ["performance", ["pstack:benchmark-checklist"], "Compare before and after under the same workload."],
    ["concurrency", ["pstack:principle-separate-before-serializing-shared-state"], "Remove the shared state before adding a lock."],
];
const MAX_SKILLS = 2;

/** Recommends methods for risks the caller names. Descriptions are never scanned for keywords. */
export function adviseSkills({
    signals = [], forge = "github", stage = "both", profile, learn, capabilities = {}, inventory,
} = {}) {
    const policy = resolveProfile({ profile, learn, capabilities });
    const list = Array.isArray(signals) ? signals : [];
    const unknown = list.filter(signal => !Object.hasOwn(SIGNAL_DEFINITIONS, signal));
    if (unknown.length) throw new Error(`Unknown risk '${unknown.join(", ")}'. Use: ${Object.keys(SIGNAL_DEFINITIONS).join(", ")}.`);
    const detectedSignals = [...new Set(list)];
    const has = signal => detectedSignals.includes(signal);
    const explore = policy.profile === "explore";
    const companions = capabilities.companionSkills !== false;
    const skippedMethods = [];

    function choose(methods) {
        const phase = [];
        for (const [signal, ids, why] of methods) {
            if (!has(signal) || phase.length >= MAX_SKILLS || phase.some(item => ids.includes(item.skill))) continue;
            const reasons = ids.map(id => unavailableReason(inventory, id));
            const index = reasons.findIndex(reason => !reason);
            if (index < 0) skippedMethods.push({ skill: ids[0], why: reasons[0] });
            else phase.push({ skill: ids[index], source: ids[index].split(":")[0], signal, why });
        }
        return phase;
    }

    const specPhase = companions && stage !== "ticket" ? choose(SPEC_METHODS) : [];
    const ticketPhase = companions && stage !== "spec" && !explore ? choose(TICKET_METHODS) : [];
    const optInHeavyGates = [];
    if (companions && stage !== "spec" && !explore) {
        if ((has("security-or-auth") || has("concurrency")) && !unavailableReason(inventory, "pstack:thermos")) {
            optInHeavyGates.push({ skill: "pstack:thermos", when: "Security, auth or concurrency change", cost: "Two extra review agents." });
        }
        if (has("concurrency") && !unavailableReason(inventory, "pstack:create-formal-verification-skill")) {
            optInHeavyGates.push({ skill: "pstack:create-formal-verification-skill", when: "Tests cannot cover the state transitions", cost: "Build and run a separate model." });
        }
    }

    let suggestedStrategy = "single-surgical";
    if (explore) suggestedStrategy = "findings only";
    else if (has("prototype-spike")) suggestedStrategy = "spike-then-carve";
    else if (has("wide-refactor")) suggestedStrategy = "expand-migrate-contract";

    const notes = [];
    if (explore) notes.push("Record findings. Do not start production workers.");
    else if (!detectedSignals.length) notes.push("No special risk named, so no extra skills. For a single change, skip Keel and work directly.");
    if (has("ambiguous-product")) notes.push("Settle the open product choice with the user before planning.");
    if (has("ui")) notes.push(`Check the rendered result${capabilities.canvases ? " in the browser canvas" : ""}.`);
    if (!companions) notes.push("Companion skills are turned off here.");
    if (policy.learn) notes.push("Teaching is on. Use Keel's teach-me skill.");

    return {
        ...policy, direct: !detectedSignals.length && !explore && !policy.learn && policy.profile !== "full",
        detectedSignals, suggestedStrategy, forge, specPhase, ticketPhase, optInHeavyGates, skippedMethods,
        notes, warnings: [...(inventory?.warnings ?? [])],
    };
}