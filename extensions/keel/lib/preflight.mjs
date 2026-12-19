import { existsSync, lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { assertValidGitRef, canonicalComparePath, isValidGitOid, runCommand } from "./command.mjs";
import { resolveRepoTopology } from "./topology.mjs";
import { holdsReservation } from "./state-machine.mjs";

function git(cwd, ...args) {
    return runCommand("git", ["--no-optional-locks", "--no-lazy-fetch", ...args], { cwd });
}

async function tip(cwd, ref) {
    const result = await git(cwd, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
    return result.ok && isValidGitOid(result.stdout) ? result.stdout.trim() : null;
}

function physicalPath(path) {
    const tail = [];
    let parent = resolve(path);
    while (!existsSync(parent)) {
        if (dirname(parent) === parent) throw new Error("Worker checkout has no accessible parent.");
        tail.unshift(basename(parent));
        parent = dirname(parent);
    }
    return join(realpathSync.native(parent), ...tail);
}

export function reservedCheckout(records, sliceId, path) {
    if (!path) return false;
    const key = canonicalComparePath(path);
    return records.some(other => other.sliceId !== sliceId && holdsReservation(other) &&
        [other.worktreePath, other.attempt?.preflight?.worktreePath].some(item => canonicalComparePath(item) === key));
}

export async function observeRemoteTip(cwd, target) {
    const branch = assertValidGitRef(target);
    const remote = await git(cwd, "ls-remote", "--exit-code", "origin", `refs/heads/${branch}`);
    return { branch, sha: remote.ok ? remote.stdout.split(/\s/)[0] : null };
}

export async function inspectLaunch(topology, slice, ready, { launchMode, repoRoot, worktreePath, baseSha, targetBranch, remote }) {
    const branch = assertValidGitRef(ready.suggestedBaseBranch);
    const pinnedSha = ready.baseSha;
    const root = topology.mainRepoRoot;
    if (!root || !isValidGitOid(pinnedSha)) throw new Error("Checkout preflight requires a local repository and pin.");
    const mode = launchMode === undefined ? "local" : launchMode;
    if (!["local", "remote"].includes(mode)) throw new Error("Invalid launchMode.");
    const required = slice.requiredInputs ?? [];
    const strict = launchMode !== undefined || slice.requiredInputs !== undefined || slice.newProject !== undefined ||
        slice.noPush === true || repoRoot !== undefined || worktreePath !== undefined;
    const problems = [];
    if (mode === "remote" && slice.noPush === true) {
        problems.push("no-push evidence requires a local worker checkout");
    }
    if ((baseSha !== undefined && pinnedSha !== baseSha) || (targetBranch !== undefined && targetBranch !== branch)) {
        problems.push("requested pin conflicts with resolved base");
    }
    if (repoRoot !== undefined && canonicalComparePath(repoRoot) !== canonicalComparePath(root)) {
        problems.push("wrong repository");
    }
    if (worktreePath !== undefined) {
        if (mode === "remote" || typeof worktreePath !== "string" || !isAbsolute(worktreePath)) {
            throw new Error("worktreePath requires an absolute local checkout path.");
        }
        worktreePath = physicalPath(worktreePath);
        const key = canonicalComparePath(worktreePath);
        if (key === canonicalComparePath(root)) problems.push("primary checkout is not isolated");
        if (existsSync(worktreePath) && !topology.worktrees.some(tree =>
            canonicalComparePath(tree.path) === key && tree.head === pinnedSha && tree.branch && !tree.prunable)) {
            problems.push("wrong worker checkout");
        }
    }
    const ref = `refs/heads/${branch}`;
    const tree = await git(root, "ls-tree", "-z", pinnedSha);
    const remoteTip = mode === "remote" ? (remote?.branch === branch ? remote.sha : null)
        : await tip(root, `refs/remotes/origin/${branch}`);
    if (mode === "remote" && remoteTip !== pinnedSha) {
        problems.push("remote cannot materialize pin; use launchMode local or supply a published baseline");
    }
    if (!tree.ok) problems.push("unreadable pinned tree");
    if (!tree.stdout && !slice.newProject) {
        // Legacy output-only plans can start on a clean, empty baseline.
        const local = strict ? null : await git(root, "ls-files", "--others", "--exclude-standard", "-z");
        if (!local?.ok || local.stdout) problems.push("empty tree; supply a committed baseline or declare newProject");
    }
    const missing = [];
    for (const path of required) {
        const result = await git(root, "--literal-pathspecs", "ls-tree", "-z", pinnedSha, "--", path);
        if (!result.ok || !/^100(644|755) blob /.test(result.stdout) || !result.stdout.endsWith(`\t${path}\0`)) {
            missing.push(path);
        }
    }
    if (missing.length) problems.push(`missing required inputs: ${missing.join(", ")}`);
    const localTip = await tip(root, ref);
    if (localTip !== pinnedSha) problems.push("local branch no longer matches pin");
    return {
        repoRoot: root, worktreePath: worktreePath ?? null, launchMode: mode, branch, localTip, remoteTip,
        remoteSource: mode === "remote" ? "origin" : "remote-tracking", pinnedSha, required, missing, problems,
        requireCheckout: strict,
    };
}

export function assertScopedFiles(root, paths) {
    for (const path of paths) {
        let target = root;
        const parts = path.split("/");
        for (const [index, part] of parts.entries()) {
            target = join(target, part);
            const info = lstatSync(target, { throwIfNoEntry: false });
            if (!info) break;
            if (index === parts.length - 1 ? !info.isFile() : !info.isDirectory()) {
                throw new Error(`Not a regular file in the checkout: '${path}'.`);
            }
        }
    }
}

export async function checkWorker(attempt, worktreePath, branch, previousHead, previousBranch) {
    const pin = attempt.preflight;
    if (!worktreePath || !isAbsolute(worktreePath) || !existsSync(worktreePath)) throw new Error("Missing worker checkout.");
    const topology = await resolveRepoTopology(worktreePath);
    const path = realpathSync.native(worktreePath);
    if (canonicalComparePath(path) === canonicalComparePath(pin.repoRoot)) {
        throw new Error("The primary checkout is not an isolated worker.");
    }
    const tree = topology.worktrees?.find(item => canonicalComparePath(item.path) === canonicalComparePath(path));
    if (!tree?.branch || tree.prunable || tree.detached || (branch && tree.branch !== branch) ||
        canonicalComparePath(topology.mainRepoRoot) !== canonicalComparePath(pin.repoRoot) ||
        (pin.worktreePath && canonicalComparePath(pin.worktreePath) !== canonicalComparePath(path))) {
        throw new Error("Worker repository, checkout or branch mismatch.");
    }
    if (!previousHead && tree.head !== attempt.baseSha) throw new Error("Worker HEAD differs from launch pin.");
    if (previousBranch && previousBranch !== tree.branch) {
        const old = await git(path, "show-ref", "--verify", "--quiet", `refs/heads/${assertValidGitRef(previousBranch)}`);
        if (old.code !== 1) throw new Error("Cannot confirm branch rename. Check the previous branch.");
    }
    if (previousHead) {
        for (const sha of new Set([attempt.baseSha, previousHead])) {
            if (!isValidGitOid(sha) || !(await git(path, "merge-base", "--is-ancestor", sha, tree.head)).ok) {
                throw new Error("Inconsistent worker history.");
            }
        }
    }
    assertScopedFiles(path, pin.required);
    for (const input of pin.required) {
        if (!existsSync(join(path, input))) throw new Error(`Missing worker input '${input}'.`);
    }
    if (!previousHead && pin.required.length &&
        !(await git(path, "--literal-pathspecs", "diff", "--quiet", attempt.baseSha, "--", ...pin.required)).ok) {
        throw new Error("Worker inputs differ from the launch pin.");
    }
    return { worktreePath: path, branch: tree.branch, headSha: tree.head };
}
