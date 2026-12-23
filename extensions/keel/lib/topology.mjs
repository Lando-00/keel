import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

import { assertValidSlug, canonicalComparePath, runCommand, toToolPath } from "./command.mjs";

function nativePath(p) {
    const cleaned = toToolPath(p);
    if (!existsSync(cleaned)) return resolve(cleaned);
    try {
        return toToolPath(realpathSync.native(cleaned));
    } catch {
        return resolve(cleaned);
    }
}

/**
 * Parses `git worktree list --porcelain -z` output into structured worktree records.
 * In Git's porcelain stream, the first entry is always the main worktree (or bare repo).
 */
export function parsePorcelainWorktrees(rawBufferOrString) {
    const raw = Buffer.isBuffer(rawBufferOrString)
        ? rawBufferOrString.toString("utf8")
        : String(rawBufferOrString || "");
    const tokens = raw.split("\0");
    const entries = [];
    let current = null;

    for (const token of tokens) {
        if (token === "") {
            if (current) {
                entries.push(current);
                current = null;
            }
            continue;
        }
        if (token.startsWith("worktree ")) {
            if (current) entries.push(current);
            current = {
                path: nativePath(token.slice("worktree ".length)),
                head: null,
                branch: null,
                bare: false,
                detached: false,
                locked: false,
                prunable: false,
            };
            continue;
        }
        if (!current) continue;
        if (token.startsWith("HEAD ")) {
            current.head = token.slice("HEAD ".length).trim();
        } else if (token.startsWith("branch ")) {
            const fullRef = token.slice("branch ".length).trim();
            current.branchFullRef = fullRef;
            current.branch = fullRef.startsWith("refs/heads/")
                ? fullRef.slice("refs/heads/".length)
                : fullRef;
        } else if (token === "bare") {
            current.bare = true;
        } else if (token === "detached") {
            current.detached = true;
        } else if (token === "locked" || token.startsWith("locked ")) {
            current.locked = true;
        } else if (token === "prunable" || token.startsWith("prunable ")) {
            current.prunable = true;
        }
    }
    if (current) entries.push(current);
    return entries;
}

// One command asks this many times. Where a repository lives does not change meanwhile, but its worktrees can.
const IDENTITY_MS = 5_000;
const identities = new Map();

function recent(startDir) {
    const known = identities.get(startDir);
    if (!known || Date.now() - known.at >= IDENTITY_MS) return null;
    // Someone may have created a repository inside this one since then.
    const moved = existsSync(join(startDir, ".git")) !== (canonicalComparePath(startDir) === canonicalComparePath(known.identity.currentCheckoutRoot));
    return moved ? null : known;
}

/** Where this repository lives, without its worktrees. Use resolveRepoTopology when you need those. */
export async function resolveRepoIdentity(cwd = process.cwd()) {
    const known = recent(toToolPath(cwd));
    if (known) return known.identity;
    const { worktrees, ...identity } = await resolveRepoTopology(cwd);
    return identity;
}

/**
 * Resolves repository topology from any directory (main checkout, subfolder,
 * linked worktree, or repo created with `--separate-git-dir`).
 */
export async function resolveRepoTopology(cwd = process.cwd()) {
    const startDir = toToolPath(cwd);
    const known = recent(startDir);
    if (known) {
        const list = await runCommand("git", ["worktree", "list", "--porcelain", "-z"], { cwd: startDir });
        if (list.ok) return { ...known.identity, worktrees: parsePorcelainWorktrees(list.stdout) };
    }
    identities.delete(startDir);
    const topology = await readTopology(startDir);
    if (topology.isGitRepo && !topology.isBare) {
        const { worktrees, ...identity } = topology;
        if (identities.size > 100) identities.clear();
        identities.set(startDir, { at: Date.now(), identity });
    }
    return topology;
}

