import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
    evidencePacket, fingerprintLocal, formatHandoff, hasPairedMeasurements, localEvidence, localEvidenceStatus, localStatus,
    retryDecision, reusableEvidence, shouldNotify,
} from "../extensions/keel/lib/evidence.mjs";

function fixture(t) {
    const cwd = mkdtempSync(join(tmpdir(), "keel-evidence-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
    const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    const write = (path, value) => writeFileSync(join(cwd, path), value);
    git("init", "-q");
    git("config", "core.autocrlf", "false");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.invalid");
    mkdirSync(join(cwd, "src"));
    write("src/app.js", "private source");
    write("config", "private input");
    write(".gitignore", ".receipt\n");
    git("add", ".");
    git("commit", "-qm", "Base");
    write(".receipt", "private receipt");
    const slice = { noPush: true, files: ["test.js"], ownedGlobs: ["src/**"], requiredInputs: ["config"] };
    const proof = { noPush: true, checks: { testsPassed: true, codeReviewClean: true },
        review: "Diff reviewed", outcome: "Smoke passed", evidencePath: ".receipt" };
    return { cwd, git, write, slice, proof, attemptId: "app-1", baseSha: git("rev-parse", "HEAD") };
}

test("current no-push proof survives restart and unrelated dirt, never confers verification", async t => {
    const ctx = fixture(t);
    const saved = JSON.parse(JSON.stringify(await localEvidence(ctx)));
    ctx.write("notes", "unrelated");
    assert.equal(await localEvidenceStatus({ ...ctx, localCompletion: saved }), "current");
    assert.match(localStatus({ localCompletion: saved, unrelatedPaths: ["notes"] }), /current.*no PR verdict.*notes/);
    assert.equal(saved.verification, undefined);
    assert.equal(saved.pr, undefined);
    const again = await localEvidence(ctx);
    assert.ok(reusableEvidence(saved, again));
    for (const policy of [{ independent: true }, { contradictory: true }]) {
        assert.equal(reusableEvidence(saved, again, policy), false);
    }
    assert.equal(reusableEvidence(null, again), false);
    assert.equal(reusableEvidence({ ...saved, status: "stale" }, again), false);
    assert.doesNotMatch(JSON.stringify([saved, await fingerprintLocal(ctx)]), /private/);
    for (const change of [{ attemptId: "app-2" }, { baseSha: "a".repeat(40) },
        { slice: { ...ctx.slice, files: ["test.js", "extra"] } }]) {
        assert.equal(await localEvidenceStatus({ ...ctx, localCompletion: saved, ...change }), "stale");
    }
    ctx.write(".receipt", "replacement");
    assert.equal(await localEvidenceStatus({ ...ctx, localCompletion: saved }), "stale");
    rmSync(join(ctx.cwd, ".receipt"));
    assert.equal(await localEvidenceStatus({ ...ctx, localCompletion: saved }), "stale");
});

test("source digest covers required inputs, untracked edits, renames, staged deletions and modes", async t => {
    const ctx = fixture(t);
    const { cwd, git, write } = ctx;
    const change = async mutate => {
        const localCompletion = await localEvidence(ctx);
        mutate();
        assert.equal(await localEvidenceStatus({ ...ctx, localCompletion }), "stale");
    };
    await change(() => write("config", "changed input"));
    await change(() => write("test.js", "new test"));
    await change(() => write("test.js", "new edit"));
    await change(() => write("src/other.js", "untracked"));
    await change(() => renameSync(join(cwd, "src/other.js"), join(cwd, "src/moved.js")));
    await change(() => write("src/app.js", "edited"));
    if (process.platform !== "win32") await change(() => chmodSync(join(cwd, "src/app.js"), 0o755));
    await change(() => git("update-index", "--chmod=+x", "src/app.js"));
    await change(() => git("rm", "-fq", "src/app.js"));
    const before = await fingerprintLocal(ctx);
    git("commit", "-qm", "Deletion");
    const after = await fingerprintLocal({ ...ctx, baseSha: git("rev-parse", "HEAD") });
    assert.notEqual(before.digest, after.digest);
});

test("local evidence requires explicit permission and complete passing results", async t => {
    const ctx = fixture(t);
    const { proof } = ctx;
    const previous = await localEvidence(ctx);
    ctx.write("src/app.js", "different source");
    await assert.rejects(localEvidence({ ...ctx, previous }), /fresh receipt/);
    const { digest } = await fingerprintLocal(ctx);
    assert.equal((await localEvidence({ ...ctx, previous, proof: { ...proof, digest } })).digest, digest);
    await assert.rejects(localEvidence({ ...ctx, slice: { ...ctx.slice, noPush: false } }));
    for (const override of [{ noPush: false }, { outcome: " " }, { review: "" }, { evidencePath: "absent" },
        { evidencePath: "../outside" }, { checks: { testsPassed: true } }, { digest: "old" },
        { checks: { ...proof.checks, fenceClean: false } }, { checks: { ...proof.checks, testsPassed: false } }]) {
        await assert.rejects(localEvidence({ ...ctx, proof: { ...proof, ...override } }));
    }
    ctx.write(".receipt", "");
    await assert.rejects(localEvidence(ctx));
});

test("paired desktop evidence must measure the claimed signal", () => {
    const measurements = { signal: "FPS", measuredSignal: "FPS", warmedUp: true, exclusiveOwner: "worker",
        pairs: [{ before: 40, after: 46 }, { before: 41, after: 48 }], spread: 1 };
    assert.ok(hasPairedMeasurements(measurements));
    for (const override of [{ measuredSignal: "window moves" }, { warmedUp: false }, { spread: undefined },
        { pairs: [{ before: 54, after: 0 }] }, { exclusiveOwner: "" }]) {
        assert.equal(hasPairedMeasurements({ ...measurements, ...override }), false);
    }
});

test("links never expose target bytes or allow evidence through a linked ancestor", async t => {
    const ctx = fixture(t);
    const { cwd, write } = ctx;
    mkdirSync(join(cwd, "elsewhere"));
    write("elsewhere/file", "private");
    symlinkSync(join(cwd, "elsewhere"), join(cwd, "src/link"), "junction");
    const before = await fingerprintLocal(ctx);
    write("elsewhere/file", "updated");
    assert.equal((await fingerprintLocal(ctx)).digest, before.digest);
    ctx.proof.evidencePath = "src/link/file";
    await assert.rejects(localEvidence(ctx), /traverse/);
    ctx.slice.requiredInputs.push("src/link/file");
    await assert.rejects(fingerprintLocal(ctx), /traverse/);
});

test("retry policy counts persisted rounds, not attempts, and rejects repeats early", () => {
    const first = { hypothesis: "wrong default", evidenceDigest: "abc" };
    assert.ok(retryDecision(first).allowed);
    assert.equal(retryDecision({}).allowed, false);
    const history = [first];
    assert.equal(retryDecision({ history, hypothesis: " Wrong   DEFAULT ", evidenceDigest: "abc" }).allowed, false);
    assert.ok(retryDecision({ history, evidenceDigest: "def" }).allowed);
    assert.ok(retryDecision({ history, hypothesis: "stale cache" }).allowed);
    assert.equal(retryDecision({ history, maxFixRounds: 1, hypothesis: "new" }).allowed, false);
    const restored = JSON.parse(JSON.stringify([...history, { evidenceDigest: "def" }]));
    assert.equal(retryDecision({ history: restored, maxFixRounds: 3, evidenceDigest: "ghi" }).allowed, false);
});

test("one busy worker sends a single handoff, not progress or host reminders", () => {
    const events = [{ event: "busy" }, { event: "progress" }, { event: "completion", source: "host" },
        { event: "completion" }, { event: "completion", alreadyReported: true }];
    assert.deepEqual(events.filter(shouldNotify), [{ event: "completion" }]);
    for (const event of ["blocker", "decision", "invalidation"]) assert.ok(shouldNotify({ event }));
    const packet = evidencePacket({ outcome: "Fix zero", invariants: "Keep null", scope: ["app.js"],
        evidenceOwner: "worker", exitChecks: ["node check"], stopCondition: "Two retries" });
    assert.match(packet, /Evidence owner: worker/);
    assert.match(packet, /Choose the method/);
    const handoff = { attemptId: "a1", digest: "d1", outcome: "Passed", evidencePath: ".receipt",
        limits: "Local only", decisions: "None" };
    for (const value of Object.values(handoff)) assert.ok(formatHandoff(handoff).includes(value));
    assert.throws(() => formatHandoff({ ...handoff, digest: null }));
});
