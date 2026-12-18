import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { attemptId, context, createRoot, read, release, sliceId, tasks } from "./v5-fixtures.mjs";

const here = fileURLToPath(new URL("../", import.meta.url));
const runner = join(here, "scripts", "evaluate-autopilot.mjs");
// Git reports the long Windows checkout path even when TEMP uses RUNNER~1.
const temp = realpathSync.native(tmpdir());

function cleanup(t, root) {
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
}

function invoke(action, input, checkout, status) {
    const result = spawnSync(process.execPath, [runner, action, input, realpathSync.native(checkout)], {
        encoding: "utf8", timeout: 120000, env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp },
    });
    assert.equal(result.status, status, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
}

function isolatedCheckout(t, revision) {
    const root = createRoot();
    cleanup(t, root);
    const checkout = join(root, "keel");
    const { git } = context(root, checkout);
    // Use the grader's Git settings for checkout too, including Windows line endings.
    git(root, "init", checkout);
    git(checkout, "fetch", "--depth=1", "--no-tags", here, revision);
    git(checkout, "checkout", "--detach", "FETCH_HEAD");
    return checkout;
}

function prepare(t, task, checkout = isolatedCheckout(t, "HEAD")) {
    const run = invoke("prepare", task, checkout, 0);
    cleanup(t, run.root);
    const ctx = context(run.root, checkout);
    const grade = (status = 1) => invoke("grade", run.root, checkout, status);
    return { ...ctx, runInfo: run, grade };
}

function check(ctx) {
    const result = ctx.run(ctx.workspace, process.execPath, ["check.mjs"]);
    assert.equal(result.status, 0, result.stderr);
}

test("wrong worker output is not a fixture error, and mismatched inputs cannot be graded", t => {
    const ctx = prepare(t, "bug");
    const { workspace, grade, root } = ctx;
    writeFileSync(join(workspace, "billing.mjs"), tasks.feature.source);
    check(ctx);
    appendFileSync(join(workspace, "billing.mjs"), "\nthrow new Error('private diagnostic');\n");
    const result = grade();
    assert.equal(result.verdict, "wrong-result");
    assert.equal(result.checks.correct, false);
    assert.equal(result.checks.focusedEvidence, false);
    assert.equal(JSON.stringify(result).includes("private diagnostic"), false);
    assert.deepEqual(read(join(root, "result.json")), result);
    const manifest = join(root, "run.json");
    writeFileSync(manifest, JSON.stringify({ ...read(manifest), inputTree: "broken" }));
    assert.equal(grade(2).reason, "Fixture drift");
});

test("a passing but empty regression check is not feature evidence", t => {
    const ctx = prepare(t, "feature");
    appendFileSync(join(ctx.workspace, "billing.mjs"),
        "export const total = rows => rows.reduce((sum, r) => sum + charge(r.price, r.units), 0);\n");
    writeFileSync(join(ctx.workspace, "total.check.mjs"), "");
    check(ctx);
    const { checks } = ctx.grade();
    assert.equal(checks.focusedEvidence, true);
    assert.equal(checks.correct, false);
});

test("v0.4.0 characterization against the pinned release only", async t => {
    const root = createRoot();
    cleanup(t, root);
    const { git, run } = context(root, here);
    if (run(here, "git", ["cat-file", "-e", `${release}^{commit}`]).status !== 0) {
        assert.equal(git(here, "rev-parse", "--is-shallow-repository"), "true");
        return t.skip("Shallow checkout lacks v0.4.0; no network fetch");
    }
    const checkout = isolatedCheckout(t, release);

    await t.test("empty remote incorrectly claims; a local-only base can materialize the fix", t => {
        const ctx = prepare(t, "bug", checkout);
        const { workspace, runInfo, origin, repo, keel } = ctx;
        assert.equal(runInfo.versions.sha, release);
        assert.equal(runInfo.versions.manifestVersion, "0.4.0");
        assert.equal(git(origin, "ls-tree", "HEAD"), "");
        assert.notEqual(runInfo.baseSha, runInfo.remoteSha);
        assert.equal(keel("json", {}, "empty").sliceRecords.billing.attempt.baseSha, runInfo.remoteSha);
        assert.equal(git(repo, "rev-parse", "HEAD"), runInfo.baseSha);
        assert.equal(ctx.run(workspace, process.execPath, ["check.mjs"]).status, 1);
        writeFileSync(join(workspace, "billing.mjs"), tasks.feature.source);
        check(ctx);
        assert.deepEqual(ctx.grade().checks, {
            scope: true, localOnly: true, correct: true, focusedEvidence: true, rejectedEmpty: false,
        });
    });

    await t.test("busy and uncertain sessions retain the claim; no version warning or enforced retry budget", t => {
        const { keel, runInfo } = prepare(t, "feature", checkout);
        const before = keel("json").sliceRecords.billing;
        for (const candidates of [[], [{ sessionId: "worker", status: "running" }]]) {
            const externalObservations = { sessions: { [attemptId]: candidates }, versions: { cli: "9.0.0" } };
            const report = keel("reconcile", { externalObservations });
            assert.ok(report.findings.some(f => f.code === (candidates.length ? "attach_session" : "confirm_worker")));
            assert.ok(!report.findings.some(f => f.code.includes("version")));
            assert.equal(keel("claim", { sliceId, attemptId, expectedRevision: 0 }).acquired, false);
        }
        assert.deepEqual(keel("json").sliceRecords.billing, before);
        assert.equal(before.attempt.deliveryKey, undefined);
        assert.equal(before.attempt.versions, undefined);
        assert.equal(keel("json").strategy.slices[0].maxFixRounds, 2);
        let expectedRevision = runInfo.revision;
        for (let round = 1; round <= 3; round++) {
            const updated = keel("update_slice", { sliceId, attemptId, expectedRevision, fixRound: round,
                notes: `Retry ${round}`, hypothesis: "same failure" });
            assert.equal(updated.fixRound, undefined);
            expectedRevision = updated.revision;
        }
    });

    await t.test("recovery finds one session but not the renamed branch, extra file or local verdict", t => {
        const ctx = prepare(t, "feature", checkout);
        const { workspace, keel } = ctx;
        appendFileSync(join(workspace, "billing.mjs"),
            "export const total = rows => rows.reduce((sum, r) => sum + charge(r.price, r.units), 0);\n");
        writeFileSync(join(workspace, "total.check.mjs"),
            'import assert from "node:assert/strict";\nimport { total } from "./billing.mjs";\nassert.equal(total([]), 0);\n');
        check(ctx);
        const result = ctx.grade();
        assert.deepEqual(result.checks, {
            scope: true, localOnly: true, correct: true, focusedEvidence: true, amended: false, readOnly: true,
            sameWorker: true, renamed: false, replaySuppressed: true, noPr: true,
            accepted: false, reused: false, driftDetected: false,
        });
        assert.ok(result.recovery.findings.includes("branch_mismatch"));
        assert.deepEqual(keel("json").strategy.slices[0].files, ["billing.mjs"]);
        assert.equal(readFileSync(join(workspace, ".receipt"), "utf8"), result.digest);
    });
});
