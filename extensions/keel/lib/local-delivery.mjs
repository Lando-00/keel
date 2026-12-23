import { existsSync } from "node:fs";
import { join } from "node:path";
import { canonicalComparePath, runCommand } from "./command.mjs";
import { pathsOutsideFence } from "./fencing.mjs";
import { missingChecks, showCommand } from "./checks.mjs";
import { fingerprintLocal, formatHandoff, localEvidence, localEvidenceStatus, reusableEvidence, retryDecision, untestedInCommit } from "./evidence.mjs";
import { normalizeRecord, transition } from "./state-machine.mjs";

export function recordRetry(slice, record, request) {
    const { expectedRevision, attemptId, hypothesis, evidenceDigest } = request;
    const next = transition(record, { type: "update", expectedRevision, attemptId });
    if (evidenceDigest !== undefined && !/^[a-f0-9]{64}$/i.test(evidenceDigest)) {
        throw new Error("Supply a SHA-256 evidence digest or a changed hypothesis.");
    }
    const history = record.retries ?? [];
    const decision = retryDecision({ history, hypothesis, evidenceDigest, maxFixRounds: slice.maxFixRounds });
    if (!decision.allowed) throw new Error(decision.reason);
    return { ...next, retries: [...history, { attemptId, hypothesis, evidenceDigest }] };
}

async function descends(cwd, ancestor, sha) {
    if (!ancestor || !sha) return false;
    if (ancestor === sha) return true;
    return (await runCommand("git", ["--no-optional-locks", "merge-base", "--is-ancestor", ancestor, sha], { cwd })).ok;
}

async function rev(cwd, name) {
    const result = await runCommand("git", ["--no-optional-locks", "rev-parse", "--verify", "--quiet", name], { cwd });
    return result.ok ? result.stdout.trim() : null;
}

async function mergeBase(cwd, a, b) {
    const result = await runCommand("git", ["--no-optional-locks", "merge-base", a, b], { cwd });
    return result.ok ? result.stdout.trim() : null;
}

async function sameTree(cwd, a, b) {
    const tree = a && b && await rev(cwd, `${a}^{tree}`);
    return Boolean(tree) && tree === await rev(cwd, `${b}^{tree}`);
}

/** The commit a local ticket's changes are measured from. It follows a rebase or merge onto newer work. */
export async function localBase({ cwd, record, baseBranch }) {
    const pinned = record.attempt.baseSha;
    const parent = record.attempt.baseBranch;
    const stacked = parent !== baseBranch;
    const [head, tip, target] = await Promise.all([rev(cwd, "HEAD^{commit}"),
        rev(cwd, `refs/heads/${parent}^{commit}`), rev(cwd, `refs/heads/${baseBranch}^{commit}`)]);
    const moved = () => new Error(`${parent} changed after this ticket started from it. Rebase onto ${parent} (git rebase --onto ${parent} ${pinned.slice(0, 7)}), then run done again.`);
    let base = await descends(cwd, pinned, head) ? pinned : null;
    if (tip && tip !== pinned) {
        const shared = await mergeBase(cwd, tip, head);
        if (shared === tip && tip !== head) base = tip;
        // A reworded parent commit has the same files, so the work is still built on what was finished.
        else if (stacked && shared !== tip && !await sameTree(cwd, tip, base)) throw moved();
        else if (!stacked && shared !== head && await descends(cwd, base ?? shared, shared)) base = shared;
    }
    if (stacked && target) {
        const shared = await mergeBase(cwd, target, head);
        if (shared !== head && await descends(cwd, base ?? shared, shared)) base = shared;
    }
    if (!base) throw new Error(`This branch is no longer built on ${parent} at ${pinned.slice(0, 7)}. Rebase it onto ${parent}, then run done again.`);
    // Once the branch itself is merged, keep measuring from where the finished work began.
    return record.localCompletion && tip && await descends(cwd, head, tip) ? record.localCompletion.baseSha : base;
}

// Local work may be committed on its own branch. It is never pushed.
function sameCheckout(record, observation) {
    return Boolean(observation?.worktreePath && record.worktreePath && record.branch &&
        canonicalComparePath(observation.worktreePath) === canonicalComparePath(record.worktreePath) &&
        observation.branch === record.branch && !observation.problems?.length);
}

