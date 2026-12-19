import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { dispatchWorkstreamTool } from "../extensions/keel/lib/tools.mjs";
import { attemptId, context, createRoot, plan, seed, sliceId, tasks } from "./v5-fixtures.mjs";

function localWorker(t) {
    const root = createRoot();
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
    const ctx = context(root, fileURLToPath(new URL("../", import.meta.url)));
    const { repo, workspace, git, keel } = ctx;
    seed(ctx, "bug");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "Local baseline");
    plan(ctx);
    const claim = keel("claim", { sliceId, attemptId, expectedRevision: 0, launchMode: "local" });
    git(repo, "worktree", "add", "-b", "billing-local", workspace, claim.baseSha);
    const worker = keel("update_slice", {
        sliceId, attemptId, expectedRevision: claim.revision, branch: "billing-local", worktreePath: workspace,
    });
    const tool = (action, args = {}) => dispatchWorkstreamTool({ slug: "invoices", action, ...args }, repo);
    return { ...ctx, worker, tool };
}

test("local proof survives unrelated work but never unlocks a PR or hides source drift", async t => {
    const { workspace, worker, tool, run, keel } = localWorker(t);
    const proof = {
        sliceId, attemptId, expectedRevision: worker.revision, noPush: true,
        checks: { testsPassed: true, codeReviewClean: true },
        review: "Checked only billing changed", outcome: "Zero units cost zero", evidencePath: ".receipt",
    };
    await assert.rejects(tool("complete_local", proof));
    writeFileSync(join(workspace, "billing.mjs"), tasks.feature.source);
    assert.equal(run(workspace, process.execPath, ["check.mjs"]).status, 0);
    await assert.rejects(tool("complete_local", { ...proof, checks: { testsPassed: true } }));
    await assert.rejects(tool("complete_local", { ...proof, evidencePath: "../outside" }));
    const done = JSON.parse(await tool("complete_local", proof));
    assert.equal(done.localCompletion.status, "current");
    assert.equal(done.state, "local_complete");
    assert.equal(done.implementation, "done");
    assert.notEqual(done.verification, "passed");
    assert.ok(done.attempt.releasedAt);
    writeFileSync(join(workspace, "personal.txt"), "unrelated");
    const frontier = keel("frontier");
    assert.equal(frontier.ready.length + frontier.completed.length + frontier.inProgress.length, 0);
    assert.deepEqual(frontier.localCompleted.map(item => item.sliceId), [sliceId]);
    assert.match(await tool("status"), /local complete/i);
    assert.equal(keel("complete_local", { ...proof, expectedRevision: done.revision }).revision, done.revision);
    appendFileSync(join(workspace, "billing.mjs"), "\n// Changed after verification\n");
    assert.match(await tool("status"), /stale/i);
    assert.equal(keel("json").sliceRecords[sliceId].revision, done.revision);
    const apply = { apply: true, expectedRevisions: { [sliceId]: done.revision } };
    keel("reconcile", apply);
    const stale = keel("json").sliceRecords[sliceId];
    assert.equal(stale.localCompletion.status, "stale");
    assert.equal(stale.state, "local_stale");
    assert.equal(stale.revision, done.revision + 1);
    await assert.rejects(tool("complete_local", { ...proof, expectedRevision: stale.revision }));
    assert.equal(keel("frontier").ready.length, 0);
    rmSync(join(workspace, "personal.txt"));
    assert.equal(run(workspace, process.execPath, ["check.mjs"]).status, 0);
    const refreshed = keel("complete_local", { ...proof, expectedRevision: stale.revision });
    assert.equal(refreshed.state, "local_complete");
    assert.notEqual(refreshed.localCompletion.digest, done.localCompletion.digest);
    assert.notEqual(refreshed.verification, "passed");
    rmSync(join(workspace, "billing.mjs"));
    mkdirSync(join(workspace, "billing.mjs"));
    assert.match(await tool("status"), /evidence_unreadable/);
    assert.equal(keel("frontier").localCompleted.length, 0);
});

test("same-hypothesis retries stop before the two-round ceiling, including across CLI restarts", async t => {
    const { worker, tool, keel } = localWorker(t);
    const first = { sliceId, attemptId, expectedRevision: worker.revision, hypothesis: "Zero treated as missing" };
    const one = keel("record_retry", first);
    const repeat = { ...first, expectedRevision: one.revision };
    await assert.rejects(tool("record_retry", repeat), /progress|repeat|evidence|hypothesis/i);
    const two = keel("record_retry", { ...repeat, hypothesis: "The input parser coerces empty strings" });
    await assert.rejects(tool("record_retry", {
        ...first, expectedRevision: two.revision, hypothesis: "The output rounds quantities",
    }), /limit|budget|ceiling|maximum|exhaust/i);
    assert.equal(keel("json").sliceRecords[sliceId].revision, two.revision);
});
