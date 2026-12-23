import { lstat, open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";

import { isValidSlug, runCommand, toToolPath } from "./command.mjs";

export const companions = [
    { name: "pstack", marketplace: "pstack-claude", repo: "michael-denyer/pstack-claude" },
    { name: "mattpocock-skills", marketplace: "mattpocock", repo: "mattpocock/skills" },
    { name: "porthole", marketplace: "porthole-marketplace", repo: "Lando-00/porthole" },
];

async function list(kind, cwd, run) {
    const result = await run("copilot", [kind, "list", "--json"], { cwd, timeoutMs: 5000 });
    if (!result.ok || result.stdoutTruncated) return null;
    try {
        const rows = JSON.parse(result.stdout);
        return Array.isArray(rows) && rows.every((row) => typeof row?.name === "string" && row.name)
            ? rows : null;
    } catch {
        return null;
    }
}

function pluginStatus({ name, marketplace }, rows) {
    const matches = rows?.filter((row) => row.name === name);
    const row = matches?.[0];
    if (!matches || matches.length > 1 || (row && (row.source !== "installed" || row.marketplace !== marketplace))) {
        return { name, installed: null, enabled: null, version: null };
    }
    const version = typeof row?.version === "string" && /^\d+(?:\.\d+){1,3}(?:[-+][\w.-]+)?$/.test(row.version)
        ? row.version : null;
    return { name, installed: !!row, enabled: !row ? false : typeof row.enabled === "boolean" ? row.enabled : null, version };
}

function parseInvocationFlag(text, leaf) {
    const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[1];
    if (!header || header.includes("\0")) return null;
    const lines = header.split(/\r?\n/);
    const names = lines.filter((line) => /^name:/.test(line));
    if (names.length !== 1 || names[0].slice(5).trim() !== leaf) return null;
    const flags = lines.filter((line) => /disable-model-invocation/i.test(line));
    if (!flags.length) return false;
    const flag = /^disable-model-invocation:\s*(true|false)(?:\s+#.*)?\s*$/i.exec(flags[0]);
    return flags.length === 1 && flag ? flag[1].toLowerCase() === "true" : null;
}

async function invocationFlag(home, dir) {
    const file = join(dir, "SKILL.md");
    try {
        const expected = join(await realpath(home), relative(home, file));
        if (relative(expected, await realpath(file)) !== "" || !(await lstat(file)).isFile()) return null;
        const handle = await open(file, "r");
        try {
            const buffer = Buffer.alloc(16384);
            const { bytesRead } = await handle.read(buffer);
            return parseInvocationFlag(buffer.toString("utf8", 0, bytesRead), basename(dir));
        } finally {
            await handle.close();
        }
    } catch {
        return null;
    }
}

export async function discoverCompanions(cwd = process.cwd(), run = runCommand, home = process.env.COPILOT_HOME || join(homedir(), ".copilot")) {
    const [installed, listed] = await Promise.all([list("plugin", cwd, run), list("skill", cwd, run)]);
    const plugins = companions.map((plugin) => pluginStatus(plugin, installed));
    const warnings = new Set();
    if (plugins.some((p) => p.enabled === null)) warnings.add("Companion plugin status unknown. Check copilot plugin list --json.");
    if (!listed) warnings.add("Skill status unknown. Check copilot skill list --json.");

    const skills = new Map();
    for (const row of listed ?? []) {
        if (row.source !== "plugin" || typeof row.path !== "string" || !isAbsolute(row.path)) continue;
        const dir = toToolPath(row.path);
        const leaf = basename(dir);
        if (!isValidSlug(leaf)) continue;
        const plugin = companions.find(({ name, marketplace }) => {
            if (row.name !== leaf && row.name !== `${name}:${leaf}`) return false;
            const root = join(home, "installed-plugins", marketplace, name, "skills");
            return relative(root, dir).split(sep).every(isValidSlug);
        });
        if (!plugin) continue;
        const id = `${plugin.name}:${leaf}`;
        const userOnly = await invocationFlag(home, dir);
        const enabled = plugins.find((p) => p.name === plugin.name).enabled === true && row.enabled === true;
        if (skills.has(id) || userOnly === null || typeof row.enabled !== "boolean") {
            skills.set(id, { id, enabled: false, userOnly: true });
            warnings.add("Some companion skills could not be verified.");
        } else {
            skills.set(id, { id, enabled, userOnly });
        }
    }
    return { plugins, skills: [...skills.values()], warnings: [...warnings] };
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

/** Checks skills a plan names, so a worker is never sent to one it cannot use. */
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