/** Says whether each planned check was seen passing on this exact source, or only reported. */
export function checkSource(strategy, slice, record, digest) {
    const missing = missingChecks(slice, record.runs, digest);
    const seen = record.runs?.some(run => run.exitCode === 0 && run.digest === digest) === true;
    if (!missing.length && seen) return "observed";
    if (strategy?.proof !== "observed" || record.attempt?.preflight?.launchMode === "remote") return "reported";
    const commands = missing.map(argv => `  check -- ${showCommand(argv)}`).join("\n");
    throw new Error(`Keel has not seen these checks pass on the current files. Run each with the Keel CLI from the ticket checkout, then finish again:\n${commands}`);
}

// Git skips files marked skip-worktree or assume-unchanged, so compare those directly.
async function hiddenEdits(cwd) {
    const listed = await runCommand("git", ["--no-optional-locks", "ls-files", "-v", "-z"], { cwd });
    if (!listed.ok || listed.stdoutTruncated) throw new Error("Cannot read the Git index. Inspect the checkout.");
    const flagged = listed.stdout.split("\0").filter(line => /^[a-zS] /.test(line)).map(line => line.slice(2))
        .filter(path => existsSync(join(cwd, path)));
    if (!flagged.length) return [];
    const input = flagged.map(path => `${path}\n`).join("");
    const [actual, staged] = await Promise.all([
        runCommand("git", ["hash-object", "--stdin-paths"], { cwd, input }),
        runCommand("git", ["--no-optional-locks", "ls-files", "--stage", "-z"], { cwd }),
    ]);
    const index = new Map(staged.stdout.split("\0").filter(Boolean).map(line => {
        const tab = line.indexOf("\t");
        return [line.slice(tab + 1), line.slice(0, tab).split(" ")[1]];
    }));
    const oids = actual.stdout.trim().split(/\r?\n/);
    if (!actual.ok || oids.length !== flagged.length) return flagged;
    return flagged.filter((path, i) => index.get(path) !== oids[i]);
}

export async function outsideChanges(cwd, slice, baseSha) {
    const paths = [];
    for (const args of [
        ["diff", "--no-renames", "--name-only", "-z", baseSha, "--"],
        ["ls-files", "-z", "--others", "--exclude-standard"],
    ]) {
        const result = await runCommand("git", ["--no-optional-locks", ...args], { cwd });
        if (!result.ok || result.stdoutTruncated || result.stdout.includes("\uFFFD") ||
            (result.stdout && !result.stdout.endsWith("\0"))) {
            throw new Error("Cannot establish local file ownership. Inspect the checkout.");
        }
        if (result.stdout) paths.push(...result.stdout.slice(0, -1).split("\0"));
    }
    return pathsOutsideFence(slice, [...new Set([...paths, ...await hiddenEdits(cwd)])]);
}

export async function finishLocal(slice, record, observation, request, { strategy, storeDir, baseBranch, needsCommit = [] } = {}) {
    const { attemptId, expectedRevision } = request;
    if (!attemptId || record.attempt?.id !== attemptId || record.revision !== expectedRevision) {
        throw new Error("Another update changed this ticket. Read its current attempt and revision, then finish again.");
    }
    if (record.pr !== "none" || record.verification === "passed") throw new Error("This ticket already has a PR result, so it cannot finish as local work.");
    if (!sameCheckout(record, observation)) {
        const problem = observation?.problems?.length ? ` (${observation.problems.join(", ")})` : "";
        throw new Error(`The ticket's checkout is not on its branch${problem}. Expected ${record.branch ?? "a branch"} in ${record.worktreePath ?? "a linked checkout"}.`);
    }
    const cwd = observation.worktreePath;
    const baseSha = await localBase({ cwd, record, baseBranch });
    const previous = record.localCompletion;
    const proof = await localEvidence({ cwd, storeDir, slice, baseSha, attemptId, proof: request, previous });
    proof.checksSource = checkSource(strategy, slice, record, proof.digest);
    // Repeating a finished report is harmless, even beside someone's unrelated edits.
    if (observation.dirty !== false && reusableEvidence(previous, proof)) return record;
    const outside = await outsideChanges(cwd, slice, baseSha);
    if (outside.length) throw new Error(`Local changes outside the file fence: ${outside.join(", ")}`);
    const committed = observation.dirty === false && observation.headSha !== baseSha;
    const uncommitted = committed ? await untestedInCommit({ cwd, slice, manifest: (await fingerprintLocal({ cwd, slice, baseSha })).manifest }) : [];
    proof.headSha = committed && !uncommitted.length ? observation.headSha : null;
    if (reusableEvidence(previous, proof) && (previous.headSha ?? null) === proof.headSha) return record;
    if (needsCommit.length && !proof.headSha) {
        const files = uncommitted.length ? ` Git is not tracking the finished version of: ${uncommitted.join(", ")}.` : "";
        throw new Error(`${needsCommit.join(", ")} builds on this ticket. Commit the finished files on this branch, then finish again. Do not push.${files}`);
    }
    const next = previous && record.implementation === "done" && record.attempt.releasedAt
        ? { ...record, revision: record.revision + 1 }
        : transition(record, { type: "finish", attemptId, expectedRevision }, { now: new Date().toISOString() });
    const handoff = formatHandoff({
        ...proof, limits: request.limits ?? "Local only, no PR verification", decisions: request.decisions ?? "None reported",
    });
    return normalizeRecord({ ...next, localCompletion: proof, handoff });
}

