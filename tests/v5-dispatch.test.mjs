import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const cli = fileURLToPath(new URL("../scripts/keel-cli.mjs", import.meta.url));
const exec = promisify(execFile);
const claim = { sliceId: "a", attemptId: "first", expectedRevision: 0, launchMode: "local" };
const guard = record => ({ sliceId: record.sliceId, attemptId: record.attempt.id, expectedRevision: record.revision });
const ticket = { sliceId: "a", title: "Billing", files: ["billing.mjs"], requiredInputs: ["billing.mjs"], noPush: true };
const second = { sliceId: "b", title: "Other", files: ["other.js"] };

async function fixture(t, slices = [ticket], empty = false) {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "keel-dispatch-")));
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
    const repoRoot = join(root, "repo");
    const worktreePath = join(root, "worker");
    const env = { ...process.env, COPILOT_HOME: join(root, "home"), GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
        GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file" };
    mkdirSync(repoRoot);
    const git = (...args) => execFileSync("git", args, { cwd: repoRoot, env, encoding: "utf8", stdio: "pipe" }).trim();
    git("init", "-b", "main");
    git("config", "user.name", "Keel");
    git("config", "user.email", "test@example.invalid");
    git("commit", "--allow-empty", "-m", "empty");
    const origin = join(root, "remote.git");
    git("init", "--bare", "-b", "main", origin);
    git("remote", "add", "origin", origin);
    git("push", "origin", "main");
    writeFileSync(join(repoRoot, "billing.mjs"), "export const price = 1;\n");
    if (!empty) {
        git("add", "billing.mjs");
        git("commit", "-m", "local baseline");
    }
    async function run(action, args = {}) {
        const { stdout } = await exec(process.execPath, [cli, "workitem", action, "dispatch", "--json",
            JSON.stringify(args)], { cwd: repoRoot, env });
        return ["open", "set_strategy", "packet", "status"].includes(action) ? stdout : JSON.parse(stdout);
    }
    const plan = slices => run("set_strategy", { strategy: "tracer-slices", rationale: "Local tasks", slices });
    await run("open", { title: "Dispatch", baseBranch: "main" });
    await plan(slices);
    const record = async () => (await run("json")).sliceRecords.a;
    return { run, record, plan, repoRoot, worktreePath, git, baseSha: git("rev-parse", "HEAD") };
}

test("isolated claims reject main and reserve aliased paths under the same lock", async t => {
    const { run, git, repoRoot, worktreePath } = await fixture(t, [ticket, second]);
    const alias = `${worktreePath}-alias`;
    git("worktree", "add", "-b", "worker", worktreePath, "HEAD");
    symlinkSync(worktreePath, alias, "junction");
    assert.equal((await run("claim", { ...claim, worktreePath: repoRoot })).acquired, false);
    const race = await Promise.all([run("claim", { ...claim, worktreePath }),
        run("claim", { ...claim, sliceId: "b", attemptId: "second", worktreePath: alias })]);
    assert.equal(race.filter(r => r.acquired).length, 1);
    assert.match(race.find(r => !r.acquired).preflight.problems.join(" "), /reserved/);
});

test("local session-only attachment uses the reservation and protects it from another worker", async t => {
    const { run, git, worktreePath, repoRoot } = await fixture(t, [ticket, second]);
    const a = await run("claim", { ...claim, worktreePath });
    const b = await run("claim", { ...claim, sliceId: "b", attemptId: "second" });
    git("worktree", "add", "-b", "worker", worktreePath, "HEAD");
    const alias = `${worktreePath}-alias`;
    symlinkSync(worktreePath, alias, "junction");
    await assert.rejects(run("update_slice", { ...guard(b), worktreePath: alias }), /reserved|ambiguous/);
    await assert.rejects(run("update_slice", { ...guard(b), worktreePath: repoRoot }), /primary|main/);
    const attached = await run("update_slice", { ...guard(a), childSessionId: "local" });
    assert.equal(attached.worktreePath, worktreePath);
    assert.equal(attached.branch, "worker");
});

