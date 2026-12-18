import { canonicalComparePath, runCommand } from "./command.mjs";
import { pathsOutsideFence } from "./fencing.mjs";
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

function sameCheckout(record, observation) {
    return observation?.worktreePath && record.worktreePath && record.branch &&
        canonicalComparePath(observation.worktreePath) === canonicalComparePath(record.worktreePath) &&
        observation.branch === record.branch && observation.baseSha === record.attempt?.baseSha &&
        observation.headSha === record.attempt?.baseSha && !observation.problems?.length;
}

async function outsideChanges(cwd, slice, baseSha) {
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
    return pathsOutsideFence(slice, paths);
}

export async function finishLocal(slice, record, observation, request) {
    const { attemptId, expectedRevision } = request;
    if (!attemptId || record.attempt?.id !== attemptId || record.revision !== expectedRevision ||
        record.pr !== "none" || record.verification === "passed" || !sameCheckout(record, observation)) {
        throw new Error("Local completion requires the current attempt, revision and pinned checkout without a PR.");
    }
    const cwd = observation.worktreePath;
    const baseSha = record.attempt.baseSha;
    const previous = record.localCompletion;
    const proof = await localEvidence({ cwd, slice, baseSha, attemptId, proof: request, previous });
    if (reusableEvidence(previous, proof)) return record;
    const outside = await outsideChanges(cwd, slice, baseSha);
    if (outside.length) throw new Error(`Local changes outside the file fence: ${outside.join(", ")}`);
    const next = previous?.status === "stale" && record.implementation === "done" && record.attempt.releasedAt
        ? { ...record, revision: record.revision + 1 }
        : transition(record, { type: "finish", attemptId, expectedRevision }, { now: new Date().toISOString() });
    const handoff = formatHandoff({
        ...proof, limits: request.limits ?? "Local only, no PR verification", decisions: request.decisions ?? "None reported",
    });
    return normalizeRecord({ ...next, localCompletion: proof, handoff });
}

export async function observeLocal(ws, observations) {
    for (const slice of ws.strategy?.slices ?? []) {
        const record = ws.sliceRecords[slice.sliceId];
        const observed = observations.slices[slice.sliceId];
        if (!record?.localCompletion || !observed) continue;
        observed.localStatus = "stale";
        if (!sameCheckout(record, observed)) continue;
        const cwd = observed.worktreePath;
        const baseSha = record.attempt.baseSha;
        try {
            const status = await localEvidenceStatus({
                cwd, slice, baseSha, attemptId: record.attempt.id, localCompletion: record.localCompletion,
            });
            if (observed.dirty) observed.unrelatedPaths = await outsideChanges(cwd, slice, baseSha);
            observed.localStatus = status;
        } catch (error) {
            observed.evidenceProblem = error.message;
        }
    }
    return observations;
}
