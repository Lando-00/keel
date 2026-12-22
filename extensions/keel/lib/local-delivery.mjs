import { existsSync } from "node:fs";
import { join } from "node:path";
import { canonicalComparePath, runCommand } from "./command.mjs";
import { pathsOutsideFence } from "./fencing.mjs";
import { missingChecks, showCommand } from "./checks.mjs";
import { formatHandoff, localEvidence, localEvidenceStatus, reusableEvidence, retryDecision } from "./evidence.mjs";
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

// Local work may be committed on its own branch. It is never pushed.
async function sameCheckout(record, observation) {
    return Boolean(observation?.worktreePath && record.worktreePath && record.branch &&
        canonicalComparePath(observation.worktreePath) === canonicalComparePath(record.worktreePath) &&
        observation.branch === record.branch && !observation.problems?.length &&
        await descends(observation.worktreePath, record.attempt?.baseSha, observation.headSha));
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

export async function finishLocal(slice, record, observation, request, { strategy, storeDir, needsCommit = [] } = {}) {
    const { attemptId, expectedRevision } = request;
    if (!attemptId || record.attempt?.id !== attemptId || record.revision !== expectedRevision ||
        record.pr !== "none" || record.verification === "passed" ||
        observation?.baseSha !== record.attempt?.baseSha || !await sameCheckout(record, observation)) {
        throw new Error("Local completion requires the current attempt, revision and pinned checkout without a PR.");
    }
    const cwd = observation.worktreePath;
    const baseSha = record.attempt.baseSha;
    const previous = record.localCompletion;
    const proof = await localEvidence({ cwd, storeDir, slice, baseSha, attemptId, proof: request, previous });
    proof.checksSource = checkSource(strategy, slice, record, proof.digest);
    proof.headSha = observation.dirty === false && observation.headSha !== baseSha ? observation.headSha : null;
    if (reusableEvidence(previous, proof)) return record;
    const outside = await outsideChanges(cwd, slice, baseSha);
    if (outside.length) throw new Error(`Local changes outside the file fence: ${outside.join(", ")}`);
    if (needsCommit.length && !proof.headSha) {
        throw new Error(`${needsCommit.join(", ")} builds on this ticket. Commit the finished files on this branch, then finish again. Do not push.`);
    }
    const next = previous?.status === "stale" && record.implementation === "done" && record.attempt.releasedAt
        ? { ...record, revision: record.revision + 1 }
        : transition(record, { type: "finish", attemptId, expectedRevision }, { now: new Date().toISOString() });
    const handoff = formatHandoff({
        ...proof, limits: request.limits ?? "Local only, no PR verification", decisions: request.decisions ?? "None reported",
    });
    return normalizeRecord({ ...next, localCompletion: proof, handoff });
}

export async function observeLocal(ws, observations, storeDir) {
    for (const slice of ws.strategy?.slices ?? []) {
        const record = ws.sliceRecords[slice.sliceId];
        const observed = observations.slices[slice.sliceId];
        if (!record?.localCompletion || !observed) continue;
        observed.localStatus = "stale";
        const baseSha = record.attempt?.baseSha;
        const repo = record.attempt?.preflight?.repoRoot ?? observed.worktreePath;
        const provenHead = record.localCompletion.status === "current" ? record.localCompletion.headSha : null;
        if (provenHead && repo && await descends(repo, provenHead, observations.baseSha)) {
            // The tested commit is already in the base branch, so the checkout may be gone.
            Object.assign(observed, { localStatus: "current", localLanded: true, localReady: true });
            continue;
        }
        if (observed.baseSha !== baseSha || !await sameCheckout(record, observed)) continue;
        const cwd = observed.worktreePath;
        try {
            const status = await localEvidenceStatus({
                cwd, storeDir, slice, baseSha, attemptId: record.attempt.id, localCompletion: record.localCompletion,
            });
            if (observed.dirty) observed.unrelatedPaths = await outsideChanges(cwd, slice, baseSha);
            observed.localStatus = status;
            observed.localReady = status === "current" && observed.dirty === false && observed.headSha !== baseSha;
        } catch (error) {
            observed.evidenceProblem = error.message;
        }
    }
    return observations;
}
