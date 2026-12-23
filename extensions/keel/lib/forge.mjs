import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { runCommand } from "./command.mjs";

/**
 * Parses a git remote URL to identify GitHub, Azure DevOps, GitLab, or other hosts.
 */
export function parseRemoteHost(remoteUrl) {
    const raw = String(remoteUrl || "").trim();
    if (!raw) return { forge: "local", host: null };

    // Azure DevOps HTTPS or SSH:
    // https://dev.azure.com/{org}/{project}/_git/{repo}
    // https://{org}@dev.azure.com/{org}/{project}/_git/{repo}
    // git@ssh.dev.azure.com:v3/{org}/{project}/{repo}
    // https://{org}.visualstudio.com/{project}/_git/{repo}
    const adoDevMatch = /dev\.azure\.com[/:](?:v3\/)?([^/]+)\/([^/]+)\/(?:_git\/)?([^/\s]+?)(?:\.git)?$/i.exec(
        raw,
    );
    if (adoDevMatch) {
        const org = adoDevMatch[1].replace(/^.*@/, "");
        return {
            forge: "azdo",
            host: "dev.azure.com",
            organization: `https://dev.azure.com/${org}`,
            project: decodeURIComponent(adoDevMatch[2]),
            repo: decodeURIComponent(adoDevMatch[3]),
        };
    }

    const adoVsMatch = /https?:\/\/([^./]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/\s]+?)(?:\.git)?$/i.exec(
        raw,
    );
    if (adoVsMatch) {
        return {
            forge: "azdo",
            host: `${adoVsMatch[1]}.visualstudio.com`,
            organization: `https://${adoVsMatch[1]}.visualstudio.com`,
            project: decodeURIComponent(adoVsMatch[2]),
            repo: decodeURIComponent(adoVsMatch[3]),
        };
    }

    const ghMatch = /github\.com[/:]([^/]+)\/([^/\s]+?)(?:\.git)?$/i.exec(raw);
    if (ghMatch) {
        return {
            forge: "github",
            host: "github.com",
            owner: ghMatch[1],
            repo: ghMatch[2],
            nameWithOwner: `${ghMatch[1]}/${ghMatch[2]}`,
        };
    }

    if (/gitlab/i.test(raw)) {
        return { forge: "gitlab", host: "gitlab" };
    }

    return { forge: "other", host: raw };
}

