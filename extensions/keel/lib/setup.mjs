import { companions } from "./discovery.mjs";

export function formatSetup(inventory) {
    const lines = ["Keel setup (read-only)", "All companions are optional. Keel-only mode is always available."];
    for (const { name, marketplace, repo } of companions) {
        const plugin = inventory.plugins.find((p) => p.name === name);
        if (plugin?.installed === false) {
            lines.push(`${name}: missing`, `copilot plugin marketplace add ${repo}`, `copilot plugin install ${name}@${marketplace}`);
        } else if (plugin?.installed !== true || typeof plugin.enabled !== "boolean") {
            lines.push(`${name}: unknown; check copilot plugin list --json before installing.`);
        } else if (!plugin.enabled) {
            lines.push(`${name}: disabled; enable in Copilot to use it.`);
        } else {
            const available = inventory.skills.filter((s) => s.id.startsWith(`${name}:`) && s.enabled && !s.userOnly);
            lines.push(`${name}: enabled (${available.length} model-invocable skills verified)`);
        }
    }
    if (inventory.warnings.length) lines.push("Discovery incomplete. Check copilot plugin list --json and copilot skill list --json.");
    return lines.join("\n");
}