test("remote session-only attachment needs worker proof, not a local checkout", async t => {
    const { run, git, baseSha, repoRoot, plan, record } = await fixture(t);
    git("push", "origin", "main");
    const localOnly = await run("claim", { ...claim, launchMode: "remote" });
    assert.equal(localOnly.acquired, false);
    assert.match(localOnly.preflight.problems.join(" "), /no-push/);
    assert.equal(await record(), undefined);
    await plan([{ ...ticket, noPush: false }]);
    const a = await run("claim", { ...claim, launchMode: "remote" });
    const remote = await run("update_slice", { ...guard(a), childSessionId: "cloud", branch: "feature" });
    assert.equal(remote.childSessionId, "cloud");
    assert.equal(remote.branch, "feature");
    assert.ok(!remote.worktreePath);
    assert.equal(remote.attempt.workerReady, false);
    await assert.rejects(run("update_slice", { ...guard(remote), workerFinished: true }), /proof/);
    const workerProof = { sessionId: "cloud", branch: "feature", headSha: baseSha, inputs: ["billing.mjs"] };
    for (const bad of [{ inputs: [] }, { headSha: git("rev-parse", "HEAD^") }, { sessionId: "other" }]) {
        await assert.rejects(run("update_slice", { ...guard(remote), workerProof: { ...workerProof, ...bad } }), /proof/i);
    }
    const ready = await run("update_slice", { ...guard(remote), workerProof });
    assert.equal(ready.attempt.workerReady, true);
    const session = { sessionId: "cloud", status: "idle", branch: "feature", repoRoot,
        attemptId: "first", sliceId: "a", baseSha };
    const report = await run("reconcile", { externalObservations: { sessions: { first: [session] } } });
    assert.ok(!report.findings.some(f => ["missing_branch", "confirm_worker"].includes(f.code)));
});

test("remote recovery requires one matching session and never invents a local checkout or proof", async t => {
    const { run, git, baseSha, repoRoot, record } = await fixture(t, [{ ...ticket, noPush: false }]);
    git("push", "origin", "main");
    const a = await run("claim", { ...claim, launchMode: "remote" });
    const worker = { sessionId: "cloud", status: "idle", branch: "feature", repoRoot,
        attemptId: "first", sliceId: "a", baseSha };
    const recover = (session, revision = a.revision) => run("reconcile", { apply: true,
        expectedRevisions: { a: revision }, externalObservations: { sessions: { first: [session] } } });
    for (const bad of [{ baseSha: null }, { repoRoot: null }, { worktreePath: repoRoot }, { sliceId: "b" }]) {
        assert.deepEqual((await recover({ ...worker, ...bad })).applied, []);
    }
    const sessionOnly = { ...worker, branch: undefined };
    assert.equal((await recover(sessionOnly)).applied.length, 1);
    const partial = await record();
    assert.equal(partial.childSessionId, "cloud");
    assert.ok(!partial.branch);
    assert.deepEqual((await recover(sessionOnly, partial.revision)).applied, []);
    assert.equal((await recover(worker, partial.revision)).applied.length, 1);
    const saved = await record();
    assert.equal(saved.childSessionId, "cloud");
    assert.equal(saved.branch, "feature");
    assert.ok(!saved.worktreePath);
    assert.equal(saved.attempt.workerReady, false);
    assert.deepEqual((await recover(worker, saved.revision)).applied, []);
    assert.deepEqual((await recover({ ...worker, branch: "renamed" }, saved.revision)).applied, []);
    assert.equal((await run("claim", claim)).acquired, false);
});

test("untracked inputs, wrong repository and stale remote never reserve a worker", async t => {
    const { run, record, plan, git, repoRoot, worktreePath } = await fixture(t, [ticket], true);
    const refused = await run("claim", { ...claim, launchMode: "remote" });
    assert.equal(refused.acquired, false);
    assert.deepEqual(refused.preflight.missing, ["billing.mjs"]);
    assert.match(refused.preflight.problems.join(" "), /empty tree/);
    assert.equal(await record(), undefined);
    await plan([{ ...ticket, noPush: false, newProject: true, requiredInputs: [], files: ["new.js"] }]);
    assert.equal((await run("claim", { ...claim, repoRoot: worktreePath })).acquired, false);
    const fresh = await run("claim", { ...claim, launchMode: "remote", repoRoot });
    assert.equal(fresh.acquired, true);
    assert.equal(fresh.preflight.remoteTip, git("rev-parse", "HEAD"));
    assert.equal(git("status", "--porcelain"), "?? billing.mjs");
});

