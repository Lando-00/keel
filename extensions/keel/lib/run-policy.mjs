function validate(settings) {
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("Invalid run policy.");
    const { policyVersion, publication, maxConcurrentWorkers } = settings;
    if (policyVersion !== undefined && policyVersion !== 1) throw new Error("Unsupported policyVersion.");
    if (publication !== undefined && !["pr", "local"].includes(publication)) throw new Error("Invalid publication.");
    for (const key of ["scheduled", "noPush", "planningOnly"]) {
        if (settings[key] !== undefined && typeof settings[key] !== "boolean") throw new Error(`Invalid ${key}.`);
    }
    if (settings.autoMerge !== undefined && settings.autoMerge !== false) throw new Error("autoMerge must be false.");
    if (maxConcurrentWorkers != null && (!Number.isSafeInteger(maxConcurrentWorkers) || maxConcurrentWorkers < 1)) {
        throw new Error("Invalid maxConcurrentWorkers.");
    }
}

export function resolveRunPolicy(strategy = {}, overrides = {}) {
    validate(strategy);
    validate(overrides);
    const local = [strategy, overrides].some(value => value.noPush || value.planningOnly || value.publication === "local");
    const savedLimit = strategy.policyVersion === 1 ? strategy.maxConcurrentWorkers ?? null : null;
    return {
        publication: local ? "local" : "pr",
        autoMerge: false,
        scheduled: overrides.scheduled ?? strategy.scheduled ?? false,
        maxConcurrentWorkers: overrides.maxConcurrentWorkers === undefined ? savedLimit : overrides.maxConcurrentWorkers,
        policyVersion: 1,
    };
}
