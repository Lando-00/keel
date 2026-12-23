import { existsSync } from "node:fs";

import { assertValidGitRef, canonicalComparePath, isValidGitOid, isValidGitRef, runCommand } from "./command.mjs";
import { resolveRepoTopology } from "./topology.mjs";
import { provenanceDrift } from "./provenance.mjs";

function git(cwd, ...args) {
    return runCommand("git", ["--no-optional-locks", "--no-lazy-fetch", ...args], { cwd });
}

async function branchTip(cwd, branch, problems, label, remote = false) {
    try {
        assertValidGitRef(branch);
    } catch {
        problems.push(`invalid_${label}_ref`);
        return null;
    }
    const prefix = remote ? "refs/remotes/origin/" : "refs/heads/";
    const result = await git(cwd, "rev-parse", "--verify", "--quiet", `${prefix}${branch}^{commit}`);
    if (result.ok && isValidGitOid(result.stdout)) return result.stdout.trim();
    if (result.code !== 1) problems.push(`${label}_unknown`);
    return null;
}

async function landing(cwd, landedSha, baseSha, problems) {
    if (!landedSha) return null;
    if (isValidGitOid(landedSha) && baseSha) {
        const result = await git(cwd, "merge-base", "--is-ancestor", landedSha, baseSha);
        if (result.ok) return true;
        if (result.code === 1 && !result.timedOut) return false;
    }
    problems.push("landing_unknown");
    return null;
}

async function inspectTree(tree, problems) {
    if (tree.prunable || !existsSync(tree.path)) {
        problems.push(tree.prunable ? "prunable_worktree" : "missing_worktree");
        return null;
    }
    if (tree.detached) problems.push("detached_head");
    const status = await git(tree.path, "status", "--porcelain", "--untracked-files=normal");
    if (status.ok) return status.stdout.length > 0;
    problems.push("status_unknown");
    return null;
}

function merged(rec) {
    return rec.pr === "merged" || rec.state === "merged";
}