async function observeCompletion({ ws, slice, record, observed, storeDir, repo, target }) {
    const done = record.localCompletion;
    const stale = { localStatus: "stale" };
    const landed = { localStatus: "current", localLanded: true, localReady: true };
    if (done.status !== "current") return stale;
    if (done.checksSource === "observed" && missingChecks(slice, record.runs, done.digest).length) return stale;
    const head = observed.headSha;
    // The merged branch must hold exactly what was tested. Later commits on it were not.
    if (done.headSha && repo) {
        const merged = await descends(repo, done.headSha, target);
        if (!head) return merged ? landed : stale;
        if (await sameTree(repo, done.headSha, head) && (merged || await descends(repo, head, target))) return landed;
    }
    if (!sameCheckout(record, observed)) return stale;
    const cwd = observed.worktreePath;
    const status = await localEvidenceStatus({ cwd, storeDir, slice, baseSha: done.baseSha, attemptId: record.attempt.id, localCompletion: done });
    if (status !== "current") return { localStatus: status };
    const changes = await runCommand("git", ["--no-optional-locks", "diff", "--no-renames", "--name-only", "-z", done.baseSha, "HEAD", "--"], { cwd });
    if (!changes.ok || changes.stdoutTruncated) throw new Error("Cannot read the ticket's commits.");
    const unowned = pathsOutsideFence(slice, changes.stdout.split("\0").filter(Boolean));
    const clean = observed.dirty === false && head !== done.baseSha && !unowned.length &&
        !(await untestedInCommit({ cwd, slice, manifest: (await fingerprintLocal({ cwd, slice, baseSha: done.baseSha })).manifest })).length;
    if (clean && await descends(cwd, head, target)) return landed;
    if (unowned.length || await localBase({ cwd, record, baseBranch: ws.baseBranch }) !== done.baseSha) return stale;
    return { localStatus: "current", localReady: clean,
        ...(observed.dirty ? { unrelatedPaths: await outsideChanges(cwd, slice, done.baseSha) } : {}) };
}

export async function observeLocal(ws, observations, storeDir) {
    for (const slice of ws.strategy?.slices ?? []) {
        const record = ws.sliceRecords[slice.sliceId];
        const observed = observations.slices[slice.sliceId];
        if (!observed) continue;
        const { source, sourceDigest } = record?.checks ?? {};
        if (record?.verification === "passed" && record.pr !== "merged" && source === "observed" && sourceDigest) {
            const missing = missingChecks(slice, record.runs, sourceDigest);
            if (missing.length) observed.checksOutdated = missing.map(showCommand);
        }
        if (!record?.localCompletion) continue;
        try {
            Object.assign(observed, await observeCompletion({ ws, slice, record, observed, storeDir,
                repo: record.attempt?.preflight?.repoRoot ?? observed.worktreePath, target: observations.baseSha }));
        } catch (error) {
            Object.assign(observed, { localStatus: "stale", evidenceProblem: error.message });
        }
    }
    return observations;
}