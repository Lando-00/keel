import assert from "node:assert/strict";
import test from "node:test";
import { computeFrontier } from "../extensions/keel/lib/frontier.mjs";
import { reconcile } from "../extensions/keel/lib/reconcile.mjs";
import { planResume, renderResume } from "../extensions/keel/lib/recovery-plan.mjs";

const baseSha = "f".repeat(40);

function snapshot() {
    const workstream = {
        slug: "invoices", title: "Invoice calculations", stage: "execute", baseBranch: "main",
        decisions: [{ id: "D1", topic: "Billing", decision: "Keep local", rationale: "Await approval",
            authority: "human", prototypeSnippet: "private snippet" }],
        strategy: { selected: "tracer-slices", maxConcurrentWorkers: 3, slices: [
            { sliceId: "a", files: ["a.js"], exclusiveResources: ["db"] },
            { sliceId: "b", files: ["b.js"] },
            { sliceId: "c", files: ["c.js"], dependsOn: ["a"] },
            { sliceId: "other", files: ["d.js"], exclusiveResources: ["db"] },
        ] },
        sliceRecords: { a: { revision: 1, implementation: "in_progress", notes: "private log",
            attempt: { id: "original", baseSha, delivery: { status: "pending", key: "one" } } } },
    };
    const observations = { baseSha, slices: { a: {} } };
    const { findings } = reconcile(workstream, observations);
    const policy = { publication: "local", autoMerge: false, scheduled: true, maxConcurrentWorkers: 3 };
    return { workstream, observations, findings, policy, frontier: computeFrontier(workstream, observations) };
}

test("unknown launch preserves identity and reservations but allows the independent claim", () => {
    const input = snapshot();
    input.findings.push({ sliceId: null, code: "orphan_worktree", observed: { branch: "keel/a" } });
    const saved = structuredClone(input);
    const plan = planResume(input);
    assert.equal(plan.workstream, "invoices");
    assert.equal(plan.status, "runnable");
    assert.deepEqual(plan.nextActions, [{ type: "claim", sliceId: "b" }]);
    assert.equal(plan.held[0].attemptId, "original");
    assert.equal(plan.held[0].deliveryKey, "one");
    assert.ok(plan.evidenceGaps.some(g => g.reason === "confirm_worker"));
    assert.deepEqual(input, saved);
    input.policy.maxConcurrentWorkers = 1;
    assert.deepEqual(planResume(input).nextActions, []);
});

test("a pending product decision pauses only after external uncertainty clears", () => {
    const input = snapshot();
    const { workstream: ws } = input;
    ws.openQuestions = [{ kind: "product", status: "open", id: "Q1", question: "Publish?" }];
    assert.equal(planResume(input).status, "waiting");
    assert.deepEqual(planResume(input).nextActions, []);
    ws.sliceRecords = {};
    input.findings = [];
    ws.strategy.slices = ws.strategy.slices.slice(0, 2);
    input.frontier = computeFrontier(ws, input.observations);
    assert.equal(planResume(input).status, "needs_input");
    assert.match(renderResume(input), /Q1: Publish/);
    ws.stage = "intake";
    ws.strategy = { selected: null, slices: [] };
    input.frontier = computeFrontier(ws, input.observations);
    assert.equal(planResume(input).status, "needs_input");
    ws.openQuestions = [];
    assert.equal(planResume(input).status, "inconsistent");
});

test("released deliveries and legacy blocked workers still own resources and files", () => {
    for (const status of ["pending", "uncertain", "legacy"]) {
        const input = snapshot();
        const { workstream: ws } = input;
        const rec = ws.sliceRecords.a;
        rec.implementation = "blocked";
        if (status === "legacy") {
            delete rec.attempt;
            rec.childSessionId = "legacy-worker";
        } else {
            rec.attempt.releasedAt = "2026-01-01";
            rec.attempt.delivery.status = status;
        }
        ws.strategy.slices[0].ownedGlobs = ["billing/**"];
        ws.strategy.slices[2] = { sliceId: "c", files: ["billing/check.js"] };
        input.findings = [];
        input.frontier = computeFrontier(ws, input.observations);
        assert.deepEqual(planResume(input).nextActions, [{ type: "claim", sliceId: "b" }], status);
        ws.strategy.slices = [ws.strategy.slices[0], ws.strategy.slices[3]];
        input.frontier = computeFrontier(ws, input.observations);
        assert.deepEqual(planResume(input).nextActions, [], status);
    }
});

test("ordinary edits by a confirmed local worker do not change status or notice identity", () => {
    const input = snapshot();
    const { workstream: ws, observations } = input;
    ws.strategy.slices = ws.strategy.slices.slice(0, 1);
    ws.sliceRecords.a.childSessionId = "worker";
    ws.sliceRecords.a.attempt.delivery.status = "confirmed";
    const external = { sessions: { original: [{ sessionId: "worker", status: "running" }] } };
    input.frontier = computeFrontier(ws, observations);
    input.findings = reconcile(ws, observations, external).findings;
    const before = planResume(input);
    observations.slices.a.dirty = true;
    input.findings = reconcile(ws, observations, external).findings;
    const editing = planResume(input);
    assert.equal(editing.status, "working");
    assert.equal(editing.notificationKey, before.notificationKey);
    assert.doesNotMatch(renderResume(input), /dirty_worktree/);
    ws.sliceRecords.a.pr = "open";
    input.frontier = computeFrontier(ws, observations);
    assert.equal(planResume(input).status, "waiting");
    assert.match(renderResume(input), /dirty_worktree/);
});

