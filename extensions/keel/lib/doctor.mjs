import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { runCommand } from "./command.mjs";
import { discoverCompanions } from "./discovery.mjs";
import { detectForge } from "./forge.mjs";
import { auditWorktrees } from "./worktree.mjs";

export async function runDoctor(cwd = process.cwd()) {
    const home = process.env.COPILOT_HOME || join(homedir(), ".copilot");
    const inventory = await discoverCompanions(cwd);
    const exists = existsSync(join(home, "pstack-models.md"));
    const pstackSheet = {
        exists,
        sessionHook: "not inspected",
        advice: [
            exists ? "Model sheet contents not inspected." : "Optional: run `/pstack:setup-pstack` to choose role models.",
            ...inventory.warnings,
        ].join(" "),
    };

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
        copilotHome: process.env.COPILOT_HOME ? "$COPILOT_HOME" : "~/.copilot",
        ghAvailable,
        azAvailable,
        forge: forgeInfo,
        ...inventory,
        pstackSheet,
        repo: repoSection,
    };
}
