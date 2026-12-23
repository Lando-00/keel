import { isValidGitOid } from "./command.mjs";

const refFields = ["targetBranch", "baseSha", "headSha"];
const metadata = ["branch", "worktreePath", "childSessionId", "prNumber", "prUrl", "notes"];

function passing(checks, carveRequired) {
    return checks?.testsPassed === true && checks.codeReviewClean === true &&
        checks.fenceClean === true && (!carveRequired || checks.carveAuditClean === true);
}

function matches(record, live) {
    return typeof record.targetBranch === "string" && record.targetBranch.trim() !== "" &&
        isValidGitOid(record.baseSha) && isValidGitOid(record.headSha) &&
        refFields.every(key => record[key] === live[key]);
}

export function deriveLegacyState({ implementation, pr, verification, localCompletion }) {
    if (pr === "merged") return "merged";
    if (implementation === "blocked") return "blocked";
    if (verification === "passed") return "verified";
    if (pr === "open") return "pr_open";
    if (implementation === "done" && localCompletion) {
        return localCompletion.status === "current" ? "local_complete" : "local_stale";
    }
    return implementation === "planned" ? "planned" : "in_progress";
}

export function normalizeRecord(record) {
    const { state = "planned", attempt = null, revision = 0, landedSha = null } = record;
    const checks = { verifiedTargetBranch: null, fenceClean: null, ...record.checks };
    const pr = record.pr ?? (state === "merged" ? "merged" :
        state === "pr_open" || record.prNumber || record.prUrl ? "open" : "none");
    let implementation = record.implementation;
    if (!implementation) {
        if (pr === "merged" || state === "verified" || state === "pr_open") implementation = "done";
        else if (state === "planned" && (pr === "open" || attempt)) implementation = "in_progress";
        else implementation = state;
    }
    const targetBranch = record.targetBranch ?? attempt?.baseBranch ?? null;
    const result = { ...record, revision, attempt, landedSha, implementation, pr, targetBranch, checks };
    const tested = {
        targetBranch: checks.verifiedTargetBranch,
        baseSha: checks.verifiedBaseSha,
        headSha: checks.verifiedHeadSha,
    };
    const drift = refFields.some(key => tested[key] && result[key] && tested[key] !== result[key]);
    if (checks.staleAfterRebase || record.verification === "stale" || drift) {
        result.verification = "stale";
        checks.staleAfterRebase = true;
    } else if (record.verification === "failed" || checks.testsPassed === false ||
        checks.codeReviewClean === false || checks.fenceClean === false ||
        (record.carveRequired && checks.carveAuditClean === false)) {
        result.verification = "failed";
    } else {
        result.verification = passing(checks, record.carveRequired) && matches(tested, result)
            ? "passed" : "pending";
    }
    // Older versions left a stopped worker's ticket blocked for good. It can be tried again.
    if (implementation === "blocked" && !record.parked && pr === "none" && attempt?.releasedAt &&
        (attempt.workerStopped === true || attempt.delivery?.status === "failed") && !attempt.left) retireAttempt(result);
    result.state = deriveLegacyState(result);
    return result;
}

function invalidate(record) {
    record.checks.staleAfterRebase = true;
    record.verification = "stale";
}

export function recordDelivery(attempt, key, status) {
    const delivery = attempt?.delivery;
    if (!delivery || key !== delivery.key || !["confirmed", "failed", "uncertain"].includes(status)) {
        throw new Error("A matching deliveryKey and confirmed, failed or uncertain deliveryStatus are required.");
    }
    if (!["pending", "uncertain", status].includes(delivery.status)) {
        throw new Error("Cannot overwrite a final delivery receipt.");
    }
    return { ...attempt, delivery: { key, status } };
}

function verify(record, event, evidence, drift = false) {
    const carveRequired = evidence.carveRequired || record.carveRequired;
    if (!matches(event, evidence) || evidence.dirty === true) {
        if (drift) return;
        throw new Error("Verification requires explicit targetBranch, baseSha and headSha matching live refs.");
    }
    if (!passing(event.checks, carveRequired)) {
        if (drift) return;
        throw new Error("Passing tests, review, fence and any required carve audit are mandatory.");
    }
    record.checks = {
        ...record.checks,
        ...event.checks,
        carveAuditClean: event.checks.carveAuditClean ?? null,
        verifiedTargetBranch: event.targetBranch,
        verifiedBaseSha: event.baseSha,
        verifiedHeadSha: event.headSha,
        staleAfterRebase: false,
    };
    record.verification = "passed";
}

function timestamp(evidence) {
    if (!evidence.now) throw new Error("A caller-provided timestamp is required.");
    return evidence.now;
}

