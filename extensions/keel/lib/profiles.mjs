const delivery = ["file-fence", "claim", "sha-evidence", "tests", "review", "verification"];
const standard = [...delivery, "planning", "spec-review"];
const gatesByProfile = {
    quick: [...delivery, "regression"],
    standard,
    full: [...standard, "risk-review"],
    explore: ["findings"],
    learn: standard,
};

export function resolveProfile({ profile = "standard", learn = false, capabilities = {} } = {}) {
    if (!Object.hasOwn(gatesByProfile, profile)) throw new Error(`Unknown workflow profile '${profile}'.`);
    if (typeof learn !== "boolean") throw new Error("Expected a boolean learn setting.");
    const teaching = learn || profile === "learn";
    const sessions = capabilities.createSession === true;
    const unavailable = [];
    let workerMode = "none";
    if (profile !== "explore") {
        if (sessions) workerMode = "worktree-session";
        else if (capabilities.taskWorkers === true) workerMode = "worktree-task";
        else {
            workerMode = "manual-packet";
            unavailable.push("createSession", "taskWorkers");
        }
    }
    if (capabilities.companionSkills === false) unavailable.push("companionSkills");
    return {
        profile,
        learn: teaching,
        gates: [...gatesByProfile[profile]],
        workerMode,
        teachMode: teaching ? (sessions ? "interactive-session" : "inline-packet") : "off",
        unavailable,
    };
}
