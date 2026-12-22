import assert from "node:assert/strict";
import test from "node:test";
import { deriveLegacyState, normalizeRecord, transition } from "../extensions/keel/lib/state-machine.mjs";
import { computeFrontier, resolveSliceBase, validateSliceGraph } from "../extensions/keel/lib/frontier.mjs";

const baseSha = "a".repeat(40);
const headSha = "b".repeat(40);
const landedSha = "c".repeat(40);
const refs = { targetBranch: "release", baseSha, headSha };
const checks = { testsPassed: true, codeReviewClean: true, fenceClean: true };
const proof = { ...refs, checks };
const live = { ...refs, now: "2026-12-16T12:00:00Z" };
const claim = { type: "claim", attemptId: "one", expectedRevision: 0 };
const initial = { sliceId: "A", extra: 42 };
const claimed = () => transition(initial, claim, live).record;

function step(record, type, fields = {}, evidence = live) {
    return transition(record, {
        type,
        expectedRevision: record.revision,
        attemptId: record.attempt?.releasedAt ? undefined : record.attempt?.id,
        ...fields,
    }, evidence);
}

function verified() {
    const attached = step(claimed(), "attach", { branch: "topic", childSessionId: "worker" });
    return step(attached, "verify", proof);
}

test("legacy observations preserve metadata but cannot invent proof", () => {
    const legacy = { ...initial, state: "verified", prNumber: 12, checks: { custom: 7, staleAfterRebase: true } };
    const before = structuredClone(legacy);
    const result = normalizeRecord(legacy);
    assert.deepEqual(legacy, before);
    assert.equal(result.state, "pr_open");
    assert.equal(result.verification, "stale");
    assert.equal(result.checks.custom, 7);
    assert.equal(result.extra, 42);
    assert.deepEqual(normalizeRecord(result), result);
    assert.equal(normalizeRecord({ state: "verified", checks }).verification, "pending");
    assert.equal(normalizeRecord({ state: "verified" }).state, "in_progress");
    assert.equal(deriveLegacyState({ pr: "merged", implementation: "blocked" }), "merged");
    assert.equal(deriveLegacyState({ pr: "open", implementation: "blocked", verification: "passed" }), "blocked");
});

test("one acquisition, replay without spawn, guarded attachment and recovery", () => {
    const { record, acquired } = transition(initial, claim, live);
    assert.equal(acquired, true);
    assert.equal(record.revision, 1);
    assert.equal(record.attempt.baseBranch, "release");
    assert.deepEqual(transition(record, claim, live), { record, acquired: false });
    assert.throws(() => step(record, "claim", { attemptId: "two" }), /claim/i);
    assert.throws(() => step(record, "attach", { expectedRevision: 0 }), /revision/i);
    assert.throws(() => step(record, "update", { attemptId: undefined }), /attempt/i);
    assert.throws(() => step(record, "release"), /confirm/i);
    const released = step(record, "release", {}, { ...live, spawnFailed: true });
    assert.equal(released.state, "planned");
    assert.equal(released.attempt.releasedAt, live.now);
    assert.throws(() => step(released, "update", { attemptId: "one" }), /attempt/i);
    const retry = step(released, "claim", { attemptId: "two" }).record;
    for (const type of ["release", "attach", "update", "verify"]) {
        assert.throws(() => step(retry, type, { attemptId: "one" }), /attempt/i);
    }
    const attached = step(retry, "attach", { childSessionId: "w", branch: "topic" });
    const blocked = step(attached, "block");
    assert.equal(blocked.state, "blocked");
    assert.equal(blocked.attempt.releasedAt, null);
    const resumed = step(blocked, "resume");
    assert.equal(resumed.state, "in_progress");
    const stopped = step(resumed, "release", {}, { ...live, workerStopped: true });
    assert.equal(stopped.state, "planned");
    assert.equal(stopped.attempt.left.branch, "topic");
    assert.equal(stopped.attempt.releasedAt, live.now);
    assert.equal(step(stopped, "claim", { attemptId: "three" }).acquired, true);
});