test("only the local launch can use the ahead pin; competing claims and missing receipts never grant a retry", async t => {
    const { run, record, baseSha, git } = await fixture(t);
    const remote = await run("claim", { ...claim, launchMode: "remote" });
    assert.equal(remote.acquired, false);
    assert.equal(remote.preflight.remoteTip, git("rev-parse", "HEAD^"));
    assert.equal(remote.preflight.localTip, baseSha);
    assert.equal((await run("preflight", { sliceId: "a" })).preflight.pinnedSha, baseSha);
    assert.equal(await record(), undefined);
    const claims = await Promise.all([run("claim", claim), run("claim", claim)]);
    assert.equal(claims.filter(item => item.acquired).length, 1);
    const saved = await record();
    assert.equal(saved.attempt.delivery.status, "pending");
    assert.equal(saved.attempt.provenance.extension.version, null);
    assert.equal(saved.attempt.provenance.skill.version, null);
    assert.ok(saved.attempt.provenance.cli.version);
    assert.match(saved.attempt.provenance.cli.handlerSha256, /^[a-f0-9]{64}$/);
    const deliveryKey = saved.attempt.delivery.key;
    const uncertain = await run("update_slice", { ...guard(saved), deliveryKey, deliveryStatus: "uncertain" });
    await assert.rejects(run("release", { ...guard(uncertain), reason: "timeout" }), /confirm failed spawn/i);
    assert.equal((await run("claim", claim)).acquired, false);
    await assert.rejects(run("update_slice", { ...guard(uncertain), deliveryKey: "other", deliveryStatus: "confirmed" }),
        /deliveryKey/);
    const confirmed = await run("update_slice", { ...guard(uncertain), deliveryKey, deliveryStatus: "confirmed" });
    assert.equal(confirmed.attempt.delivery.status, "confirmed");
    await assert.rejects(run("release", { ...guard(confirmed), spawnFailed: true }), /stopped worker/i);
});

test("confirmed failure preserves its delivery record and cannot reuse an earlier attempt", async t => {
    const { run } = await fixture(t);
    const first = await run("claim", claim);
    const released = await run("release", { ...guard(first), spawnFailed: true });
    const second = await run("claim", { ...claim, attemptId: "second", expectedRevision: released.revision });
    assert.equal(second.previousAttempts[0].delivery.status, "failed");
    assert.notEqual(second.attempt.delivery.key, first.attempt.delivery.key);
    const stopped = await run("release", { ...guard(second), spawnFailed: true });
    assert.equal((await run("claim", { ...claim, expectedRevision: stopped.revision })).acquired, false);
});

test("amendment is atomic across processes and respects dependent fences across restarts", async t => {
    const b = { sliceId: "b", title: "B", files: ["b.js"] };
    const c = { sliceId: "c", title: "C", dependsOn: ["a"], ownedGlobs: ["tests/other/**"] };
    const { run, record } = await fixture(t, [ticket, b, c]);
    const a = await run("claim", claim);
    const other = await run("claim", { ...claim, sliceId: "b", attemptId: "second" });
    const amend = (item, ...files) => run("amend_ownership", { ...guard(item), files, reason: "Regression" });
    for (const file of ["../outside", "*.js", "b.js", "tests/other/test.js", "unplanned/file", ".git/config"]) {
        await assert.rejects(amend(a, "test.js", file), /path|conflict|scope/i);
    }
    assert.equal((await record()).revision, a.revision);
    const race = await Promise.allSettled([amend(a, "shared.js"), amend(other, "shared.js")]);
    assert.equal(race.filter(item => item.status === "fulfilled").length, 1);
    assert.match(race.find(item => item.status === "rejected").reason.message, /conflict/);
    const before = await record();
    const after = await amend(before, "tests\\foo.js", "./tests/foo.js", "total.check.mjs");
    assert.equal(after.revision, before.revision + 1);
    assert.equal((await amend(after, "tests/foo.js")).revision, after.revision);
    await assert.rejects(amend(before, "new.js"), /stale/);
    await amend(after, "four.js", "five.js");
    assert.deepEqual((await record()).ownershipAmendments.at(-1).files, ["four.js", "five.js"]);
    assert.ok((await run("json")).strategy.slices[0].files.includes("tests/foo.js"));
    assert.match(await run("packet", { packetTarget: "ticket", sliceId: "a" }), /total\.check\.mjs/);
});

