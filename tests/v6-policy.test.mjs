import assert from "node:assert/strict";
import test from "node:test";
import { retryDecision } from "../extensions/keel/lib/evidence.mjs";
import { ownershipDelta } from "../extensions/keel/lib/fencing.mjs";
import { computeFrontier } from "../extensions/keel/lib/frontier.mjs";
import { resolveRunPolicy } from "../extensions/keel/lib/run-policy.mjs";
import { transition } from "../extensions/keel/lib/state-machine.mjs";

test("legacy limits remain inspectable but only a versioned choice survives resume", () => {
    const legacy = Object.freeze({ maxConcurrentWorkers: 2, noPush: true });
    const adaptive = resolveRunPolicy(legacy, { publication: "pr", noPush: false });
    assert.deepEqual(adaptive, {
        publication: "local", autoMerge: false, scheduled: false, maxConcurrentWorkers: null, policyVersion: 1,
    });
    const chosen = resolveRunPolicy(legacy, { maxConcurrentWorkers: 2, scheduled: true });
    assert.equal(chosen.maxConcurrentWorkers, 2);
    assert.deepEqual(resolveRunPolicy(JSON.parse(JSON.stringify(chosen))), chosen);
    assert.deepEqual(resolveRunPolicy(chosen, { maxConcurrentWorkers: null, scheduled: false }), adaptive);
    assert.equal(resolveRunPolicy().publication, "pr");
    assert.equal(resolveRunPolicy({ planningOnly: true }).publication, "local");
    assert.equal(resolveRunPolicy(chosen, { publication: "pr" }).publication, "local");
    for (const invalid of [{ scheduled: "true" }, { publication: "push" }, { autoMerge: true },
        { policyVersion: 2 }, { noPush: 0 }, { maxConcurrentWorkers: 0 }, { maxConcurrentWorkers: 1.5 }]) {
        assert.throws(() => resolveRunPolicy(invalid));
        assert.throws(() => resolveRunPolicy({}, invalid));
    }
});

test("new evidence or a different hypothesis permits progress beyond the third round", () => {
    const history = [{ hypothesis: "wrong default" }, { evidenceDigest: "abc" }];
    assert.ok(retryDecision({ history, hypothesis: "parser" }).allowed);
    history.push({ hypothesis: "parser" });
    const restored = JSON.parse(JSON.stringify(history));
    const repeated = retryDecision({ history: restored, hypothesis: " Wrong  default ", evidenceDigest: "ABC" });
    assert.equal(repeated.allowed, false);
    assert.match(repeated.reason, /no new evidence/i);
    assert.ok(retryDecision({ history: restored, maxFixRounds: null, evidenceDigest: "def" }).allowed);
    assert.equal(retryDecision({ history: restored, maxFixRounds: 3, evidenceDigest: "def" }).allowed, false);
});

test("a coordinator exception grants only exact uncontested paths and never expands the next default scope", () => {
    const slice = { sliceId: "a", files: ["app/main.js"], protectedGlobs: ["app/private/**"] };
    const slices = [slice, { sliceId: "b", ownedGlobs: ["lib/taken/**"], dependsOn: ["a"] }];
    const record = { revision: 7 };
    const options = { widen: true, coordinator: true, reason: "Fix imported helper", expectedRevision: 7,
        protectedGlobs: [".github/**"] };
    const request = (files, settings) => ownershipDelta(slices, slice, record, files, settings);
    const paths = ["app/a", "app/b", "app/c", "app/d"];
    assert.deepEqual(request(paths), paths);
    assert.throws(() => request(["lib/helper.js"]), /scope/);
    for (const invalid of [{ reason: " " }, { coordinator: false }, { expectedRevision: 6 }]) {
        assert.throws(() => request(["lib/helper.js"], { ...options, ...invalid }));
    }
    for (const path of ["lib/**", "../x", ".git/config", "lib/taken/x", "app/private/key", ".github/workflows/x"]) {
        assert.throws(() => request(["app/a", path], options));
    }
    const files = request(["lib\\helper.js", "./lib/helper.js"], options);
    assert.deepEqual(files, ["lib/helper.js"]);
    slice.files.push(...files);
    record.ownershipAmendments = [{ files }];
    assert.throws(() => request(["lib/another.js"]), /scope/);
});

const baseSha = "a".repeat(40);
const live = { targetBranch: "main", baseSha, now: "2026-12-19T10:45:00Z" };
const condition = { type: "human", value: "Choose a default" };
const blocker = { reason: "Product decision", owner: "maintainer", condition };
const answered = { conditionEvidence: { ...condition, proof: "Decision D1 chose zero" } };
const claim = { type: "claim", expectedRevision: 0, attemptId: "first" };
const claimed = () => transition({ sliceId: "a" }, claim, live).record;