test("worker finish, PR lifecycle and landing are independent", () => {
    const open = step(verified(), "pr_open", { prUrl: "https://example.org/1" });
    assert.equal(open.state, "verified");
    assert.equal(open.attempt.releasedAt, null);
    const done = step(open, "finish");
    assert.equal(done.implementation, "done");
    assert.equal(done.attempt.releasedAt, live.now);
    assert.throws(() => step(done, "update", { attemptId: "one" }), /attempt/i);
    const closed = step(done, "pr_close");
    assert.equal(normalizeRecord(closed).pr, "none");
    assert.equal(closed.verification, "passed");
    const reopened = step(closed, "pr_open");
    assert.throws(() => step(reopened, "merge", { landedSha }), /landing/i);
    const landing = { ...live, landingConfirmed: true };
    assert.throws(() => step(reopened, "merge", {}, landing), /landing/i);
    assert.throws(() => step(reopened, "merge", { landedSha }, { ...landing, headSha: baseSha }), /fresh/i);
    const merged = step(reopened, "merge", { landedSha }, landing);
    assert.equal(merged.state, "merged");
    assert.equal(merged.landedSha, landedSha);
    assert.throws(() => step(merged, "update"), /merged/i);
    assert.equal(step(claimed(), "finish").verification, "pending");
    assert.throws(() => step(claimed(), "resume"), /blocked/i);
    assert.throws(() => step(claimed(), "update", { state: "merged" }), /state/i);
});

test("verification requires independent complete passing evidence for live refs", () => {
    const record = verified();
    for (const key of Object.keys(refs)) {
        assert.throws(() => step(record, "verify", { ...proof, [key]: undefined }));
        assert.throws(() => step(record, "verify", proof, { ...live, [key]: undefined }));
        assert.throws(() => step(record, "verify", proof, { ...live, [key]: landedSha }));
    }
    for (const key of Object.keys(checks)) {
        assert.throws(() => step(record, "verify", { ...refs, checks: { ...checks, [key]: false } }));
    }
    const carve = { ...live, carveRequired: true };
    assert.throws(() => step(record, "verify", proof, carve), /carve/i);
    assert.equal(step(record, "verify", { ...refs, checks: { ...checks, carveAuditClean: true } }, carve).state, "verified");
    assert.throws(() => step(record, "update", { checks: { testsPassed: true } }));
    assert.equal(step(record, "invalidate").verification, "stale");
});

test("target, base and head drift retain history until complete replacement", () => {
    const record = verified();
    for (const patch of [{ targetBranch: "next" }, { baseSha: landedSha }, { headSha: landedSha },
        { baseSha: headSha, headSha: baseSha }]) {
        const stale = step(record, "update", patch);
        assert.equal(stale.state, "in_progress");
        assert.equal(stale.verification, "stale");
        assert.equal(stale.checks.verifiedTargetBranch, "release");
        assert.equal(stale.checks.verifiedBaseSha, baseSha);
        assert.equal(stale.checks.verifiedHeadSha, headSha);
        assert.equal(step(stale, "verify", { ...proof, ...patch }, { ...live, ...patch }).state, "verified");
        const open = step(record, "pr_open");
        assert.equal(step(open, "update", patch).state, "pr_open");
    }
    assert.equal(record.checks.staleAfterRebase, false);
});

function slice(sliceId, dependsOn = [], exclusiveResources = []) {
    return { sliceId, title: sliceId, dependsOn, exclusiveResources, files: [`${sliceId}.js`] };
}

function stream(slices, sliceRecords = {}) {
    return { slug: "demo", baseBranch: "release", strategy: { selected: "stacked", slices }, sliceRecords };
}

const ids = rows => rows.map(row => row.sliceId);
const published = { ...refs, branch: "topic", publishedSha: headSha };
const observed = { baseSha, slices: { A: published } };