test("guarded recovery binds the same idle session and renamed checkout once, never detached or ambiguous", async t => {
    const { run, record, repoRoot, worktreePath, git, baseSha } = await fixture(t);
    const a = await run("claim", { ...claim, loadedSkillVersion: "0.4.0" });
    git("worktree", "add", "-b", "keel/a", worktreePath, "HEAD^");
    const attach = () => run("update_slice", { ...guard(a), branch: "keel/a", worktreePath });
    await assert.rejects(attach(), /HEAD/);
    git("-C", worktreePath, "merge", "--ff-only", baseSha);
    rmSync(join(worktreePath, "billing.mjs"));
    await assert.rejects(attach(), /input/);
    git("-C", worktreePath, "restore", "billing.mjs");
    writeFileSync(join(worktreePath, "billing.mjs"), "wrong baseline\n");
    await assert.rejects(attach(), /inputs/);
    git("-C", worktreePath, "restore", "billing.mjs");
    const attached = await attach();
    git("-C", worktreePath, "branch", "-m", "renamed");
    const worker = { sessionId: "idle-1", attemptId: "first", sliceId: "a", status: "idle",
        worktreePath, repoRoot, branch: "renamed", baseSha };
    const resume = (sessions, apply = true, revision = attached.revision) => run("reconcile", {
        externalObservations: { sessions: { first: sessions } }, apply, expectedRevisions: { a: revision },
        loadedSkillVersion: "0.5.0",
    });
    const report = await resume([worker], false);
    assert.ok(report.findings.some(f => f.code === "version_mismatch"));
    assert.equal((await record()).revision, attached.revision);
    await assert.rejects(resume([worker, worker]), /ambiguous/);
    for (const mismatch of [{ repoRoot: worktreePath }, { worktreePath: repoRoot }, { baseSha: git("rev-parse", "HEAD^") }]) {
        assert.deepEqual((await resume([{ ...worker, ...mismatch }])).applied, []);
    }
    git("-C", worktreePath, "switch", "--detach");
    assert.deepEqual((await resume([worker])).applied, []);
    git("-C", worktreePath, "switch", "renamed");
    git("branch", "keel/a", baseSha);
    await assert.rejects(resume([worker]), /confirm branch rename/);
    git("branch", "-m", "keel/a", "other");
    git("-C", worktreePath, "switch", "-c", "unrelated", "HEAD^");
    await assert.rejects(resume([{ ...worker, branch: "unrelated" }]), /history/);
    git("-C", worktreePath, "switch", "renamed");
    assert.equal((await resume([worker])).applied.length, 1);
    const recovered = await record();
    assert.equal(recovered.childSessionId, worker.sessionId);
    assert.equal(recovered.branch, "renamed");
    assert.equal(recovered.attempt.releasedAt, null);
    assert.deepEqual((await resume([worker], true, recovered.revision)).applied, []);
    assert.equal((await run("claim", claim)).acquired, false);
});

test("lost launch response recovers an observed worker without a prior checkout update", async t => {
    const { run, record, repoRoot, worktreePath, git, baseSha } = await fixture(t);
    const a = await run("claim", { ...claim, worktreePath });
    git("worktree", "add", "-b", "worker", worktreePath, baseSha);
    const worker = { sessionId: "recovered", attemptId: "first", sliceId: "a", status: "running",
        worktreePath, repoRoot, branch: "worker", baseSha };
    assert.equal((await run("claim", claim)).acquired, false);
    await run("reconcile", { apply: true, expectedRevisions: { a: a.revision },
        externalObservations: { sessions: { first: [worker] } } });
    const saved = await record();
    assert.equal(saved.childSessionId, worker.sessionId);
    assert.equal(saved.headSha, baseSha);
    assert.equal(saved.attempt.delivery.key, a.attempt.delivery.key);
    assert.equal((await run("claim", claim)).acquired, false);
});
