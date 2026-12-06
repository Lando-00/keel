import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { runCommand } from "./command.mjs";
import { detectForge } from "./forge.mjs";
import { auditWorktrees } from "./worktree.mjs";

function copilotHome() {
    return process.env.COPILOT_HOME || join(homedir(), ".copilot");
}

function inspectInstalledPlugins(home) {
    const settingsPath = join(home, "settings.json");
    let enabled = {};
    if (existsSync(settingsPath)) {
        try {
            enabled = JSON.parse(readFileSync(settingsPath, "utf8")).enabledPlugins || {};
        } catch {
            enabled = {};
        }
    }

    const installedRoot = join(home, "installed-plugins");
    const checks = [
        {
            key: "mattpocock-skills",
            path: join(installedRoot, "mattpocock", "mattpocock-skills", ".claude-plugin", "plugin.json"),
            enabledKey: "mattpocock-skills@mattpocock",
        },
        {
            key: "pstack",
            path: join(installedRoot, "pstack-claude", "pstack", ".claude-plugin", "plugin.json"),
            enabledKey: "pstack@pstack-claude",
        },
        {
            key: "porthole",
            path: join(installedRoot, "porthole-marketplace", "porthole", "plugin.json"),
            enabledKey: "porthole@porthole-marketplace",
        },
    ];

    return checks.map((c) => {
        let version = null;
        const installed = existsSync(c.path);
        if (installed) {
            try {
                version = JSON.parse(readFileSync(c.path, "utf8")).version || "installed";
            } catch {
                version = "unreadable";
            }
        }
        return {
            name: c.key,
            installed,
            version,
            enabled: enabled[c.enabledKey] !== false && installed,
        };
    });
}

function inspectPstackSheet(home) {
    const sheetPath = join(home, "pstack-models.md");
    if (!existsSync(sheetPath)) {
        return {
            exists: false,
            path: sheetPath,
            sessionHook: "default-on (sheet missing)",
            advice:
                "Run `/pstack:setup-pstack` in an interactive session when you want per-role pstack subagent models. Until then, Keel workflows run cleanly on the session/default model. Note: setting `session hook: off` in pstack-models.md disables pstack's auto-routing mandate, but also skips pstack's SessionStart role-line injection.",
        };
    }
    const text = readFileSync(sheetPath, "utf8");
    const hookOff = /^session hook:\s*off\s*$/m.test(text);
    return {
        exists: true,
        path: sheetPath,
        sessionHook: hookOff ? "off" : "on",
        advice: hookOff
            ? "pstack SessionStart routing is off; note that pstack's hook also skips injecting role lines when off."
            : "pstack model sheet present and SessionStart hook active.",
    };
}

export async function runDoctor(cwd = process.cwd()) {
    const home = copilotHome();
    const plugins = inspectInstalledPlugins(home);
    const pstackSheet = inspectPstackSheet(home);

    const ghVersion = await runCommand("gh", ["--version"], { cwd, timeoutMs: 5_000 });
    const ghAvailable = ghVersion.ok;
    const azVersion = await runCommand("az", ["--version"], { cwd, timeoutMs: 5_000 });
    const azAvailable = azVersion.ok;
    const forgeInfo = await detectForge(cwd);

    let repoSection = { isGitRepo: false };
    try {
        const audit = await auditWorktrees({ cwd });
        const root = audit.mainRepoRoot;
        repoSection = {
            isGitRepo: true,
            repoName: audit.repoName,
            mainRepoRoot: root,
            worktreesDir: audit.worktreesDir,
            defaultBranch: audit.defaultBranch,
            worktreeCount: audit.worktrees.length,
            findings: audit.findings,
            docs: {
                glossary: Boolean(root && existsSync(join(root, "GLOSSARY.md"))),
                adrDir: Boolean(root && existsSync(join(root, "docs", "adr"))),
                agentsMd: Boolean(root && existsSync(join(root, "AGENTS.md"))),
            },
        };
    } catch (err) {
        repoSection = { isGitRepo: false, note: err.message };
    }

    return {
        copilotHome: home,
        ghAvailable,
        azAvailable,
        forge: forgeInfo,
        plugins,
        pstackSheet,
        repo: repoSection,
    };
}