test("invalid dependency graphs fail before scheduling", () => {
    assert.throws(() => validateSliceGraph([slice("A"), slice("A")]), /duplicate/i);
    assert.throws(() => validateSliceGraph([slice("A"), slice("a")]), /case/i);
    assert.throws(() => validateSliceGraph([slice("A", ["B"])]), /unknown/i);
    assert.throws(() => validateSliceGraph([slice("A", ["B"]), slice("B", ["A"])]), /cycle/i);
});

test("diamond stacks on published proof only; join waits for both landed commits", () => {
    const a = slice("A"), b = slice("B", ["A"]), c = slice("C", ["A"]), d = slice("D", ["B", "C"]);
    const ws = stream([a, b, c, d], { A: step(claimed(), "pr_open", { branch: "topic" }) });
    assert.deepEqual(ids(computeFrontier(ws, observed).ready), []);
    ws.sliceRecords.A = step(step(verified(), "pr_open"), "finish");
    const frontier = computeFrontier(ws, observed);
    assert.deepEqual(ids(frontier.ready), ["B", "C"]);
    assert.deepEqual(ids(frontier.completed), ["A"]);
    assert.equal(frontier.ready[0].suggestedBaseBranch, "topic");
    assert.equal(frontier.ready[0].baseSha, headSha);
    assert.equal(frontier.blocked[0].reason, "dependency");
    const merged = { state: "merged", landedSha };
    ws.sliceRecords.B = merged;
    ws.sliceRecords.C = { state: "pr_open" };
    assert.equal(resolveSliceBase(ws, d, observed).blockedReason, "dependency");
    ws.sliceRecords.C = { ...merged, landedSha: headSha };
    assert.equal(resolveSliceBase(ws, d, observed).blockedReason, "unknown");
    const landed = { landingConfirmed: true };
    const refreshed = { baseSha, slices: { A: landed, B: landed, C: landed } };
    assert.deepEqual(ids(computeFrontier(ws, refreshed).ready), ["D"]);
    ws.sliceRecords.A = merged;
    ws.sliceRecords.B = { state: "pr_open", targetBranch: "topic" };
    assert.deepEqual(resolveSliceBase(ws, b, refreshed), {
        branch: "release", baseSha, retargetRequired: true, blockedReason: null,
    });
});

test("read-only drift and unknown publication never unlock a child", () => {
    const ws = stream([slice("A"), slice("B", ["A"])], { A: step(step(verified(), "pr_open"), "finish") });
    for (const patch of [{ baseSha: landedSha }, { headSha: landedSha }, { targetBranch: "next" },
        { publishedSha: undefined }, { publishedSha: landedSha }, { headSha: null }]) {
        const result = computeFrontier(ws, { baseSha, slices: { A: { ...published, ...patch } } });
        assert.deepEqual(result.ready, []);
        assert.deepEqual(result.completed, []);
        assert.deepEqual(ids(result.waitingVerification), ["A"]);
        assert.ok(["stale", "unknown"].includes(result.blocked[0].reason));
    }
    assert.equal(ws.sliceRecords.A.state, "verified");
});

test("reserve resources and capacity in plan order including later workers", () => {
    const ws = stream([slice("A", [], ["db"]), slice("B", [], ["db"]), slice("C", [], ["cpu"]), slice("D")]);
    ws.strategy.maxConcurrentWorkers = 2;
    const result = computeFrontier(ws, observed);
    assert.deepEqual(ids(result.ready), ["A", "C"]);
    assert.deepEqual(result.blocked.map(row => row.reason), ["resource", "capacity"]);
    ws.sliceRecords.C = { state: "in_progress" };
    assert.deepEqual(ids(computeFrontier(ws, observed).ready), ["A"]);
    ws.sliceRecords.A = step(claimed(), "block");
    assert.deepEqual(computeFrontier(ws, observed).ready, []);
    ws.strategy.maxConcurrentWorkers = 3;
    assert.deepEqual(ids(computeFrontier(ws, observed).ready), ["D"]);
    ws.sliceRecords.A = claimed();
    assert.deepEqual(ids(computeFrontier(ws, observed).ready), ["D"]);
    assert.deepEqual(computeFrontier(ws, {}).ready, []);
});