test("a confirmed stop frees the slot and resource without turning a pending receipt into proof", () => {
    const input = snapshot();
    const { workstream: ws } = input;
    ws.strategy.slices = [ws.strategy.slices[0], ws.strategy.slices[3]];
    const rec = ws.sliceRecords.a;
    rec.implementation = "done";
    rec.attempt.releasedAt = "2026-01-01";
    input.policy.maxConcurrentWorkers = 1;
    input.findings = [];
    input.frontier = computeFrontier(ws, input.observations);
    assert.deepEqual(planResume(input).nextActions, []);
    rec.attempt.workerStopped = true;
    input.frontier = computeFrontier(ws, input.observations);
    const stopped = planResume(input);
    assert.deepEqual(stopped.held, []);
    assert.deepEqual(stopped.nextActions, [{ type: "claim", sliceId: "other" }]);
    assert.ok(stopped.evidenceGaps.some(g => g.reason === "delivery_pending"));
});

test("rebuilding the brief after acknowledgement keeps the same identity and omits raw records", () => {
    const input = snapshot();
    const before = planResume(input);
    const brief = renderResume(input);
    for (const value of ["invoices", "D1", "Await approval", baseSha, "original", "claim b"]) {
        assert.ok(brief.includes(value), value);
    }
    assert.doesNotMatch(brief, /private/);
    input.workstream.lastNotifiedKey = before.notificationKey;
    input.workstream.updatedAt = "later";
    input.workstream.sliceRecords.a.updatedAt = "later";
    assert.deepEqual(planResume(input), before);
    assert.equal(renderResume(input), brief);
    input.workstream.sliceRecords.a.childSessionId = "found";
    input.workstream.sliceRecords.a.attempt.delivery.status = "confirmed";
    input.findings = [];
    input.policy.maxConcurrentWorkers = 1;
    const after = planResume(input);
    assert.notEqual(after.snapshotRevision, before.snapshotRevision);
    assert.notEqual(after.notificationKey, before.notificationKey);
    assert.equal(after.status, "working");
});

test("only a human-only wait pauses a schedule", () => {
    const input = snapshot();
    const { workstream: ws } = input;
    ws.strategy.slices = ws.strategy.slices.slice(0, 2);
    input.findings = [];
    const parked = { reason: "approval", owner: "operator", condition: { type: "human", value: "approve" } };
    ws.sliceRecords = { a: { implementation: "blocked", parked }, b: { implementation: "blocked", parked } };
    input.frontier = computeFrontier(ws, input.observations);
    assert.equal(planResume(input).status, "needs_input");
    ws.sliceRecords.b.parked = { ...parked, condition: { type: "external", value: "CI" } };
    assert.equal(planResume(input).status, "waiting");
    assert.equal(planResume(input).humanOnly, false);
    ws.sliceRecords.b.parked.condition.type = "dependency";
    assert.equal(planResume(input).status, "waiting");
});

test("a human gate pauses its entire dependency chain but not an independent external wait", () => {
    const input = snapshot();
    const { workstream: ws } = input;
    ws.strategy.slices = [ws.strategy.slices[0], ws.strategy.slices[2],
        { sliceId: "tail", dependsOn: ["c"], files: ["tail.js"] }];
    ws.sliceRecords.a = { implementation: "blocked",
        parked: { reason: "approval", owner: "operator", condition: { type: "human", value: "approve" } } };
    input.findings = [];
    input.frontier = computeFrontier(ws, input.observations);
    assert.equal(planResume(input).status, "needs_input");
    const brief = renderResume(input);
    assert.match(brief, /dependency: c, tail/);
    assert.match(brief, /approval/);
    assert.match(brief, /workstream\.json/);
    ws.strategy.slices.push({ sliceId: "ci", files: ["ci.js"] });
    ws.sliceRecords.ci = { implementation: "blocked",
        parked: { reason: "test run", owner: "CI", condition: { type: "external", value: "green" } } };
    input.frontier = computeFrontier(ws, input.observations);
    assert.equal(planResume(input).status, "waiting");
});

test("history retains earlier attempts, delivery receipts, retry and amendment reasons", () => {
    const input = snapshot();
    Object.assign(input.workstream.sliceRecords.a, {
        previousAttempts: [{ id: "older", releaseReason: "spawn_failed", delivery: { key: "old", status: "failed" } }],
        retries: [{ hypothesis: "missing index" }], ownershipAmendments: [{ files: ["index.js"], reason: "index fix" }],
        parkingHistory: [{ reason: "awaiting sign-off", owner: "ops", proof: "approved" }],
    });
    const { history } = planResume(input);
    assert.equal(history.decisions[0].authority, "human");
    assert.deepEqual(history.slices[0].attempts.map(a => a.delivery.key), ["old", "one"]);
    assert.equal(history.slices[0].attempts[0].releaseReason, "spawn_failed");
    assert.equal(history.slices[0].retries[0].hypothesis, "missing index");
    assert.equal(history.slices[0].amendments[0].reason, "index fix");
    assert.equal(history.slices[0].parkingHistory[0].proof, "approved");
    assert.doesNotMatch(renderResume(input), /awaiting sign-off/);
});