function reserve(record, event, evidence) {
    const id = event.attemptId;
    if (typeof id !== "string" || !id.trim() || !evidence.targetBranch?.trim() || !isValidGitOid(evidence.baseSha)) {
        throw new Error("Claim requires an attempt ID and a resolved base.");
    }
    if ((event.baseSha !== undefined && event.baseSha !== evidence.baseSha) ||
        (event.targetBranch !== undefined && event.targetBranch !== evidence.targetBranch)) {
        throw new Error("Claim conflicts with the resolved base.");
    }
    record.targetBranch = evidence.targetBranch;
    record.baseSha = evidence.baseSha;
    record.implementation = "in_progress";
    record.attempt = {
        id, baseBranch: record.targetBranch, baseSha: record.baseSha,
        claimedAt: timestamp(evidence), releasedAt: null,
    };
    record.revision++;
    record.state = deriveLegacyState(record);
    return { record, acquired: true };
}

const nonempty = value => typeof value === "string" && value.trim() !== "";

export function holdsReservation({ attempt, implementation, childSessionId }) {
    if (!attempt) return implementation === "in_progress" || (implementation !== "done" && Boolean(childSessionId));
    return !attempt.releasedAt || (attempt.workerStopped !== true &&
        ["pending", "uncertain"].includes(attempt.delivery?.status));
}

function validCondition(condition) {
    return ["human", "dependency", "external"].includes(condition?.type) && nonempty(condition.value);
}

function park(record, { reason, owner, condition }) {
    if (record.parked || !["planned", "in_progress", "blocked"].includes(record.implementation) ||
        (!record.attempt && record.implementation !== "planned")) {
        throw new Error("Only planned work or an unfinished attempt can park.");
    }
    if (!nonempty(reason) || !nonempty(owner) || !validCondition(condition)) {
        throw new Error("Parking requires a reason, owner and observable condition.");
    }
    record.parked = {
        reason: reason.trim(), owner: owner.trim(), condition: { type: condition.type, value: condition.value.trim() },
    };
    record.implementation = "blocked";
    if (record.verification === "passed") invalidate(record);
}

function unpark(record, active, evidence) {
    if (!active && holdsReservation(record)) {
        throw new Error("Confirm the worker stopped before reactivating unresolved ownership.");
    }
    const condition = record.parked?.condition;
    if (!validCondition(condition) || record.implementation !== "blocked" || !nonempty(evidence?.proof) ||
        evidence.type !== condition.type || evidence.value !== condition.value) {
        throw new Error("Unparking requires evidence for the parked condition.");
    }
    record.parkingHistory = [...(record.parkingHistory ?? []), {
        ...record.parked, proof: evidence.proof.trim(), revision: record.revision + 1, attemptId: record.attempt?.id ?? null,
    }];
    delete record.parked;
    record.implementation = active ? "in_progress" : record.pr === "open" ? "blocked" : "planned";
    if (!active && record.childSessionId) {
        record.attempt = { ...record.attempt, childSessionId: record.childSessionId };
        record.childSessionId = null;
    }
}

// The stopped worker's branch and checkout stay on disk. The next attempt gets its own.
function retireAttempt(next) {
    const { branch, worktreePath, childSessionId, headSha } = next;
    next.attempt = { ...next.attempt, left: {
        branch, worktreePath: worktreePath ?? next.attempt.preflight?.worktreePath ?? null, childSessionId, headSha,
    } };
    Object.assign(next, { implementation: "planned", branch: null, worktreePath: null, childSessionId: null,
        headSha: null, baseSha: null, targetBranch: null, verification: "pending",
        checks: { verifiedTargetBranch: null, fenceClean: null } });
}