test("claims cannot override the resolved base or replace an attached worker", () => {
    assert.throws(() => transition(initial, { ...claim, baseSha: landedSha }, live), /base/i);
    const worker = step(claimed(), "attach", { childSessionId: "worker" });
    assert.throws(() => step(worker, "update", { childSessionId: "other" }), /session/i);
    const open = step(verified(), "pr_open");
    assert.throws(() => step(open, "merge", { landedSha }, { ...live, landingConfirmed: true }), /finish/i);
    const done = step(open, "finish");
    assert.throws(() => step(done, "update", { notes: "worker write without id" }), /attempt/i);
});

test("a partial result cannot suppress drift or inherit an earlier pass", () => {
    const record = verified();
    const changed = step(record, "update", { headSha: landedSha, checks: { testsPassed: true } });
    assert.equal(changed.verification, "stale");
    assert.equal(changed.checks.verifiedHeadSha, headSha);
    assert.equal(changed.headSha, landedSha);
    const replacement = step(changed, "update", { ...proof, headSha: landedSha }, { ...live, headSha: landedSha });
    assert.equal(replacement.verification, "passed");
    assert.equal(replacement.checks.verifiedHeadSha, landedSha);
});

test("a moved parent after landing requires retarget and re-verification on release", () => {
    const refsOnParent = { targetBranch: "topic", baseSha: headSha, headSha: landedSha };
    const child = {
        sliceId: "B", ...refsOnParent, state: "verified", branch: "child", prUrl: "url",
        checks: { ...checks, verifiedTargetBranch: "topic", verifiedBaseSha: headSha, verifiedHeadSha: landedSha },
    };
    const ws = stream([slice("A"), slice("B", ["A"]), slice("C", ["B"])], {
        A: { state: "merged", landedSha: headSha }, B: child,
    });
    const result = computeFrontier(ws, { baseSha, slices: {
        A: { landingConfirmed: true }, B: { ...refsOnParent, branch: "child", publishedSha: landedSha },
    } });
    assert.deepEqual(ids(result.completed), ["A"]);
    assert.equal(result.waitingVerification[0].retargetRequired, true);
    assert.equal(result.waitingVerification[0].reason, "stale");
    assert.equal(result.blocked[0].reason, "stale");
});

test("unknown records, missing ownership and conflicted observations fail closed", () => {
    const ws = stream([slice("A"), slice("B"), { sliceId: "C" }, slice("D")], {
        A: { sliceId: "wrong", state: "planned" }, B: { revision: -1 },
    });
    const result = computeFrontier(ws, observed);
    assert.deepEqual(ids(result.ready), ["D"]);
    assert.deepEqual(result.blocked.map(row => row.reason), ["unknown", "unknown", "unknown"]);
    const done = step(step(verified(), "pr_open"), "finish");
    for (const patch of [{ dirty: true }, { pr: "none" }, { problems: ["detached"] }]) {
        const frontier = computeFrontier(stream([slice("A"), slice("B", ["A"])], { A: done }),
            { baseSha, slices: { A: { ...published, ...patch } } });
        assert.deepEqual(frontier.ready, []);
        assert.deepEqual(frontier.completed, []);
    }
});

test("a failed spawn cannot release a known live session or erase prior work", () => {
    const running = step(claimed(), "attach", { childSessionId: "session" });
    assert.throws(() => step(running, "release", {}, { ...live, spawnFailed: true }), /stop/i);
    assert.throws(() => step(running, "release", { branch: null }, { ...live, spawnFailed: true }), /stop/i);
});