function step(record, type, fields = {}, evidence = live) {
    return transition(record, {
        type, expectedRevision: record.revision, attemptId: record.attempt?.releasedAt ? undefined : record.attempt?.id,
        ...fields,
    }, evidence);
}

function frontier(a, maxConcurrentWorkers, hostLimit) {
    const slices = ["a", "b", "c", "d", "e"].map(sliceId => ({
        sliceId, files: [sliceId], exclusiveResources: ["a", "b"].includes(sliceId) ? ["db"] : [],
        dependsOn: sliceId === "c" ? ["a"] : [],
    }));
    return computeFrontier({ baseBranch: "main", strategy: { slices, maxConcurrentWorkers }, sliceRecords: { a } },
        { baseSha, hostLimit });
}

const ids = result => result.ready.map(item => item.sliceId);

test("adaptive candidates respect host slots, uncertain workers, dependencies and exclusive resources", () => {
    assert.deepEqual(ids(frontier()), ["a", "d", "e"]);
    const uncertain = claimed();
    uncertain.attempt.delivery = { status: "uncertain", key: "k" };
    const parked = step(uncertain, "park", blocker);
    const result = frontier(parked, null);
    assert.deepEqual(ids(result), ["d", "e"]);
    assert.deepEqual(result.blocked.map(item => item.reason), ["parked", "resource", "dependency"]);
    assert.deepEqual(result.completed, []);
    assert.deepEqual(ids(frontier(parked, 1)), []);
    assert.deepEqual(ids(frontier(parked, 3, 2)), ["d"]);
    assert.deepEqual(ids(frontier(undefined, null, 0)), []);
    assert.throws(() => step(parked, "release"), /confirm/i);
    assert.throws(() => step(parked, "resume"), /unpark/i);
    const resumed = step(parked, "unpark", {}, answered);
    assert.equal(resumed.state, "in_progress");
    assert.deepEqual(resumed.attempt, uncertain.attempt);
    assert.equal(transition(resumed, claim, live).acquired, false);
});

test("stopped work stays parked until current evidence allows a fresh acquisition", () => {
    const attached = step(claimed(), "attach", { childSessionId: "old", branch: "topic", worktreePath: "checkout" });
    const parked = step(attached, "park", blocker);
    assert.throws(() => step(parked, "attach", { branch: "replacement" }), /checkout/i);
    assert.throws(() => step(parked, "release", {}, { ...live, spawnFailed: true }), /stop/i);
    const stopped = step(parked, "release", {}, { ...live, workerStopped: true });
    assert.deepEqual(stopped.parked, blocker);
    assert.deepEqual(ids(frontier(stopped, 1)), ["b"]);
    assert.throws(() => step(stopped, "claim", { attemptId: "next" }), /planned/i);
    assert.throws(() => step(stopped, "unpark", { expectedRevision: parked.revision }, answered), /revision/i);
    for (const patch of [{ proof: " " }, { type: "dependency" }, { value: "other" }]) {
        assert.throws(() => step(stopped, "unpark", {}, { conditionEvidence: { ...answered.conditionEvidence, ...patch } }));
    }
    const planned = step(stopped, "unpark", {}, answered);
    assert.equal(planned.branch, "topic");
    assert.equal(planned.worktreePath, "checkout");
    assert.equal(planned.attempt.childSessionId, "old");
    assert.equal(planned.parkingHistory[0].proof, answered.conditionEvidence.proof);
    assert.deepEqual(ids(frontier(planned, 1)), ["a"]);
    assert.equal(transition(planned, claim, live).acquired, false);
    const fresh = step(planned, "claim", { attemptId: "next" });
    assert.equal(fresh.acquired, true);
    assert.equal(step(fresh.record, "attach", { childSessionId: "new" }).childSessionId, "new");
});

test("a parked owner reserves files even without a named exclusive resource", () => {
    const slices = [{ sliceId: "a", ownedGlobs: ["src/**"] }, { sliceId: "b", files: ["src/shared"] },
        { sliceId: "c", files: ["other"] }];
    const a = step(claimed(), "park", blocker);
    const ws = { baseBranch: "main", strategy: { slices }, sliceRecords: { a } };
    assert.deepEqual(ids(computeFrontier(ws, { baseSha })), ["c"]);
    ws.sliceRecords.a = step(a, "release", {}, { ...live, workerStopped: true });
    assert.deepEqual(ids(computeFrontier(ws, { baseSha })), ["b", "c"]);
});

