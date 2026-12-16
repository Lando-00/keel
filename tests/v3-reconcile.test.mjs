import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { observeGit, reconcile } from "../extensions/keel/lib/reconcile.mjs";

function git(cwd, ...args) {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function repository(t) {
    const root = mkdtempSync(join(tmpdir(), "keel reconciliation "));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const cwd = join(root, "app");
    git(root, "init", "-b", "release", cwd);
    git(cwd, "config", "user.email", "test@example.com");
    git(cwd, "config", "user.name", "Keel Test");
    git(cwd, "commit", "--allow-empty", "-m", "base");
    function checkout(name, branch = `keel/${name}`) {
        const path = join(root, "app.worktrees", name);
        git(cwd, "worktree", "add", "-b", branch, path);
        return path;
    }
    return { cwd, root, checkout };
}

function plan(sliceRecords, order = Object.keys(sliceRecords)) {
    return {
        slug: "core",
        baseBranch: "release",
        strategy: { slices: order.map((sliceId) => ({ sliceId })) },
        sliceRecords,
    };
}

test("linked checkout distinguishes published, local, stacked and refreshed workstream tips", async (t) => {
    const { root, cwd, checkout } = repository(t);
    const origin = join(root, "origin.git");
    git(root, "init", "--bare", origin);
    git(cwd, "remote", "add", "origin", origin);
    const worker = checkout("parent");
    const published = git(worker, "rev-parse", "HEAD");
    git(worker, "push", "-u", "origin", "keel/parent");
    git(worker, "commit", "--allow-empty", "-m", "unpublished");
    const local = git(worker, "rev-parse", "HEAD");
    git(cwd, "commit", "--allow-empty", "-m", "advance base");
    const base = git(cwd, "rev-parse", "HEAD");
    git(cwd, "branch", "landed", published);
    git(cwd, "branch", "-d", "landed");
    git(cwd, "tag", "landed", local);
    const ws = plan({
        parent: { branch: "keel/parent", state: "verified" },
        child: { attempt: { id: "a", baseBranch: "keel/parent" } },
        merged: { state: "merged", branch: "landed", landedSha: published },
        active: { state: "in_progress", branch: "landed", worktreePath: join(root, "gone") },
        divergent: { pr: "merged", landedSha: local },
        unavailable: { pr: "merged", landedSha: "f".repeat(40) },
    });
    const obs = await observeGit({ cwd: worker, ws });
    assert.equal(obs.baseSha, base);
    assert.equal(obs.slices.parent.baseSha, base);
    assert.equal(obs.slices.parent.headSha, local);
    assert.equal(obs.slices.parent.publishedSha, published);
    assert.equal(obs.slices.parent.dirty, false);
    assert.equal(obs.slices.child.targetBranch, "keel/parent");
    assert.equal(obs.slices.child.baseSha, local);
    assert.equal(obs.slices.merged.headSha, null);
    assert.equal(obs.slices.merged.landingConfirmed, true);
    assert.equal(obs.slices.divergent.landingConfirmed, false);
    assert.equal(obs.slices.unavailable.landingConfirmed, null);
    assert.ok(obs.slices.unavailable.problems.includes("landing_unknown"));
    const { findings } = reconcile(ws, obs);
    assert.ok(!findings.some((f) => f.sliceId === "merged"));
    for (const code of ["missing_branch", "missing_worktree"]) {
        assert.ok(findings.some((f) => f.sliceId === "active" && f.code === code));
    }
});

test("dirty, detached, prunable and unmatched checkouts yield stable inspection-only reports", async (t) => {
    const { cwd, checkout } = repository(t);
    const worker = checkout("worker");
    git(worker, "checkout", "--detach");
    git(worker, "commit", "--allow-empty", "-m", "detached work");
    git(worker, "config", "status.showUntrackedFiles", "no");
    writeFileSync(join(worker, "pending"), "preserve");
    const index = git(worker, "rev-parse", "--path-format=absolute", "--git-path", "index");
    const before = readFileSync(index);
    const missing = checkout("gone");
    rmSync(missing, { recursive: true, force: true });
    checkout("z");
    checkout("a");
    checkout("other", "feature/unrelated");
    const ws = plan({
        A: { state: "verified", branch: "keel/gone", worktreePath: missing },
        Z: { state: "verified", branch: "keel/worker", worktreePath: worker },
    }, ["Z", "A"]);
    const obs = await observeGit({ cwd, ws });
    assert.equal(obs.slices.Z.headSha, git(worker, "rev-parse", "HEAD"));
    assert.equal(obs.slices.Z.dirty, true);
    assert.equal(obs.slices.A.dirty, null);
    assert.deepEqual(obs.unmatchedWorktrees.map((w) => w.branch), ["keel/a", "keel/z"]);
    const report = reconcile(ws, obs);
    assert.equal(JSON.stringify(report), JSON.stringify(reconcile(ws, await observeGit({ cwd, ws }))));
    assert.deepEqual(report.findings.map((f) => [f.sliceId, f.code]), [
        ["Z", "detached_head"], ["Z", "dirty_worktree"], ["A", "prunable_worktree"],
        [null, "orphan_worktree"], [null, "orphan_worktree"],
    ]);
    assert.deepEqual(readFileSync(index), before);
    assert.equal(readFileSync(join(worker, "pending"), "utf8"), "preserve");
    assert.equal(existsSync(join(cwd, ".git", "keel")), false);
});

test("wrong checkout branch and unresolved targets remain explicit", async (t) => {
    const { cwd, checkout } = repository(t);
    const worktreePath = checkout("worker");
    git(worktreePath, "checkout", "-b", "other");
    const ws = plan({
        A: { state: "verified", branch: "keel/worker", worktreePath, targetBranch: "gone" },
        B: { state: "in_progress", branch: "--invalid" },
    });
    const obs = await observeGit({ cwd, ws });
    assert.equal(obs.slices.A.baseSha, null);
    assert.equal(obs.slices.A.branch, "other");
    assert.ok(obs.slices.A.problems.includes("missing_target_branch"));
    assert.ok(obs.slices.B.problems.includes("invalid_branch_ref"));
    assert.ok(reconcile(ws, obs).findings.some((f) => f.code === "branch_mismatch"));
});

test("only the current, unambiguous attempt can attach or release a worker", () => {
    const running = { sessionId: "live", status: "running" };
    const stopped = { sessionId: "old", status: "stopped" };
    function recovery(sessions, childSessionId = null, problems = []) {
        const ws = plan({ A: { attempt: { id: "current" }, childSessionId } });
        const obs = { slices: { A: { problems } } };
        return reconcile(ws, obs, { sessions: { current: sessions, previous: [stopped] } }).findings;
    }
    const [attach] = recovery([running]);
    assert.equal(attach.code, "attach_session");
    assert.equal(attach.observed, "live");
    assert.deepEqual(recovery([running], "live"), []);
    for (const candidates of [undefined, [], [running, { ...running, sessionId: "other" }],
        [{ status: "timeout" }], [{ ...stopped, attemptId: "previous" }]]) {
        assert.deepEqual(recovery(candidates).map((f) => f.code), ["confirm_worker"]);
    }
    assert.equal(recovery([stopped], "live")[0].code, "confirm_worker");
    assert.equal(recovery([stopped], "old", ["detached_head"])[0].code, "confirm_worker");
    for (const proof of [stopped, { status: "failed_launch" }]) {
        const [release] = recovery([proof]);
        assert.equal(release.code, "release_claim");
        assert.match(release.nextAction, /preserve/i);
    }
});

test("idle is not stopped and missing forge evidence is not a PR status", () => {
    const ws = plan({ A: { attempt: { id: "a" }, childSessionId: "worker" } });
    const sessions = { a: [{ sessionId: "worker", status: "idle" }] };
    const report = (status) => reconcile(ws, {}, { sessions, prs: { A: { status } } }).findings;
    assert.equal(report(undefined)[0].observed.pr, null);
    assert.equal(report("none")[0].code, "idle_without_pr");
    for (const status of ["open", "merged"]) {
        assert.deepEqual(report(status).map((f) => [f.code, f.observed]), [["pr_status", status]]);
    }
    assert.equal(reconcile(ws, {}).findings[0].observed, "unknown");
    const prs = { a: { status: "open" } };
    assert.deepEqual(reconcile(ws, {}, { sessions, prs }).findings.map((f) => f.code), ["pr_status"]);
    const stale = { a: [{ sessionId: "worker", sliceId: "B", status: "stopped" }] };
    assert.equal(reconcile(ws, {}, { sessions: stale }).findings[0].code, "confirm_worker");
    ws.sliceRecords.A.state = "pr_open";
    assert.deepEqual(reconcile(ws, {}, { sessions }).findings, []);
});

test("either local or forge drift invalidates the exact verified target and SHA pair", () => {
    const current = { targetBranch: "release", headSha: "1".repeat(40), baseSha: "2".repeat(40) };
    const checks = {
        verifiedTargetBranch: current.targetBranch,
        verifiedHeadSha: current.headSha,
        verifiedBaseSha: current.baseSha,
    };
    const ws = plan({ A: { state: "verified", pr: "open", checks } });
    const report = (local, forge) => reconcile(ws, { slices: { A: local } }, { prs: { A: forge } });
    assert.deepEqual(report(current, current), { workstream: "core", findings: [] });
    for (const key of Object.keys(current)) {
        const changed = { ...current, [key]: key === "targetBranch" ? "main" : "3".repeat(40) };
        for (const result of [report(changed, current), report(current, changed)]) {
            assert.deepEqual(result.findings.map((f) => f.code), ["verdict_drift"]);
            assert.match(result.findings[0].nextAction, /reverify|rerun/i);
        }
    }
});
