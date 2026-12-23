import { assertValidSlug, isValidGitOid } from "./command.mjs";
import { overlapsReservedFiles } from "./fencing.mjs";
import { holdsReservation, normalizeRecord } from "./state-machine.mjs";

export function validateSliceGraph(slices) {
    const graph = new Map();
    const names = new Set();
    for (const { sliceId, dependsOn = [] } of slices) {
        assertValidSlug(sliceId, "sliceId");
        if (graph.has(sliceId)) throw new Error(`Duplicate sliceId '${sliceId}'.`);
        if (names.has(sliceId.toLowerCase())) throw new Error(`Windows case collision for '${sliceId}'.`);
        if (!Array.isArray(dependsOn)) throw new Error(`Invalid dependsOn for '${sliceId}'.`);
        names.add(sliceId.toLowerCase());
        graph.set(sliceId, dependsOn);
    }
    const visiting = new Set();
    const visited = new Set();
    function visit(id) {
        if (visited.has(id)) return;
        if (visiting.has(id)) throw new Error(`Cycle detected in slice dependencies involving '${id}'.`);
        visiting.add(id);
        for (const parent of graph.get(id)) {
            if (!graph.has(parent)) throw new Error(`Slice '${id}' depends on unknown slice '${parent}'.`);
            visit(parent);
        }
        visiting.delete(id);
        visited.add(id);
    }
    for (const id of graph.keys()) visit(id);
}

function invalidRecord(id, record) {
    return (record.sliceId !== undefined && record.sliceId !== id) ||
        !Number.isSafeInteger(record.revision) || record.revision < 0 ||
        !["planned", "in_progress", "blocked", "done"].includes(record.implementation) ||
        !["none", "open", "merged"].includes(record.pr) ||
        (record.attempt !== null && !record.attempt.id);
}

function landed(record, observation) {
    if (record.localCompletion && !record.parked && observation?.localLanded === true) return true;
    return !record.parked && record.pr === "merged" && isValidGitOid(record.landedSha) &&
        observation?.landingConfirmed === true &&
        (observation.landedSha === undefined || observation.landedSha === record.landedSha);
}

function freshness(record, observation, base) {
    if (record.parked) return "dependency";
    if (record.verification === "stale" || base.retargetRequired) return "stale";
    if (record.state !== "verified") return "dependency";
    if (base.blockedReason) return base.blockedReason;
    if (base.branch !== record.targetBranch || base.baseSha !== record.baseSha) return "stale";
    if (!record.branch || !observation || observation.problems?.length) return "unknown";
    if (observation.pr != null && observation.pr !== record.pr) return "stale";
    if (observation.dirty === true || observation.checksOutdated) return "stale";
    for (const key of ["branch", "targetBranch", "baseSha", "headSha"]) {
        if (!observation[key]) return "unknown";
        if (record[key] !== observation[key]) return "stale";
    }
    if (!observation.publishedSha) return "unknown";
    return observation.publishedSha === record.headSha ? null : "stale";
}

function policy(ws, observations) {
    const slices = ws.strategy?.slices ?? [];
    validateSliceGraph(slices);
    const plan = new Map(slices.map(slice => [slice.sliceId, slice]));
    const records = new Map(slices.map(({ sliceId }) => [
        sliceId, normalizeRecord(ws.sliceRecords?.[sliceId] ?? { sliceId }),
    ]));
    const observed = observations.slices ?? observations;
    const bases = new Map();

    function resolve(id) {
        if (bases.has(id)) return bases.get(id);
        const slice = plan.get(id);
        if (!slice) throw new Error(`Unknown slice '${id}'.`);
        const parents = slice.dependsOn ?? [];
        const unmerged = parents.filter(parent => records.get(parent).pr !== "merged" &&
            !landed(records.get(parent), observed[parent]));
        const target = records.get(id).targetBranch ?? observed[id]?.targetBranch;
        let branch = ws.baseBranch;
        let baseSha = observations.baseSha;
        let blockedReason = null;
        if (invalidRecord(id, records.get(id)) || parents.some(parent => invalidRecord(parent, records.get(parent)))) {
            blockedReason = "unknown";
        } else if (unmerged.length && parents.length > 1) {
            blockedReason = "dependency";
            branch = null;
        } else if (unmerged.length) {
            const parent = unmerged[0];
            const record = records.get(parent);
            const local = record.localCompletion && record.pr === "none";
            // Unpublished work can only be built on by other unpublished work.
            if (local) blockedReason = slice.noPush && !record.parked && observed[parent]?.localReady ? resolve(parent).blockedReason : "dependency";
            else blockedReason = freshness(record, observed[parent], resolve(parent));
            branch = record.branch;
            baseSha = local ? observed[parent]?.headSha : record.headSha;
        } else if (!branch || !isValidGitOid(baseSha) ||
            parents.some(parent => !landed(records.get(parent), observed[parent]))) {
            blockedReason = "unknown";
        }
        const result = {
            branch: blockedReason ? null : branch,
            baseSha: blockedReason ? null : baseSha,
            retargetRequired: Boolean(branch && target && target !== branch),
            blockedReason,
        };
        bases.set(id, result);
        return result;
    }
    return { slices, records, observed, resolve };
}