test("planned and failed launches cannot bypass a blocker", () => {
    for (const invalid of [{ owner: " " }, { reason: "" }, { condition: { type: "time", value: "soon" } }]) {
        assert.throws(() => step(claimed(), "park", { ...blocker, ...invalid }));
    }
    const planned = step({ revision: 0 }, "park", blocker);
    const failed = step(step(claimed(), "park", blocker), "release", {}, { ...live, spawnFailed: true });
    for (const record of [planned, failed]) {
        assert.equal(record.state, "blocked");
        assert.throws(() => step(record, "unpark"), /evidence/i);
        assert.equal(step(record, "unpark", {}, answered).state, "planned");
    }
});

test("an ambiguous release holds the slot and resource until a matching stop is recorded", () => {
    for (const status of ["pending", "uncertain"]) {
        const worker = claimed();
        worker.attempt.delivery = { key: "k", status };
        const parked = step(worker, "park", blocker);
        const ambiguous = structuredClone(parked);
        ambiguous.attempt.releasedAt = live.now;
        assert.deepEqual(ids(frontier(ambiguous, 1)), []);
        assert.deepEqual(ids(frontier(ambiguous, 2)), ["d"]);
        assert.throws(() => step(ambiguous, "unpark", {}, answered), /stopped/);
        const stop = { ...live, workerStopped: true, now: "2026-12-19T11:10:00Z" };
        assert.throws(() => step(ambiguous, "release", { attemptId: "wrong" }, stop), /attemptId/);
        assert.throws(() => step(ambiguous, "release", { attemptId: "first" }), /stopped/);
        const settled = step(ambiguous, "release", { attemptId: "first" }, stop);
        assert.equal(settled.attempt.releasedAt, live.now);
        assert.equal(settled.attempt.stoppedAt, stop.now);
        for (const stopped of [settled, step(parked, "release", {}, stop)]) {
            assert.deepEqual(stopped.attempt.delivery, worker.attempt.delivery);
            assert.deepEqual(ids(frontier(stopped, 1)), ["b"]);
            assert.deepEqual(ids(frontier(step(stopped, "unpark", {}, answered), 1)), ["a"]);
        }
    }
});

test("a legacy blocked child holds ownership and cannot unpark into an id-less attempt", () => {
    const legacy = { state: "blocked", revision: 2, childSessionId: "legacy" };
    assert.deepEqual(ids(frontier(legacy, 1)), []);
    assert.deepEqual(ids(frontier(legacy, 2)), ["d"]);
    const parked = { ...legacy, parked: blocker };
    assert.throws(() => step(parked, "unpark", {}, answered), /stopped/);
    assert.deepEqual(ids(frontier(parked, 1)), []);
});

test("a stopped open PR requires manual continuation after its unblock condition is met", () => {
    const open = step(claimed(), "pr_open", { prUrl: "https://example.org/1", branch: "topic" });
    const stopped = step(step(open, "park", blocker), "release", {}, { ...live, workerStopped: true });
    const manual = step(stopped, "unpark", {}, answered);
    assert.equal(manual.pr, "open");
    assert.equal(manual.prUrl, open.prUrl);
    assert.equal(manual.branch, "topic");
    assert.equal(manual.state, "blocked");
    assert.throws(() => step(manual, "claim", { attemptId: "new" }), /planned/);
    const result = frontier(manual, 1);
    assert.equal(result.blocked.find(item => item.sliceId === "a").reason, "manual_continuation");
    assert.deepEqual(ids(result), ["b"]);
});

test("ordered slices cannot reuse a landed parent's files while its delivery remains unresolved", () => {
    const slices = [{ sliceId: "child", dependsOn: ["a"], files: ["src/shared"] },
        { sliceId: "a", ownedGlobs: ["src/**"] }, { sliceId: "other", files: ["other"] }];
    const a = { state: "merged", revision: 3, landedSha: baseSha,
        attempt: { id: "first", releasedAt: live.now, delivery: { key: "k", status: "uncertain" } } };
    const ws = { baseBranch: "main", strategy: { slices }, sliceRecords: { a } };
    const observations = { baseSha, slices: { a: { landingConfirmed: true } } };
    assert.deepEqual(ids(computeFrontier(ws, observations)), ["other"]);
    ws.sliceRecords.a = step(a, "release", { attemptId: "first" }, { ...live, workerStopped: true });
    assert.equal(ws.sliceRecords.a.state, "merged");
    assert.deepEqual(ids(computeFrontier(ws, observations)), ["child", "other"]);
});