export function transition(record, event, evidence = {}) {
    const next = normalizeRecord(record);
    const { type, attemptId, expectedRevision } = event;
    const active = next.attempt && next.attempt.releasedAt == null;
    const confirmingStop = type === "release" && !active && next.attempt?.id && holdsReservation(next);
    if (next.pr === "merged" && !confirmingStop) throw new Error("A merged slice is terminal.");
    if (type === "claim" && attemptId && (next.attempt?.id === attemptId ||
        next.previousAttempts?.some(attempt => attempt.id === attemptId))) {
        return { record: next, acquired: false };
    }
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision !== next.revision) {
        throw new Error("Missing or stale expectedRevision.");
    }
    if (event.state !== undefined) throw new Error("Use a transition, not a state override.");
    if (event.checks && type !== "verify" && type !== "update") {
        throw new Error("Only verify and update accept checks.");
    }
    if (type === "claim") {
        if (holdsReservation(next) || next.parked || next.state !== "planned") throw new Error("Can only claim planned work.");
        return reserve(next, event, evidence);
    }
    if (confirmingStop) {
        if (attemptId !== next.attempt.id || evidence.workerStopped !== true) {
            throw new Error("Confirm the stopped worker with its matching attemptId.");
        }
        next.attempt = { ...next.attempt, workerStopped: true, stoppedAt: timestamp(evidence) };
        next.revision++;
        return next;
    }
    if (active ? !attemptId || attemptId !== next.attempt.id : attemptId != null) {
        throw new Error("Missing or superseded attemptId.");
    }
    if (next.parked && !["unpark", "release", "attach", "invalidate"].includes(type)) {
        throw new Error("Unpark with condition evidence before continuing.");
    }
    const parking = type === "park" || type === "unpark";
    if (!active && !parking) {
        const delivery = ["pr_open", "pr_close", "verify", "invalidate", "merge"].includes(type);
        if (!next.attempt || next.implementation !== "done" || !(delivery || (type === "update" && evidence.coordinator === true))) {
            throw new Error("Worker writes require an active attempt.");
        }
    }
    if ((parking || next.parked) && [...refFields, ...metadata].some(key =>
        key !== "notes" && event[key] !== undefined && event[key] !== next[key] &&
        !(type === "attach" && next[key] == null))) {
        throw new Error("Cannot replace checkout or worker identity while parked.");
    }
    if (next.childSessionId && event.childSessionId !== undefined && event.childSessionId !== next.childSessionId) {
        throw new Error("Attempt already attached to another session.");
    }
    for (const key of metadata) {
        if (event[key] !== undefined) next[key] = event[key];
    }
    let drift = false;
    for (const key of refFields) {
        if (event[key] === undefined) continue;
        if (key === "targetBranch" ? !event[key]?.trim() : !isValidGitOid(event[key])) {
            throw new Error(`Invalid ${key}.`);
        }
        if (next[key] && next[key] !== event[key]) drift = true;
        next[key] = event[key];
    }
    if (drift) invalidate(next);
    switch (type) {
        case "park":
            park(next, event);
            break;
        case "unpark":
            unpark(next, active, evidence.conditionEvidence);
            break;
        case "attach":
            if (!event.childSessionId && !event.branch && !event.worktreePath) {
                throw new Error("Attach requires a session, branch or worktree.");
            }
            break;
        case "block":
            if (next.implementation !== "in_progress") throw new Error("Only running work can block.");
            next.implementation = "blocked";
            break;
        case "resume":
            if (next.implementation !== "blocked") throw new Error("Only blocked work can resume.");
            next.implementation = "in_progress";
            break;
        case "finish":
            if (next.implementation !== "in_progress") throw new Error("Only running work can finish.");
            next.implementation = "done";
            next.attempt = { ...next.attempt, releasedAt: timestamp(evidence), workerStopped: true };
            break;
        case "pr_open":
            next.pr = "open";
            break;
        case "pr_close":
            if (next.pr !== "open") throw new Error("No open PR to close.");
            next.pr = "none";
            break;
        case "verify":
            verify(next, event, evidence);
            break;
        case "invalidate":
            invalidate(next);
            break;
        case "merge":
            if (active) throw new Error("Finish the worker before merging.");
            if (next.pr !== "open" || next.verification !== "passed" || !matches(next, evidence) ||
                evidence.dirty === true || !passing(next.checks, evidence.carveRequired)) {
                throw new Error("Merge requires an open PR with fresh verification.");
            }
            if (!isValidGitOid(event.landedSha) || evidence.landingConfirmed !== true ||
                (evidence.landedSha !== undefined && event.landedSha !== evidence.landedSha)) {
                throw new Error("Merge requires a confirmed landing SHA.");
            }
            next.pr = "merged";
            next.landedSha = event.landedSha;
            next.implementation = "done";
            break;
        case "release":
            if (evidence.workerStopped !== true && (evidence.spawnFailed !== true || next.childSessionId ||
                next.attempt.delivery?.status === "confirmed")) {
                throw new Error("Confirm failed spawn or stopped worker before release.");
            }
            next.attempt = { ...next.attempt, releasedAt: timestamp(evidence) };
            if (evidence.workerStopped === true) next.attempt.workerStopped = true;
            if (evidence.spawnFailed && !evidence.workerStopped && next.attempt.delivery) {
                next.attempt = recordDelivery(next.attempt, next.attempt.delivery.key, "failed");
            }
            next.implementation = !next.parked && evidence.spawnFailed && !next.childSessionId && !next.branch &&
                !next.worktreePath && !next.headSha && next.pr === "none" ? "planned" : "blocked";
            if (!next.parked && next.pr === "none" && (evidence.workerStopped === true || next.implementation === "blocked")) retireAttempt(next);
            break;
        case "update":
            if (event.checks) verify(next, event, evidence, drift);
            break;
        default:
            throw new Error(`Unknown transition '${type}'.`);
    }
    next.revision++;
    next.state = deriveLegacyState(next);
    return next;
}
