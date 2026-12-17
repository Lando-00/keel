import manifest from "../extension.json" with { type: "json" };
import { discoverCompanions } from "./discovery.mjs";
import { formatSetup } from "./setup.mjs";
import { getWorkstream, readDefaults, saveDefaults, reconcileWorkstream } from "./store.mjs";

export function workflowHelp() {
    return [
        "For a question or small edit, use normal chat. No setup required.",
        "/keel <goal>  Plan and coordinate a feature across sessions.",
        ...manifest.commands.filter(c => c.name.startsWith("keel-")).map(c => `/${c.name}  ${c.description}`),
        "Example: /keel-grill auto Should saved searches sync across projects?",
        "Then: /keel-advice or /keel Build saved searches with Learn enabled.",
    ].join("\n");
}

export async function runWorkflowCommand(session, name, raw = "", cwd = process.cwd()) {
    const args = raw.trim();
    if (name === "grill" || name === "carve") {
        const skill = name === "grill" ? "grill-docs" : "carve";
        const scope = name === "grill"
            ? "Use auto mode only for an explicit auto argument. Stop after discovery and decisions. Do not implement."
            : "Confirm the prototype reference before changing any branch.";
        return session.send({ prompt: `Load Keel's \`${skill}\` skill (keel:${skill}). ${scope}\nArguments: ${args}` });
    }
    if (name === "resume") {
        const ws = await getWorkstream({ cwd, slug: args || undefined });
        if (!ws) throw new Error("Select a workstream with /keel-workstream use <slug> before resuming.");
        const report = await reconcileWorkstream({ cwd, slug: ws.slug });
        return session.send({ prompt: [
            `Load Keel's keel skill. Resume only workstream ${ws.slug} at its recorded stage (${ws.stage}).`,
            "Use this slug on every call. Check live sessions and PRs against the read-only report before continuing.",
            "Never relaunch an uncertain attempt. Only a fresh acquired claim permits a worker. Do not merge or publish a release.",
            JSON.stringify(report),
        ].join("\n") });
    }
    if (name === "setup" && /^defaults\b/.test(args)) {
        const match = /^defaults\s+(\S+)\s+([1-9]\d*)\s+(on|off)$/.exec(args);
        if (!match) throw new Error("Usage: /keel-setup defaults <profile> <workers> <on|off>");
        const saved = saveDefaults({ profile: match[1], maxConcurrentWorkers: Number(match[2]), learn: match[3] === "on" });
        return session.log(`Saved for new workstreams: ${JSON.stringify(saved)}`);
    }
    if (args && args !== "--print") throw new Error(`Usage: /keel-${name} [--print]`);
    const report = name === "setup"
        ? `${formatSetup(await discoverCompanions(cwd))}\nNew workstream defaults: ${JSON.stringify(readDefaults())}`
        : workflowHelp();
    if (args === "--print") return session.log(report);
    const instruction = name === "setup"
        ? "Guide Keel setup. Present the local report, explain what each optional companion adds and offer Keel alone. Show exact commands first. Require explicit user selection and approval before installing or enabling anything, even in Autopilot. Never edit third-party files. Recheck after approved changes. For personal defaults show /keel-setup defaults standard 2 off (profile, worker cap, Learn). Model choice stays with Copilot and /setup-pstack."
        : "Show this Keel quick guide in chat with the examples. Do not run commands or start a workflow.";
    return session.send({ prompt: `${instruction}\n\n${report}` });
}