function byPath(a, b) {
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/** `claimed` lists checkouts and branches that belong to other workstreams in this repository. */
export async function observeGit({ cwd = process.cwd(), ws, claimed = [] }) {
    const topology = await resolveRepoTopology(cwd);
    if (!topology.isGitRepo) throw new Error(topology.error);
    const trees = topology.worktrees.filter((tree) => !tree.bare);
    const byCheckout = new Map(trees.map((tree) => [canonicalComparePath(tree.path), tree]));
    const matched = new Set();
    const baseProblems = [];
    const baseSha = await branchTip(cwd, ws.baseBranch, baseProblems, "target");
    const slices = {};
    for (const { sliceId } of ws.strategy?.slices ?? []) {
        const rec = ws.sliceRecords?.[sliceId] ?? {};
        const targetBranch = rec.attempt?.baseBranch ?? rec.targetBranch ?? rec.baseBranch ?? ws.baseBranch;
        const onBase = targetBranch === ws.baseBranch;
        const problems = onBase ? [...baseProblems] : [];
        const targetSha = onBase ? baseSha : await branchTip(cwd, targetBranch, problems, "target");
        if (!targetSha && !merged(rec) && !problems.length) problems.push("missing_target_branch");
        if (rec.attempt?.preflight?.launchMode === "remote") {
            slices[sliceId] = {
                branch: rec.branch ?? null, targetBranch, baseSha: targetSha, headSha: null,
                publishedSha: null, worktreePath: null, dirty: null, problems,
                landingConfirmed: await landing(cwd, rec.landedSha, baseSha, problems),
            };
            continue;
        }

        const recordedTree = byCheckout.get(canonicalComparePath(rec.worktreePath ?? rec.attempt?.preflight?.worktreePath));
        const tree = recordedTree ?? trees.find((wt) => rec.branch && wt.branch === rec.branch);
        if (tree) matched.add(tree);
        if (rec.worktreePath && !recordedTree && !merged(rec)) problems.push("missing_worktree");
        if (tree?.branch && rec.branch && tree.branch !== rec.branch) problems.push("branch_mismatch");
        const ref = rec.branch ?? tree?.branch;
        const local = ref ? await branchTip(cwd, ref, problems, "branch") : null;
        const valid = ref && !problems.includes("invalid_branch_ref");
        if (valid && !local && !merged(rec) && !problems.includes("branch_unknown")) {
            problems.push("missing_branch");
        }
        const publishedSha = valid ? await branchTip(cwd, ref, problems, "published", true) : null;
        const dirty = tree ? await inspectTree(tree, problems) : null;
        const headSha = tree ? tree.head : local;
        if (tree && (!isValidGitOid(headSha) || /^0+$/.test(headSha))) problems.push("head_unknown");
        slices[sliceId] = {
            branch: tree ? tree.branch : ref ?? null,
            targetBranch: targetBranch ?? null,
            baseSha: targetSha,
            headSha: problems.includes("head_unknown") ? null : headSha,
            publishedSha,
            landingConfirmed: await landing(cwd, rec.landedSha, baseSha, problems),
            dirty,
            worktreePath: tree?.path ?? null,
            problems,
        };
    }
    // A retired attempt's checkout is known work kept for reference, not an orphan.
    for (const rec of Object.values(ws.sliceRecords ?? {})) {
        for (const attempt of [rec?.attempt, ...(rec?.previousAttempts ?? [])]) {
            const kept = attempt?.left && (trees.find(tree => tree.branch && tree.branch === attempt.left.branch) ??
                byCheckout.get(canonicalComparePath(attempt.left.worktreePath)));
            if (kept) matched.add(kept);
        }
    }
    const others = new Set(claimed.filter(Boolean));
    const unmatchedWorktrees = [];
    for (const tree of trees) {
        if (others.has(tree.branch) || others.has(canonicalComparePath(tree.path))) continue;
        if (tree.path === topology.mainRepoRoot || matched.has(tree) || !tree.branch?.startsWith("keel/")) continue;
        const problems = [];
        const dirty = await inspectTree(tree, problems);
        // A crash can leave a checkout nobody used. It holds no work, so it needs no attention.
        const empty = dirty === false && !problems.length && Boolean(baseSha) &&
            (await git(cwd, "merge-base", "--is-ancestor", tree.head, baseSha)).ok;
        unmatchedWorktrees.push({ path: tree.path, branch: tree.branch, headSha: tree.head, dirty, problems, ...(empty ? { empty } : {}) });
    }
    return { baseSha, slices, unmatchedWorktrees: unmatchedWorktrees.sort(byPath) };
}

function matches(evidence, sliceId, attemptId) {
    return evidence && (evidence.attemptId == null || evidence.attemptId === attemptId) &&
        (evidence.sliceId == null || evidence.sliceId === sliceId);
}

function classifyWorker(sliceId, rec, obs, candidates, pr, recordedPr, add) {
    const attemptId = rec.attempt?.id;
    const childSessionId = rec.childSessionId ?? null;
    const recorded = { attemptId: attemptId ?? null, childSessionId };
    const confirm = (observed) => add("confirm_worker", recorded, observed,
        "Keep reservations. Confirm the worker identity and status before resuming.");
    if (rec.attempt?.releasedAt) return;
    if (!attemptId) {
        if (rec.state === "in_progress" && !childSessionId) confirm("unknown");
        return;
    }
    if (obs.problems?.includes("detached_head")) return confirm("detached_head");
    if (!Array.isArray(candidates) || !candidates.length) return confirm("unknown");
    if (candidates.length !== 1) return confirm("ambiguous");
    const worker = candidates[0];
    if (!matches(worker, sliceId, attemptId)) return confirm("unknown");
    if (worker.deliveryKey && worker.deliveryKey !== rec.attempt?.delivery?.key) return confirm("identity_mismatch");
    const { sessionId = null, status = null } = worker;
    if (childSessionId && sessionId !== childSessionId) return confirm({ sessionId, status });
    if (status === "stopped" || status === "failed_launch") {
        add("release_claim", recorded, { sessionId, status },
            "Release this attempt's reservations. Preserve the branch and changes for retry.");
        return;
    }
    if (!["running", "idle"].includes(status) || typeof sessionId !== "string" || !sessionId.trim()) {
        return confirm({ sessionId, status });
    }
    const pin = rec.attempt.preflight;
    const rename = rec.branch && (obs.branch && rec.branch !== obs.branch || worker.branch && rec.branch !== worker.branch);
    const same = (a, b) => canonicalComparePath(a) === canonicalComparePath(b);
    if (pin?.launchMode === "remote") {
        if (worker.attemptId !== attemptId || worker.sliceId !== sliceId || worker.worktreePath ||
            worker.baseSha !== pin.pinnedSha || !same(worker.repoRoot, pin.repoRoot) ||
            (worker.branch !== undefined && !isValidGitRef(worker.branch)) || rename ||
            (worker.headSha && !rec.attempt.workerReady && worker.headSha !== pin.pinnedSha)) {
            return confirm("identity_mismatch");
        }
        if (!rec.attempt.workerReady) add("worker_proof_required", null, sessionId,
            "Confirm HEAD and required inputs on the remote worker before editing. Do not relaunch.");
    } else if (rename || pin?.requireCheckout || worker.repoRoot || worker.worktreePath || worker.baseSha) {
        if (!pin || worker.attemptId !== attemptId || worker.sliceId !== sliceId ||
            worker.baseSha !== rec.attempt.baseSha || !same(worker.repoRoot, pin.repoRoot) ||
            !worker.branch || !worker.worktreePath ||
            (rec.worktreePath && !same(worker.worktreePath, rec.worktreePath)) ||
            (pin.worktreePath && !same(worker.worktreePath, pin.worktreePath)) ||
            (obs.worktreePath && !same(worker.worktreePath, obs.worktreePath)) ||
            (obs.branch && obs.branch !== worker.branch) ||
            (worker.headSha && obs.headSha && worker.headSha !== obs.headSha) ||
            obs.problems?.some(problem => !["branch_mismatch", "missing_branch"].includes(problem))) {
            return confirm("identity_mismatch");
        }
    }
    if (rename) add("reattach_branch", rec.branch, worker.branch, "Confirm Git ancestry and attach this worker and branch together.");
    else if (!childSessionId || (pin?.launchMode === "remote" && !rec.branch && worker.branch)) {
        add("attach_session", null, sessionId, `Attach this session to attempt '${attemptId}'.`);
    } else if (worker.deliveryKey && ["pending", "uncertain"].includes(rec.attempt.delivery?.status)) {
        add("confirm_delivery", rec.attempt.delivery.status, sessionId, "Confirm the matching worker receipt without resending.");
    }
    if (status === "idle" && !["merged", "open"].includes(pr ?? recordedPr)) {
        add("idle_without_pr", childSessionId, { sessionId, pr },
            "Inspect the idle session and confirm PR status. Preserve its work.");
    }
}

function revisions(source) {
    return {
        targetBranch: source.targetBranch ?? null,
        baseSha: source.baseSha ?? null,
        headSha: source.headSha ?? null,
    };
}

function classifyVerdict(checks, obs, forge, add) {
    const verified = {
        targetBranch: checks.verifiedTargetBranch,
        baseSha: checks.verifiedBaseSha,
        headSha: checks.verifiedHeadSha,
    };
    const local = revisions(obs);
    const external = revisions(forge);
    const drift = Object.keys(verified).some((key) => verified[key] &&
        [local, external].some((source) => source[key] && source[key] !== verified[key]));
    if (drift) {
        add("verdict_drift", revisions(verified), { local, external },
            "Invalidate the verdict, refresh the target and head, and rerun verification.");
    } else if (Object.keys(verified).some((key) => verified[key] && !local[key])) {
        add("verdict_unknown", revisions(verified), local, "Refresh missing Git evidence before trusting the verdict.");
    }
}

function classifyCheckout(rec, obs, add) {
    for (const problem of obs.problems ?? []) {
        switch (problem) {
            case "missing_branch":
            case "branch_mismatch":
                add(problem, rec.branch, problem === "missing_branch" ? null : obs.branch,
                    "Inspect the branch and reattach the intended checkout. Preserve changes.");
                break;
            case "missing_worktree":
            case "prunable_worktree":
                add(problem, rec.worktreePath, obs.worktreePath, "Inspect and reattach the worktree. Preserve changes.");
                break;
            case "detached_head":
                add(problem, rec.branch, obs.headSha, "Keep reservations. Inspect detached HEAD before reattaching.");
                break;
            default:
                add(problem, null, null, "Inspect the unresolved Git evidence before resuming.");
        }
    }
    if (obs.dirty) add("dirty_worktree", null, obs.worktreePath, "Inspect and preserve uncommitted changes.");
}

export function reconcile(ws, observations, externalObservations = {}, runtime) {
    const findings = [];
    for (const { sliceId } of ws.strategy?.slices ?? []) {
        const rec = ws.sliceRecords?.[sliceId] ?? {};
        const obs = observations.slices?.[sliceId] ?? {};
        const add = (code, recorded, observed, nextAction) => findings.push({
            sliceId, code, recorded: recorded ?? null, observed: observed ?? null, nextAction,
        });
        if (merged(rec)) {
            if (obs.landingConfirmed === false || (rec.landedSha && obs.landingConfirmed == null)) {
                add("landing_unconfirmed", rec.landedSha, obs.landingConfirmed,
                    "Refresh the workstream base and confirm landed commit ancestry.");
            }
            continue;
        }
        const attemptId = rec.attempt?.id;
        const drift = provenanceDrift(rec.attempt?.provenance, runtime);
        if (drift.length) add("version_mismatch", rec.attempt.provenance, runtime,
            `Review changed runtime or settings before continuing: ${drift.join(", ")}.`);
        const { prs, sessions } = externalObservations;
        const evidence = (attemptId ? prs?.[attemptId] : null) ?? prs?.[sliceId];
        const forge = matches(evidence, sliceId, attemptId) ? evidence : {};
        const pr = ["none", "open", "closed", "merged"].includes(forge.status) ? forge.status : null;
        const recordedPr = rec.pr ?? (rec.state === "pr_open" || rec.prNumber || rec.prUrl ? "open" : "none");
        classifyWorker(sliceId, rec, obs, sessions?.[attemptId], pr, recordedPr, add);
        if (pr && pr !== recordedPr) {
            add("pr_status", recordedPr, pr, "Confirm delivery status separately from verification and landing.");
        }
        if (rec.checks) classifyVerdict(rec.checks, obs, forge, add);
        if (obs.evidenceProblem) {
            add("evidence_unreadable", null, obs.evidenceProblem, `Inspect local evidence: ${obs.evidenceProblem}`);
        }
        if (obs.checksOutdated) {
            add("checks_outdated", "passed", obs.checksOutdated, "Run the planned checks again in the ticket's checkout, then finish it with done.");
        }
        if (rec.localCompletion?.status === "current" && obs.localStatus === "stale") {
            add("local_drift", "current", "stale", "Recheck the checkout, local source and receipt. Do not redispatch.");
        }
        if (obs.localStatus === "current") {
            if (obs.unrelatedPaths?.length) add("unrelated_changes", null, obs.unrelatedPaths,
                `Preserve unrelated changes: ${obs.unrelatedPaths.join(", ")}.`);
        } else {
            classifyCheckout(rec, obs, add);
        }
    }
    const candidates = (observations.unmatchedWorktrees ?? []).filter((wt) => wt.branch?.startsWith("keel/"));
    for (const { path, branch, headSha, dirty, empty } of candidates.sort(byPath)) {
        findings.push({
            sliceId: null, code: "orphan_worktree", recorded: null,
            observed: { path, branch, headSha: headSha ?? null, dirty: dirty ?? null, ...(empty ? { empty } : {}) },
            nextAction: "Inspect this unmatched Keel worktree and confirm ownership. Preserve its contents.",
        });
    }
    return { workstream: ws.slug, findings };
}
