import assert from "node:assert/strict";
import test from "node:test";
import { auditCompletion } from "../extensions/keel/lib/completion.mjs";
import { computeFrontier } from "../extensions/keel/lib/frontier.mjs";

const baseSha = "a".repeat(40);
const headSha = "b".repeat(40);
const refs = { branch: "keel/a", targetBranch: "main", baseSha, headSha };
const policy = { publication: "pr", autoMerge: false, scheduled: true, maxConcurrentWorkers: null };

function snapshot() {
    const workstream = {
        slug: "search", baseBranch: "main", openQuestions: [],
        strategy: { selected: "single-surgical", slices: [{ sliceId: "a", files: ["index.js"] }] },
        sliceRecords: { a: {
            ...refs, implementation: "done", pr: "open", revision: 5,
            attempt: { id: "first", baseSha, releasedAt: "2026-01-01", delivery: { key: "k", status: "confirmed" } },
            checks: { testsPassed: true, codeReviewClean: true, fenceClean: true,
                verifiedTargetBranch: "main", verifiedBaseSha: baseSha, verifiedHeadSha: headSha },
        } },
    };
    const observations = { baseSha, slices: { a: { ...refs, publishedSha: headSha, dirty: false } } };
    return { workstream, observations, findings: [], policy, frontier: computeFrontier(workstream, observations) };
}

function audit(input) {
    input.frontier = computeFrontier(input.workstream, input.observations);
    return auditCompletion(input);
}

test("fresh open PR or confirmed landing completes, but neither a cached verdict nor a stale landing does", () => {
    const input = snapshot();
    assert.equal(audit(input).status, "complete");
    input.observations.slices.a.publishedSha = null;
    assert.notEqual(auditCompletion(input).status, "complete");
    input.observations.slices.a.publishedSha = headSha;
    input.workstream.sliceRecords.a.checks.verifiedHeadSha = baseSha;
    assert.notEqual(audit(input).status, "complete");
    input.workstream.sliceRecords.a.checks.verifiedHeadSha = headSha;
    Object.assign(input.workstream.sliceRecords.a, { pr: "merged", landedSha: headSha });
    input.observations.slices.a.landingConfirmed = true;
    assert.equal(audit(input).status, "complete");
    input.workstream.sliceRecords.a.checks.testsPassed = false;
    assert.notEqual(audit(input).status, "complete");
    input.workstream.sliceRecords.a.checks.testsPassed = true;
    input.observations.slices.a.landingConfirmed = false;
    assert.notEqual(audit(input).status, "complete");
});

test("completion requires the entire plan and no unresolved ownership or launch", () => {
    for (const mutate of [
        ws => { ws.strategy.slices = []; },
        ws => { ws.sliceRecords.a.malformed = true; },
        ws => { ws.sliceRecords.a.attempt.releasedAt = null; },
        ws => { ws.sliceRecords.a.attempt.delivery.status = "pending"; },
        ws => {
            ws.sliceRecords.a.attempt.workerStopped = true;
            ws.sliceRecords.a.attempt.delivery.status = "pending";
        },
        ws => { ws.sliceRecords.a.attempt.delivery.status = "uncertain"; },
        ws => { ws.sliceRecords.orphan = { attempt: { id: "old", baseSha } }; },
        ws => { ws.sliceRecords.a.parked = { reason: "wait", owner: "ops", condition: { type: "external", value: "CI" } }; },
        ws => { ws.openQuestions.push({ id: "Q1", kind: "product", status: "open" }); },
        ws => { ws.strategy.slices.push({ sliceId: "b", files: ["api.js"] }); },
    ]) {
        const input = snapshot();
        mutate(input.workstream);
        assert.notEqual(audit(input).status, "complete", String(mutate));
    }
    const input = snapshot();
    input.findings.push({ sliceId: "a", code: "verdict_unknown" });
    assert.equal(audit(input).status, "waiting");
    input.workstream.strategy = null;
    assert.equal(auditCompletion(input).status, "inconsistent");
});

test("current local receipt completes only its own no-push slice, never a Git dependency", () => {
    const input = snapshot();
    const { workstream: ws, observations } = input;
    ws.strategy.slices[0].noPush = true;
    const proof = { status: "current", noPush: true, attemptId: "first", baseSha, digest: "c".repeat(64),
        evidenceDigest: "d".repeat(64), outcome: "works", review: "clean", evidencePath: ".receipt",
        checks: { testsPassed: true, codeReviewClean: true } };
    Object.assign(ws.sliceRecords.a, { pr: "none", checks: {}, localCompletion: proof });
    observations.slices.a.localStatus = "current";
    input.policy = { ...policy, publication: "local" };
    assert.equal(audit(input).status, "complete");
    observations.slices.a.localStatus = "stale";
    assert.equal(audit(input).status, "waiting");
    observations.slices.a.localStatus = "current";
    proof.checks.testsPassed = false;
    assert.notEqual(audit(input).status, "complete");
    proof.checks.testsPassed = true;
    ws.strategy.slices.push({ sliceId: "b", files: ["api.js"], dependsOn: ["a"] });
    const blocked = audit(input);
    assert.equal(blocked.status, "waiting");
    assert.deepEqual(blocked.nextActions, []);
});

test("exploration needs a recorded finding with evidence, not merely an empty frontier", () => {
    const input = snapshot();
    input.workstream.strategy = { profile: "explore", selected: "spike-then-carve", slices: [] };
    input.workstream.sliceRecords = {};
    input.workstream.empiricalFacts = [{ claim: "search is local", evidence: "" }];
    assert.equal(audit(input).status, "waiting");
    input.workstream.empiricalFacts[0].evidence = "index.js:20";
    assert.equal(audit(input).status, "complete");
});

test("a disputed ancestor holds downstream claims even when the immediate base is verified", () => {
    const input = snapshot();
    const { workstream: ws, observations } = input;
    ws.strategy.slices.push({ sliceId: "b", dependsOn: ["a"], files: ["b.js"] },
        { sliceId: "c", dependsOn: ["b"], files: ["c.js"] });
    ws.sliceRecords.b = { ...ws.sliceRecords.a, attempt: null, branch: "keel/b",
        targetBranch: "keel/a", baseSha: headSha, checks: { ...ws.sliceRecords.a.checks,
            verifiedTargetBranch: "keel/a", verifiedBaseSha: headSha } };
    observations.slices.b = { ...observations.slices.a, branch: "keel/b", targetBranch: "keel/a", baseSha: headSha };
    assert.deepEqual(audit(input).nextActions, [{ type: "claim", sliceId: "c" }]);
    input.findings.push({ sliceId: "a", code: "pr_status", observed: "closed" });
    assert.deepEqual(audit(input).nextActions, []);
});
