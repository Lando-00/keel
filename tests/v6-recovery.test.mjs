import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const checkout = fileURLToPath(new URL("../", import.meta.url));
const runner = join(checkout, "scripts", "evaluate-recovery.mjs");
const git = (...args) => execFileSync("git", args, { cwd: checkout, encoding: "utf8" }).trim();

test("a fresh coordinator recovers one live worker without releasing its reservation", () => {
    const result = spawnSync(process.execPath, [runner, checkout, "--require-v6"], {
        encoding: "utf8", timeout: 150000,
    });
    assert.ok(result.stdout, result.stderr || result.error?.message);
    const report = JSON.parse(result.stdout);
    const { baseline } = report;
    assert.equal(result.status, baseline ? 1 : 0, result.stderr || result.stdout);
    assert.equal(report.sha, git("rev-parse", "HEAD"));
    assert.deepEqual(report.missing, baseline ? ["resume", "audit"] : []);
    assert.deepEqual(report.starts.map(({ worker }) => worker.sliceId), ["a", "b"]);
    assert.equal(new Set(report.starts.map(start => start.pid)).size, 2);
    assert.equal(report.claims.a.childSessionId, report.starts[0].worker.sessionId);
    assert.equal(report.claims.a.attempt.delivery.key, report.starts[0].worker.deliveryKey);
    assert.equal(report.decisions.length, 1);
    if (baseline) assert.deepEqual(report.revisions, [1, 1, 2]);
    else assert.notEqual(report.audit.status, "complete");
});

test("a missing checkout cannot count as a v0.5 control", () => {
    const result = spawnSync(process.execPath, [runner, join(checkout, "plugin.json")], { encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
});
