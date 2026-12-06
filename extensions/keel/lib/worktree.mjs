import { existsSync, mkdirSync, readdirSync } from "node:fs";

import { assertValidGitRef, canonicalComparePath, runCommand } from "./command.mjs";
import {
    isCompliantSiblingWorktree,
    resolveRepoTopology,
    resolveSiblingWorktreePath,
} from "./topology.mjs";

async function validateBranchName(cwd, branch) {
    assertValidGitRef(branch, "branch name");
    const check = await runCommand("git", ["check-ref-format", "--branch", branch], { cwd });
    if (!check.ok) {
        throw new Error(`Invalid git branch name '${branch}'.`);
    }
    return branch;
}

export async function ensureWorktree({
    cwd = process.cwd(),
    slug,
    branch,
    baseRef,
} = {}) {
    const topology = await resolveRepoTopology(cwd);
    const targetPath = resolveSiblingWorktreePath(topology, slug);
    const desiredBranch = await validateBranchName(
        topology.mainRepoRoot,
        branch || `keel/${slug}`,
    );
    const effectiveBase = baseRef
        ? assertValidGitRef(baseRef, "baseRef")
        : topology.defaultBranch || "HEAD";

    const existing = topology.worktrees.find(
        (wt) => canonicalComparePath(wt.path) === canonicalComparePath(targetPath),
    );
    if (existing) {
        if (branch && existing.branch && existing.branch !== desiredBranch) {
            throw new Error(
                `Worktree '${targetPath}' already exists on branch '${existing.branch}', not '${desiredBranch}'.`,
            );
        }
        return {
            status: "reused",
            path: existing.path,
            branch: existing.branch || "(detached)",
            headSha: existing.head,
            worktreesDir: topology.worktreesDir,
        };
    }

    if (existsSync(targetPath)) {
        const entries = readdirSync(targetPath);
        if (entries.length > 0) {
            throw new Error(
                `Target path '${targetPath}' already exists and is not a registered git worktree for '${topology.repoName}'.`,
            );
        }
    }

    const branchInUse = topology.worktrees.find((wt) => wt.branch === desiredBranch);
    if (branchInUse) {
        throw new Error(
            `Branch '${desiredBranch}' is already checked out at '${branchInUse.path}'.`,
        );
    }

    mkdirSync(topology.worktreesDir, { recursive: true });

    const localRef = await runCommand(
        "git",
        ["show-ref", "--verify", "--quiet", `refs/heads/${desiredBranch}`],
        { cwd: topology.mainRepoRoot },
    );
    const remoteRef = !localRef.ok
        ? await runCommand(
              "git",
              ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${desiredBranch}`],
              { cwd: topology.mainRepoRoot },
          )
        : { ok: false };

    let addArgs;
    if (localRef.ok) {
        addArgs = ["worktree", "add", "--", targetPath, desiredBranch];
    } else if (remoteRef.ok) {
        addArgs = [
            "worktree",
            "add",
            "--track",
            "-b",
            desiredBranch,
            "--",
            targetPath,
            `origin/${desiredBranch}`,
        ];
    } else {
        const verifyBase = await runCommand(
            "git",
            ["rev-parse", "--verify", `${effectiveBase}^{commit}`],
            { cwd: topology.mainRepoRoot },
        );
        if (!verifyBase.ok) {
            throw new Error(
                `Base ref '${effectiveBase}' could not be resolved to a commit: ${(verifyBase.stderr || "").trim()}`,
            );
        }
        addArgs = ["worktree", "add", "-b", desiredBranch, "--", targetPath, effectiveBase];
    }

    const added = await runCommand("git", addArgs, { cwd: topology.mainRepoRoot, timeoutMs: 30_000 });
    if (!added.ok) {
        throw new Error(
            `git worktree add failed: ${(added.stderr || added.stdout || added.error || "").trim()}`,
        );
    }

    const head = await runCommand("git", ["rev-parse", "HEAD"], { cwd: targetPath });
    return {
        status: "created",
        path: targetPath,
        branch: desiredBranch,
        baseRef: effectiveBase,
        headSha: head.ok ? head.stdout.trim() : null,
        worktreesDir: topology.worktreesDir,
    };
}

async function inspectWorktreeState(wt, defaultBranch) {
    if (wt.bare || !existsSync(wt.path)) {
        return {
            ...wt,
            exists: false,
            dirtyCount: 0,
            unpushedCommits: 0,
        };
    }

    const status = await runCommand("git", ["status", "--porcelain"], { cwd: wt.path });
    const dirtyLines = status.ok
        ? status.stdout.split(/\r?\n/).filter((line) => line.trim().length > 0)
        : [];

    let unpushedCommits = 0;
    const upstream = await runCommand(
        "git",
        ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
        { cwd: wt.path },
    );
    if (upstream.ok && upstream.stdout.trim()) {
        const ahead = await runCommand("git", ["rev-list", "--count", "@{upstream}..HEAD"], {
            cwd: wt.path,
        });
        unpushedCommits = ahead.ok ? Number.parseInt(ahead.stdout.trim(), 10) || 0 : 0;
    } else if (defaultBranch && wt.branch !== defaultBranch) {
        const remoteContains = await runCommand("git", ["branch", "-r", "--contains", "HEAD"], {
            cwd: wt.path,
        });
        const onRemote = remoteContains.ok && remoteContains.stdout.trim().length > 0;
        if (!onRemote) {
            const aheadLocal = await runCommand(
                "git",
                ["rev-list", "--count", `${defaultBranch}..HEAD`],
                { cwd: wt.path },
            );
            unpushedCommits = aheadLocal.ok ? Number.parseInt(aheadLocal.stdout.trim(), 10) || 0 : 0;
        }
    }

    return {
        ...wt,
        exists: true,
        dirtyCount: dirtyLines.length,
        unpushedCommits,
    };
}

export async function listWorktrees({ cwd = process.cwd() } = {}) {
    const topology = await resolveRepoTopology(cwd);
    if (!topology.isGitRepo) {
        throw new Error(topology.error || "Current directory is not a git repository.");
    }
    const items = [];
    for (const wt of topology.worktrees) {
        const details = await inspectWorktreeState(wt, topology.defaultBranch);
        items.push({
            ...details,
            isMain:
                Boolean(topology.mainRepoRoot) &&
                canonicalComparePath(wt.path) === canonicalComparePath(topology.mainRepoRoot),
            isCurrent:
                Boolean(topology.currentCheckoutRoot) &&
                canonicalComparePath(wt.path) === canonicalComparePath(topology.currentCheckoutRoot),
            compliantPath: isCompliantSiblingWorktree(topology, wt.path),
        });
    }
    return {
        repoName: topology.repoName,
        mainRepoRoot: topology.mainRepoRoot,
        worktreesDir: topology.worktreesDir,
        defaultBranch: topology.defaultBranch,
        worktrees: items,
    };
}

export async function auditWorktrees({ cwd = process.cwd() } = {}) {
    const listing = await listWorktrees({ cwd });
    const findings = [];
    for (const wt of listing.worktrees) {
        if (!wt.compliantPath) {
            findings.push({
                severity: "warn",
                path: wt.path,
                issue: `Non-compliant worktree location (expected under '${listing.worktreesDir}').`,
            });
        }
        if (wt.prunable || !wt.exists) {
            findings.push({
                severity: "warn",
                path: wt.path,
                issue: "Missing on disk or prunable (`git worktree prune`).",
            });
        }
        if (!wt.isMain && (wt.dirtyCount > 0 || wt.unpushedCommits > 0)) {
            findings.push({
                severity: "info",
                path: wt.path,
                issue: `${wt.dirtyCount} uncommitted path(s), ${wt.unpushedCommits} unpushed commit(s) on ${wt.branch || "detached HEAD"}.`,
            });
        }
    }
    return { ...listing, findings };
}

export async function removeWorktree({ cwd = process.cwd(), slug, force = false } = {}) {
    const topology = await resolveRepoTopology(cwd);
    const targetPath = resolveSiblingWorktreePath(topology, slug);

    if (
        topology.currentCheckoutRoot &&
        canonicalComparePath(targetPath) === canonicalComparePath(topology.currentCheckoutRoot)
    ) {
        throw new Error(
            `Cannot remove '${targetPath}' while it is the active working directory.`,
        );
    }

    const match = topology.worktrees.find(
        (wt) => canonicalComparePath(wt.path) === canonicalComparePath(targetPath),
    );
    if (!match) {
        throw new Error(`No registered worktree found at '${targetPath}'.`);
    }

    const state = await inspectWorktreeState(match, topology.defaultBranch);
    if (!force && (state.dirtyCount > 0 || state.unpushedCommits > 0)) {
        throw new Error(
            `Refusing to remove '${targetPath}' without force=true: ${state.dirtyCount} uncommitted path(s) and ${state.unpushedCommits} unpushed commit(s) would be lost.`,
        );
    }

    const args = force
        ? ["worktree", "remove", "--force", "--", targetPath]
        : ["worktree", "remove", "--", targetPath];
    const removed = await runCommand("git", args, { cwd: topology.mainRepoRoot, timeoutMs: 20_000 });
    if (!removed.ok) {
        throw new Error(
            `git worktree remove failed: ${(removed.stderr || removed.stdout || removed.error || "").trim()}`,
        );
    }
    await runCommand("git", ["worktree", "prune"], { cwd: topology.mainRepoRoot });

    return {
        status: "removed",
        path: targetPath,
        branch: match.branch,
        forced: Boolean(force),
    };
}