export async function detectForge(cwd = process.cwd()) {
    const remoteRes = await runCommand("git", ["remote", "get-url", "origin"], {
        cwd,
        timeoutMs: 5_000,
    });
    const parsed = remoteRes.ok
        ? parseRemoteHost(remoteRes.stdout.trim())
        : { forge: "local", host: null };

    const trackerDocPath = join(cwd, "docs", "agents", "issue-tracker.md");
    let trackerMode = parsed.forge;
    if (existsSync(trackerDocPath)) {
        const doc = readFileSync(trackerDocPath, "utf8");
        if (/Azure DevOps|az boards/i.test(doc)) trackerMode = "azdo";
        else if (/Local Markdown|\.scratch\//i.test(doc)) trackerMode = "local";
        else if (/GitHub|gh issue/i.test(doc)) trackerMode = "github";
    }

    return {
        ...parsed,
        trackerMode,
        hasTrackerDoc: existsSync(trackerDocPath),
        hasDomainDoc: existsSync(join(cwd, "docs", "agents", "domain.md")),
        hasGlossary: existsSync(join(cwd, "GLOSSARY.md")),
    };
}

/**
 * Resolves a work item from either GitHub (`#123`, `owner/repo#123`, GitHub URL)
 * or Azure DevOps (`AB#1234`, `1234` on an ADO repo, or `dev.azure.com/.../_workitems/edit/1234`).
 */
export async function resolveExternalWorkItem(ref, cwd = process.cwd()) {
    if (!ref || typeof ref !== "string") return null;
    const trimmed = ref.trim();
    const forgeInfo = await detectForge(cwd);

    // 1. Explicit Azure DevOps refs: AB#1234 or ADO _workitems URL, or #1234 when repo is azdo
    const abMatch = /^AB#(\d+)$/i.exec(trimmed);
    const adoUrlMatch = /https?:\/\/(?:dev\.azure\.com\/[^/]+\/[^/]+|[^/]+\.visualstudio\.com\/[^/]+)\/_workitems\/edit\/(\d+)/i.exec(
        trimmed,
    );
    const bareHashOnAdo = forgeInfo.forge === "azdo" ? /^#?(\d+)$/.exec(trimmed) : null;

    const adoId = abMatch?.[1] || adoUrlMatch?.[1] || bareHashOnAdo?.[1];
    if (adoId) {
        const args = ["boards", "work-item", "show", "--id", String(adoId), "--output", "json"];
        if (forgeInfo.organization) args.push("--org", forgeInfo.organization);
        const res = await runCommand("az", args, { cwd, timeoutMs: 10_000 });
        if (res.ok) {
            try {
                const parsed = JSON.parse(res.stdout);
                const fields = parsed.fields || {};
                const webUrl =
                    parsed._links?.html?.href ||
                    (forgeInfo.organization && forgeInfo.project
                        ? `${forgeInfo.organization}/${encodeURIComponent(forgeInfo.project)}/_workitems/edit/${adoId}`
                        : undefined);
                return {
                    kind: "azdo-work-item",
                    number: Number(adoId),
                    title: fields["System.Title"] || `Work Item ${adoId}`,
                    state: fields["System.State"] || "Active",
                    workItemType: fields["System.WorkItemType"] || "Work Item",
                    url: webUrl,
                };
            } catch {
                // Fall back to lightweight metadata when az CLI JSON fails to parse
            }
        }
        return {
            kind: "azdo-work-item",
            number: Number(adoId),
            title: `ADO Work Item #${adoId}`,
            url:
                adoUrlMatch?.[0] ||
                (forgeInfo.organization && forgeInfo.project
                    ? `${forgeInfo.organization}/${encodeURIComponent(forgeInfo.project)}/_workitems/edit/${adoId}`
                    : undefined),
        };
    }

    // 2. GitHub Issue / PR refs
    const ghIssueMatch = /^(?:#(\d+)|([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)#(\d+))$/.exec(trimmed);
    const ghUrlMatch = /^https:\/\/github\.com\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)\/(issues|pull)\/(\d+)/i.exec(
        trimmed,
    );
    if (ghIssueMatch || ghUrlMatch) {
        const number = ghIssueMatch ? ghIssueMatch[1] || ghIssueMatch[3] : ghUrlMatch[3];
        const repo = ghIssueMatch ? ghIssueMatch[2] : ghUrlMatch[1];
        const isPr = Boolean(ghUrlMatch && ghUrlMatch[2].toLowerCase() === "pull");
        const sub = isPr ? "pr" : "issue";
        const args = [sub, "view", String(number), "--json", "number,title,url,state"];
        if (repo) args.push("--repo", repo);

        const res = await runCommand("gh", args, { cwd, timeoutMs: 8_000 });
        if (res.ok) {
            try {
                const parsed = JSON.parse(res.stdout);
                return {
                    kind: isPr ? "github-pr" : "github-issue",
                    number: parsed.number,
                    title: parsed.title,
                    url: parsed.url,
                    state: parsed.state,
                };
            } catch {
                return null;
            }
        }
    }

    return null;
}

export function renderAzdoIssueTrackerDoc({ organization, project, baseBranch } = {}) {
    const orgHint = organization ? ` --org "${organization}"` : "";
    const projHint = project ? ` --project "${project}"` : "";
    const targetBase =
        typeof baseBranch === "string" && baseBranch.trim() ? baseBranch.trim() : "<base-branch>";
    return `# Issue tracker: Azure DevOps

Issues, specs, and pull requests for this repository live in **Azure DevOps** (Boards + Repos). Use the Azure CLI (\`az\` with the \`azure-devops\` extension) for board and PR operations, or keep granular agent sub-slices in \`.scratch/<feature-slug>/\` linked back to the parent ADO work item via \`AB#<id>\`.

## Conventions

- **Read a work item**: \`az boards work-item show --id <id>${orgHint} --output json\`
- **Create a work item / ticket**: \`az boards work-item create --type "Task" --title "..." --description "..."${orgHint}${projHint} --output json\`
- **Update state or description**: \`az boards work-item update --id <id> --state "Active"${orgHint}\`
- **Parent / Child link**: \`az boards work-item relation add --id <child-id> --relation-type "parent" --target-id <parent-id>${orgHint}\`
- **Blocking link (Predecessor / Successor)**: \`az boards work-item relation add --id <blocked-id> --relation-type "Predecessor" --target-id <blocker-id>${orgHint}\`. A ticket is unblocked when every Predecessor work item is in \`Closed\` / \`Resolved\` / \`Done\` state.
- **Create a Pull Request**: \`az repos pr create --title "..." --description "..." --source-branch <branch> --target-branch ${targetBase} --work-items <id>${orgHint}${projHint}\`
- **Stacked PRs on ADO**: Create lower PR targeting \`${targetBase}\`, then create upper PR with \`--target-branch <lower-branch>\`. Retarget onto \`${targetBase}\` with \`az repos pr update --id <pr-id> --target-branch ${targetBase}\` after the lower PR merges.

## Hybrid Local Slices Option

When breaking one ADO User Story / Bug into reviewable implementation slices without cluttering the team sprint board, keep the parent work item in ADO (\`AB#<id>\`) and write per-slice specs under \`.scratch/<slug>/issues/NN-<slice>.md\`.

## When a skill says "publish to the issue tracker"

Create child Task work items under the parent ADO work item (or write \`.scratch/<slug>/\` files when the user prefers local sub-slices).

## When a skill says "fetch the relevant ticket"

Run \`az boards work-item show --id <id>${orgHint} --output json\` and read \`fields["System.Title"]\`, \`fields["System.Description"]\`, and \`fields["Microsoft.VSTS.Common.AcceptanceCriteria"]\`.
`;
}

export function renderLocalIssueTrackerDoc() {
    return `# Issue tracker: Local Markdown (.scratch/)

Specs and implementation tickets live locally under \`.scratch/<feature-slug>/\` so agent task graphs stay fast and self-contained.

## Conventions

- Spec file: \`.scratch/<feature-slug>/spec.md\`
- Tickets: one file per slice at \`.scratch/<feature-slug>/issues/NN-<slice>.md\`
- Blocking: \`Blocked by: NN, NN\` near the top of each ticket file; unblocked when all blockers have \`Status: done\`.
`;
}

export function renderGithubIssueTrackerDoc() {
    return `# Issue tracker: GitHub

Issues, specs, and PRs live on GitHub. Use the \`gh\` CLI (\`gh issue view\`, \`gh issue create\`, \`gh pr create\`, and native \`pr-stack\` in GitHub Copilot App).
`;
}

export const DEFAULT_DOMAIN_DOC = `# Domain documentation

This repository uses a single-context domain layout:

- \`GLOSSARY.md\` at the repository root defines ubiquitous domain terms (zero implementation details).
- \`docs/adr/NNNN-<slug>.md\` records architectural decisions that are hard to reverse, surprising without context, and genuine trade-offs.

Read \`GLOSSARY.md\` before naming types, functions, specs, or tickets, and update it inline when \`domain-modeling\` / \`grill-docs\` resolves a new or overloaded term.
`;

async function detectDefaultBaseBranch(cwd) {
    const originHead = await runCommand(
        "git",
        ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
        { cwd },
    );
    if (originHead.ok && originHead.stdout) {
        const stripped = originHead.stdout.trim().replace(/^origin\//, "");
        if (stripped) return stripped;
    }
    const current = await runCommand("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd });
    if (current.ok && current.stdout && current.stdout.trim() !== "HEAD") {
        return current.stdout.trim();
    }
    return undefined;
}

/**
 * Scaffolds `docs/agents/issue-tracker.md`, `docs/agents/domain.md`, and the
 * `## Agent skills` pointer block in `AGENTS.md` or `CLAUDE.md` so both Matt Pocock's
 * skills and Keel work seamlessly on Azure DevOps, GitHub, or local repos.
 */
export async function initTrackerAndDomainDocs({
    cwd = process.cwd(),
    mode = "auto",
    baseBranch,
} = {}) {
    const detected = await detectForge(cwd);
    const resolvedBaseBranch =
        typeof baseBranch === "string" && baseBranch.trim()
            ? baseBranch.trim()
            : await detectDefaultBaseBranch(cwd);
    const chosenMode =
        mode === "auto"
            ? detected.forge === "azdo"
                ? "azdo"
                : detected.forge === "github"
                  ? "github"
                  : "local"
            : mode;

    const agentsDocsDir = join(cwd, "docs", "agents");
    mkdirSync(agentsDocsDir, { recursive: true });

    const trackerPath = join(agentsDocsDir, "issue-tracker.md");
    const domainPath = join(agentsDocsDir, "domain.md");

    const trackerContent =
        chosenMode === "azdo"
            ? renderAzdoIssueTrackerDoc({ ...detected, baseBranch: resolvedBaseBranch })
            : chosenMode === "github"
              ? renderGithubIssueTrackerDoc()
              : renderLocalIssueTrackerDoc();

    // Existing docs belong to the project. An explicit mode is a request to replace the tracker guide.
    if (mode !== "auto" || !existsSync(trackerPath)) writeFileSync(trackerPath, trackerContent, "utf8");
    if (!existsSync(domainPath)) {
        writeFileSync(domainPath, DEFAULT_DOMAIN_DOC, "utf8");
    }

    const claudeMd = join(cwd, "CLAUDE.md");
    const agentsMd = join(cwd, "AGENTS.md");
    const steeringFile = existsSync(claudeMd) ? claudeMd : agentsMd;

    const trackerSummary =
        chosenMode === "azdo"
            ? "Work items and PRs live in Azure DevOps (`az boards` / `az repos`, with optional `.scratch/` sub-slices)."
            : chosenMode === "github"
              ? "Issues and PRs live in GitHub (`gh` CLI)."
              : "Specs and slices live in local Markdown under `.scratch/`.";

    const block = [
        "## Agent skills",
        "",
        "### Issue tracker",
        "",
        `${trackerSummary} See \`docs/agents/issue-tracker.md\`.`,
        "",
        "### Domain docs",
        "",
        "Single-context glossary (`GLOSSARY.md`) and ADRs (`docs/adr/`). See `docs/agents/domain.md`.",
        "",
    ].join("\n");

    if (existsSync(steeringFile)) {
        const existing = readFileSync(steeringFile, "utf8");
        if (!existing.includes("## Agent skills")) {
            writeFileSync(steeringFile, `${existing.trimEnd()}\n\n${block}`, "utf8");
        }
    } else {
        mkdirSync(dirname(steeringFile), { recursive: true });
        writeFileSync(steeringFile, `# Repository Instructions\n\n${block}`, "utf8");
    }

    return {
        mode: chosenMode,
        forge: detected.forge,
        trackerPath,
        domainPath,
        steeringFile,
    };
}