async function readTopology(startDir) {
    const [rev, top, wtList, defaultBranch] = await Promise.all([
        runCommand("git", ["rev-parse", "--git-dir", "--git-common-dir", "--is-bare-repository"], { cwd: startDir }),
        runCommand("git", ["rev-parse", "--show-toplevel"], { cwd: startDir }),
        runCommand("git", ["worktree", "list", "--porcelain", "-z"], { cwd: startDir }),
        detectDefaultBranch(startDir),
    ]);
    if (!rev.ok) {
        const stderrText = (rev.stderr || rev.error || "").trim();
        if (/cannot use bare repository/i.test(stderrText)) {
            const resolvedBare = nativePath(startDir);
            const repoName = basename(resolvedBare).replace(/\.git$/i, "") || "repo";
            const hash = createHash("sha256")
                .update(canonicalComparePath(resolvedBare))
                .digest("hex")
                .slice(0, 8);
            return {
                isGitRepo: true,
                isBare: true,
                cwd: startDir,
                mainRepoRoot: null,
                currentCheckoutRoot: null,
                commonGitDir: resolvedBare,
                repoName,
                worktreesDir: null,
                repoKey: `${repoName.toLowerCase().replace(/[^a-z0-9._-]+/g, "-")}--${hash}`,
                defaultBranch: "main",
                worktrees: [],
            };
        }
        return {
            isGitRepo: false,
            cwd: startDir,
            error: stderrText || "Not a git repository",
        };
    }

    const lines = rev.stdout.trim().split(/\r?\n/);
    const rawGitDir = lines[0] || "";
    const rawCommonDir = lines[1] || "";
    const isBareFlag = lines[2] === "true";

    const resolvedGitDir = nativePath(
        isAbsolute(rawGitDir) ? rawGitDir : resolve(startDir, rawGitDir),
    );
    const resolvedCommonDir = nativePath(
        isAbsolute(rawCommonDir) ? rawCommonDir : resolve(startDir, rawCommonDir),
    );

    let currentCheckoutRoot = null;
    if (!isBareFlag) {

        if (top.ok && top.stdout.trim()) {
            currentCheckoutRoot = nativePath(top.stdout.trim());
        }
    }
    const inMainWorktree =
        !isBareFlag &&
        Boolean(currentCheckoutRoot) &&
        canonicalComparePath(resolvedGitDir) === canonicalComparePath(resolvedCommonDir);

    const worktrees = wtList.ok ? parsePorcelainWorktrees(wtList.stdout) : [];
    const primaryEntry = worktrees[0] || null;
    const isBare = Boolean(primaryEntry?.bare || (isBareFlag && !primaryEntry));

    let mainRepoRoot = null;
    if (!isBare) {
        if (inMainWorktree) {
            mainRepoRoot = currentCheckoutRoot;
        } else if (
            primaryEntry?.path &&
            canonicalComparePath(primaryEntry.path) !== canonicalComparePath(resolvedCommonDir)
        ) {
            mainRepoRoot = primaryEntry.path;
        } else {
            const cfgWt = await runCommand("git", ["config", "--get", "core.worktree"], {
                cwd: startDir,
            });
            mainRepoRoot =
                cfgWt.ok && cfgWt.stdout.trim()
                    ? nativePath(resolve(resolvedCommonDir, cfgWt.stdout.trim()))
                    : currentCheckoutRoot;
        }
    }

    const repoName = mainRepoRoot
        ? basename(mainRepoRoot)
        : basename(resolvedCommonDir).replace(/\.git$/i, "") || "repo";

    const worktreesDir = mainRepoRoot
        ? join(dirname(mainRepoRoot), `${repoName}.worktrees`)
        : null;

    const keySource = canonicalComparePath(mainRepoRoot || resolvedCommonDir);
    const hash = createHash("sha256").update(keySource).digest("hex").slice(0, 8);
    const safeStem = repoName.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");

    return {
        isGitRepo: true,
        isBare,
        cwd: startDir,
        mainRepoRoot,
        currentCheckoutRoot,
        commonGitDir: resolvedCommonDir,
        repoName,
        worktreesDir,
        repoKey: `${safeStem}--${hash}`,
        defaultBranch,
        worktrees,
    };
}

async function detectDefaultBranch(cwd) {
    const sym = await runCommand(
        "git",
        ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
        { cwd },
    );
    if (sym.ok && sym.stdout.trim()) {
        const ref = sym.stdout.trim();
        return ref.startsWith("origin/") ? ref.slice("origin/".length) : ref;
    }
    for (const candidate of ["main", "master"]) {
        const probe = await runCommand(
            "git",
            ["show-ref", "--verify", "--quiet", `refs/heads/${candidate}`],
            { cwd },
        );
        if (probe.ok) return candidate;
    }
    const cur = await runCommand("git", ["branch", "--show-current"], { cwd });
    return cur.ok && cur.stdout.trim() ? cur.stdout.trim() : "main";
}

/**
 * Computes `<parentOfMainRepo>\<repoName>.worktrees\<slug>` and enforces the
 * sibling-worktree convention even when called from inside an existing worktree.
 */
export function resolveSiblingWorktreePath(topology, slug) {
    if (!topology?.isGitRepo) {
        throw new Error("Cannot resolve a sibling worktree outside a git repository.");
    }
    if (topology.isBare || !topology.mainRepoRoot || !topology.worktreesDir) {
        throw new Error(
            "Bare repositories have no main checkout directory to anchor '<project>.worktrees/<slug>'.",
        );
    }
    const validSlug = assertValidSlug(slug, "worktree slug");
    const target = resolve(topology.worktreesDir, validSlug);
    const expectedParent = canonicalComparePath(topology.worktreesDir);
    const actualParent = canonicalComparePath(dirname(target));
    if (expectedParent !== actualParent) {
        throw new Error(`Worktree path '${target}' escaped '${topology.worktreesDir}'.`);
    }
    return target;
}

export function isCompliantSiblingWorktree(topology, worktreePath) {
    if (!topology?.worktreesDir || !worktreePath) return false;
    const compareTarget = canonicalComparePath(worktreePath);
    const compareMain = topology.mainRepoRoot ? canonicalComparePath(topology.mainRepoRoot) : "";
    if (compareTarget === compareMain) return true;
    const compareParent = canonicalComparePath(dirname(toToolPath(worktreePath)));
    return compareParent === canonicalComparePath(topology.worktreesDir);
}