export function resolveSliceBase(ws, slice, observations = {}) {
    return policy(ws, observations).resolve(slice.sliceId);
}

function resources(slice) {
    return (slice.exclusiveResources ?? []).map(name => name.trim());
}

// `prefer` gives one slice first call on free capacity, so other ready work cannot block a deliberate choice.
export function computeFrontier(ws, observations = {}, { prefer } = {}) {
    const { slices, records, observed, resolve } = policy(ws, observations);
    const limit = ws.strategy?.maxConcurrentWorkers;
    const { hostLimit } = observations;
    if (limit != null && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error("Invalid maxConcurrentWorkers.");
    if (hostLimit != null && (!Number.isSafeInteger(hostLimit) || hostLimit < 0)) throw new Error("Invalid hostLimit.");
    const busy = new Set();
    const owners = [];
    let available = Math.min(limit ?? slices.length, hostLimit ?? slices.length);
    function reserve(slice) {
        available--;
        for (const name of resources(slice)) busy.add(name);
    }
    for (const slice of slices) {
        if (holdsReservation(records.get(slice.sliceId))) {
            reserve(slice);
            owners.push(slice);
        }
    }

    const ready = [];
    const inProgress = [];
    const completed = [];
    const localCompleted = [];
    const waitingVerification = [];
    const blocked = [];
    const ordered = prefer ? [...slices].sort((a, b) => (b.sliceId === prefer) - (a.sliceId === prefer)) : slices;
    for (const slice of ordered) {
        const { sliceId, title, dependsOn = [] } = slice;
        const record = records.get(sliceId);
        const base = resolve(sliceId);
        const item = {
            sliceId, title, state: record.state,
            branch: record.branch ?? null,
            prUrl: record.prUrl ?? null,
            childSessionId: record.childSessionId ?? null,
            worktreePath: record.worktreePath ?? null,
            staleAfterRebase: Boolean(record.checks.staleAfterRebase),
            retargetRequired: base.retargetRequired,
        };
        if (invalidRecord(sliceId, record)) {
            blocked.push({ ...item, reason: "unknown", waitingOn: [] });
            continue;
        }
        if (record.parked) {
            blocked.push({ ...item, reason: "parked", parked: record.parked, waitingOn: [] });
            continue;
        }
        if (record.pr === "merged") {
            if (landed(record, observed[sliceId])) {
                completed.push(item);
            } else {
                blocked.push({ ...item, reason: "unknown", waitingOn: [] });
            }
            continue;
        }
        if (record.localCompletion && record.pr === "none" && record.implementation === "done") {
            if (observed[sliceId]?.localStatus === "current" && record.localCompletion.status === "current") {
                localCompleted.push({ ...item, state: "local_complete", digest: record.localCompletion.digest });
            } else {
                waitingVerification.push({ ...item, reason: "stale" });
            }
            continue;
        }
        if (record.implementation === "blocked") {
            const manual = record.pr === "open" && !holdsReservation(record);
            blocked.push({ ...item, reason: manual ? "manual_continuation" : "dependency", waitingOn: [] });
            continue;
        }
        if (record.pr === "open" || record.implementation === "done" || record.verification === "passed") {
            const reason = freshness(record, observed[sliceId], base);
            if (!reason && record.pr === "open") {
                completed.push(item);
            } else {
                if (reason) item.state = record.pr === "open" ? "pr_open" : "in_progress";
                waitingVerification.push({ ...item, reason: reason ?? "dependency", staleAfterRebase: reason === "stale" });
            }
            continue;
        }
        if (record.implementation === "in_progress") {
            inProgress.push(item);
            continue;
        }
        let reason = base.blockedReason;
        if (ws.strategy?.planningOnly || ws.strategy?.profile === "explore") reason = "planning_only";
        else if (record.state !== "planned" || (!slice.files?.length && !slice.ownedGlobs?.length)) reason = "unknown";
        else if (base.retargetRequired) reason = "stale";
        else if (!reason && available <= 0) reason = "capacity";
        else if (!reason && (resources(slice).some(name => busy.has(name)) || overlapsReservedFiles(slice, owners))) {
            reason = "resource";
        }
        if (reason) {
            const waitingOn = dependsOn.filter(id => !landed(records.get(id), observed[id]));
            blocked.push({ ...item, reason, waitingOn: base.blockedReason ? waitingOn : [] });
            continue;
        }
        reserve(slice);
        ready.push({
            sliceId, title, dependsOn, suggestedBaseBranch: base.branch, baseSha: base.baseSha,
            exitPredicate: slice.exitPredicate, ownedGlobs: slice.ownedGlobs ?? [],
            requiredInputs: slice.requiredInputs ?? [], noPush: slice.noPush === true, newProject: slice.newProject === true,
        });
    }
    return {
        workstream: ws.slug,
        strategy: ws.strategy?.selected ?? null,
        forge: ws.forge ?? "github",
        learnSessionSpawned: Boolean(ws.learnSessionId),
        learnSessionId: ws.learnSessionId ?? null,
        ready, inProgress, completed, localCompleted, blocked, waitingVerification,
    };
}
