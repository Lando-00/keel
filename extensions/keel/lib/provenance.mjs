import { createHash } from "node:crypto";
import plugin from "../../../plugin.json" with { type: "json" };
import { resolveProfile } from "./profiles.mjs";

export function loadedAdapter(name, handler) {
    return {
        name,
        version: plugin.version,
        source: `loaded ${name} handler and imported plugin.json`,
        handlerSha256: createHash("sha256").update(handler.toString()).digest("hex"),
    };
}

export function provenance(strategy, adapter, loadedSkillVersion) {
    const { profile, learn } = resolveProfile(strategy);
    const unknown = { version: null, source: "unknown" };
    const runtime = { version: plugin.version, source: "module import: plugin.json" };
    if (loadedSkillVersion !== undefined &&
        (typeof loadedSkillVersion !== "string" || !loadedSkillVersion.trim())) {
        throw new Error("Expected the version reported by the loaded skill.");
    }
    return {
        runtime,
        cli: adapter?.name === "cli" ? adapter : unknown,
        extension: adapter?.name === "extension" ? adapter : unknown,
        skill: loadedSkillVersion ? { version: loadedSkillVersion.trim(), source: "caller: loaded skill" } : unknown,
        settings: { profile, learn, maxConcurrentWorkers: strategy.maxConcurrentWorkers, source: "workstream.strategy" },
    };
}

export function provenanceDrift(recorded, current) {
    if (!recorded || !current) return [];
    const changed = [];
    for (const key of ["runtime", "skill", "cli", "extension"]) {
        const before = recorded[key]?.version;
        const after = current[key]?.version;
        if (before && after && before !== after) changed.push(`${key} ${before} -> ${after}`);
        else if (recorded[key]?.handlerSha256 && current[key]?.handlerSha256 &&
            recorded[key].handlerSha256 !== current[key].handlerSha256) changed.push(`${key} handler`);
    }
    const skill = current.skill.version ?? recorded.skill?.version;
    if (skill && skill !== current.runtime.version) changed.push(`skill ${skill} differs from runtime ${current.runtime.version}`);
    for (const key of ["profile", "learn", "maxConcurrentWorkers"]) {
        if (recorded.settings?.[key] !== current.settings[key]) changed.push(key);
    }
    return changed;
}
