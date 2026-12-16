import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
    buildHandoffPacket,
    claimSlice,
    computeWorkstreamFrontier,
    getWorkstream,
    mutateWorkstream,
    openWorkstream,
    reconcileWorkstream,
    releaseSlice,
    setPrStrategy,
    updateSliceStatus,
} from "../extensions/keel/lib/store.mjs";

const STORE_MODULE_URL = new URL("../extensions/keel/lib/store.mjs", import.meta.url).href;

function git(cwd, args) {
    return execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
    }).trim();
}

function initRepo(dir, { branch = "release", bareRemote } = {}) {
    mkdirSync(join(dir, "src"), { recursive: true });
    git(dir, ["init", "-b", branch]);
    git(dir, ["config", "user.email", "test@example.com"]);
    git(dir, ["config", "user.name", "Keel Test"]);
    writeFileSync(join(dir, "src", "base.js"), "export const BASE = 1;\n", "utf8");
    git(dir, ["add", "."]);
    git(dir, ["commit", "-m", "chore: initial"]);
    if (bareRemote) {
        git(dir, ["init", "--bare", bareRemote]);
        git(dir, ["remote", "add", "origin", bareRemote]);
        git(dir, ["push", "-u", "origin", branch]);
    }
    return git(dir, ["rev-parse", "HEAD"]);
}

function runClaimWorker({ cwd, slug, sliceId, attemptId, expectedRevision, readyFile, goFile }) {
    const script = [
        `import { existsSync, writeFileSync } from "node:fs";`,
        `import { claimSlice } from ${JSON.stringify(STORE_MODULE_URL)};`,
        `writeFileSync(${JSON.stringify(readyFile)}, String(process.pid), "utf8");`,
        `while (!existsSync(${JSON.stringify(goFile)})) {`,
        `  await new Promise((resolve) => setTimeout(resolve, 10));`,
        `}`,
        `try {`,
        `  const res = await claimSlice({`,
        `    cwd: ${JSON.stringify(cwd)},`,
        `    slug: ${JSON.stringify(slug)},`,
        `    sliceId: ${JSON.stringify(sliceId)},`,
        `    attemptId: ${JSON.stringify(attemptId)},`,
        `    expectedRevision: ${JSON.stringify(expectedRevision)},`,
        `  });`,
        `  process.stdout.write(JSON.stringify({ ok: true, res }));`,
        `} catch (err) {`,
        `  process.stdout.write(JSON.stringify({ ok: false, error: err?.message || String(err) }));`,
        `}`,
    ].join("\n");

    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
            cwd,
            timeout: 30000,
            stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => {
            stdout += chunk;
        });
        child.stderr.on("data", (chunk) => {
            stderr += chunk;
        });
        child.on("error", reject);
        child.on("close", (code) => {
            if (code !== 0) {
                reject(new Error(`Worker exited with ${code}: ${stderr}`));
                return;
            }
            try {
                resolve(JSON.parse(stdout));
            } catch (err) {
                reject(new Error(`Invalid worker JSON '${stdout}': ${err.message}`));
            }
        });
    });
}

async function waitForFiles(files, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (files.every((f) => existsSync(f))) return;
        await new Promise((resolve) => setTimeout(resolve, 15));
    }
    throw new Error(`Timed out waiting for barrier files: ${files.join(", ")}`);
}

test("child-process races serialize same-slice, last-slot capacity, and exclusive resource claims", async (t) => {
    const sandbox = mkdtempSync(join(tmpdir(), "keel-v3-race-"));
    t.after(() => rmSync(sandbox, { recursive: true, force: true }));

    const repoDir = join(sandbox, "repo");
    initRepo(repoDir);

    await openWorkstream({ cwd: repoDir, slug: "race-ws", title: "Concurrency Race", baseBranch: "release" });
    await setPrStrategy({
        cwd: repoDir,
        slug: "race-ws",
        strategy: "parallel-integration",
        rationale: "Test serialized process races",
        maxConcurrentWorkers: 2,
        slices: [
            { sliceId: "a", title: "Slice A", ownedGlobs: ["src/a/**"], exclusiveResources: ["db"] },
            { sliceId: "b", title: "Slice B", ownedGlobs: ["src/b/**"], exclusiveResources: ["db"] },
            { sliceId: "c", title: "Slice C", ownedGlobs: ["src/c/**"] },
            { sliceId: "d", title: "Slice D", ownedGlobs: ["src/d/**"] },
        ],
    });

    const sameBarrier = join(sandbox, "barrier-same");
    mkdirSync(sameBarrier, { recursive: true });
    const go1 = join(sameBarrier, "go");
    const r1 = join(sameBarrier, "r1");
    const r2 = join(sameBarrier, "r2");
    const p1 = runClaimWorker({ cwd: repoDir, slug: "race-ws", sliceId: "a", attemptId: "att-a-1", expectedRevision: 0, readyFile: r1, goFile: go1 });
    const p2 = runClaimWorker({ cwd: repoDir, slug: "race-ws", sliceId: "a", attemptId: "att-a-2", expectedRevision: 0, readyFile: r2, goFile: go1 });
    await waitForFiles([r1, r2]);
    writeFileSync(go1, "go", "utf8");
    const sameResults = await Promise.all([p1, p2]);
    const sameWinners = sameResults.filter((r) => r.ok);
    const sameLosers = sameResults.filter((r) => !r.ok);
    assert.equal(sameWinners.length, 1);
    assert.equal(sameLosers.length, 1);
    assert.match(sameLosers[0].error, /stale expectedRevision/);
    assert.equal(sameWinners[0].res.acquired, true);
    assert.equal(sameWinners[0].res.revision, 1);

    await assert.rejects(
        () => claimSlice({ cwd: repoDir, slug: "race-ws", sliceId: "b", attemptId: "att-b-1", expectedRevision: 0 }),
        /reason: resource/,
    );

    const slotBarrier = join(sandbox, "barrier-slot");
    mkdirSync(slotBarrier, { recursive: true });
    const go2 = join(slotBarrier, "go");
    const r3 = join(slotBarrier, "r3");
    const r4 = join(slotBarrier, "r4");
    const p3 = runClaimWorker({ cwd: repoDir, slug: "race-ws", sliceId: "c", attemptId: "att-c-1", expectedRevision: 0, readyFile: r3, goFile: go2 });
    const p4 = runClaimWorker({ cwd: repoDir, slug: "race-ws", sliceId: "d", attemptId: "att-d-1", expectedRevision: 0, readyFile: r4, goFile: go2 });
    await waitForFiles([r3, r4]);
    writeFileSync(go2, "go", "utf8");
    const slotResults = await Promise.all([p3, p4]);
    const slotWinners = slotResults.filter((r) => r.ok);
    const slotLosers = slotResults.filter((r) => !r.ok);
    assert.equal(slotWinners.length, 1);
    assert.equal(slotLosers.length, 1);
    assert.equal(slotWinners[0].res.acquired, true);
    assert.match(slotLosers[0].error, /reason: capacity/);

    const ws = await getWorkstream({ cwd: repoDir, slug: "race-ws" });
    const activeSlices = Object.values(ws.sliceRecords).filter(
        (rec) => rec.attempt && rec.attempt.releasedAt == null,
    );
    assert.equal(activeSlices.length, 2);

    const brief = readFileSync(
        join(repoDir, ".git", "keel", "workstreams", "race-ws", "BRIEF.md"),
        "utf8",
    );
    assert.match(brief, /\[in_progress\]/);
});

test("replay is idempotent, release requires confirmed stop, and stale attempts/revisions are rejected", async (t) => {
    const sandbox = mkdtempSync(join(tmpdir(), "keel-v3-replay-"));
    t.after(() => rmSync(sandbox, { recursive: true, force: true }));

    const repoDir = join(sandbox, "repo");
    initRepo(repoDir);

    await openWorkstream({ cwd: repoDir, slug: "replay-ws", title: "Replay and Release", baseBranch: "release" });
    await setPrStrategy({
        cwd: repoDir,
        slug: "replay-ws",
        strategy: "parallel-integration",
        rationale: "Single slot replay test",
        maxConcurrentWorkers: 1,
        slices: [
            { sliceId: "01-a", title: "Slice A", ownedGlobs: ["src/a/**"] },
            { sliceId: "02-b", title: "Slice B", ownedGlobs: ["src/b/**"] },
        ],
    });

    const first = await claimSlice({
        cwd: repoDir,
        slug: "replay-ws",
        sliceId: "01-a",
        attemptId: "att-1",
        expectedRevision: 0,
    });
    assert.equal(first.acquired, true);
    assert.equal(first.revision, 1);

    const slicePath = join(repoDir, ".git", "keel", "workstreams", "replay-ws", "slices", "01-a.json");
    const bytesAfterFirst = readFileSync(slicePath, "utf8");

    const replay = await claimSlice({
        cwd: repoDir,
        slug: "replay-ws",
        sliceId: "01-a",
        attemptId: "att-1",
        expectedRevision: 0,
    });
    assert.equal(replay.acquired, false);
    assert.equal(replay.revision, 1);
    assert.equal(readFileSync(slicePath, "utf8"), bytesAfterFirst);

    await assert.rejects(
        () =>
            releaseSlice({
                cwd: repoDir,
                slug: "replay-ws",
                sliceId: "01-a",
                attemptId: "att-1",
                expectedRevision: 1,
                reason: "timeout",
            }),
        /Confirm failed spawn or stopped worker/,
    );

    const released = await releaseSlice({
        cwd: repoDir,
        slug: "replay-ws",
        sliceId: "01-a",
        attemptId: "att-1",
        expectedRevision: 1,
        reason: "spawn_failed",
    });
    assert.equal(released.state, "planned");
    assert.equal(released.revision, 2);
    assert.ok(released.attempt.releasedAt);
    assert.equal(released.attempt.releaseReason, "spawn_failed");

    await assert.rejects(
        () =>
            updateSliceStatus({
                cwd: repoDir,
                slug: "replay-ws",
                sliceId: "01-a",
                attemptId: "att-1",
                expectedRevision: 2,
                notes: "stale write",
            }),
        /Missing or superseded attemptId/,
    );

    const reclaimed = await claimSlice({
        cwd: repoDir,
        slug: "replay-ws",
        sliceId: "01-a",
        attemptId: "att-2",
        expectedRevision: 2,
    });
    assert.equal(reclaimed.acquired, true);
    assert.equal(reclaimed.revision, 3);
    await assert.rejects(releaseSlice({
        cwd: repoDir, sliceId: "01-a", attemptId: "att-1", expectedRevision: 3, workerStopped: true,
    }), /superseded attemptId/);

    await assert.rejects(
        () =>
            updateSliceStatus({
                cwd: repoDir,
                slug: "replay-ws",
                sliceId: "01-a",
                attemptId: "att-2",
                expectedRevision: 2,
                notes: "wrong rev",
            }),
        /Missing or stale expectedRevision/,
    );

    const prOpened = await updateSliceStatus({
        cwd: repoDir,
        slug: "replay-ws",
        sliceId: "01-a",
        attemptId: "att-2",
        expectedRevision: 3,
        childSessionId: "sess-a2",
        branch: "feat/a",
        prStatus: "open",
    });
    assert.equal(prOpened.pr, "open");
    assert.equal(prOpened.implementation, "in_progress");

    await assert.rejects(
        () =>
            claimSlice({
                cwd: repoDir,
                slug: "replay-ws",
                sliceId: "02-b",
                attemptId: "att-b-1",
                expectedRevision: 0,
            }),
        /reason: capacity/,
    );

    const finished = await updateSliceStatus({
        cwd: repoDir,
        slug: "replay-ws",
        sliceId: "01-a",
        attemptId: "att-2",
        expectedRevision: prOpened.revision,
        workerFinished: true,
    });
    assert.equal(finished.implementation, "done");
    assert.ok(finished.attempt.releasedAt);

    const claimedB = await claimSlice({
        cwd: repoDir,
        slug: "replay-ws",
        sliceId: "02-b",
        attemptId: "att-b-1",
        expectedRevision: 0,
    });
    assert.equal(claimedB.acquired, true);
    const interrupted = await releaseSlice({
        cwd: repoDir, sliceId: "02-b", attemptId: "att-b-1",
        expectedRevision: claimedB.revision, workerStopped: true, reason: "interrupted",
    });
    assert.equal(interrupted.state, "blocked");
});

test("real Git audits enforce clean tree and strict fence, detect live drift, stack planned children, and confirm merges", async (t) => {
    const sandbox = mkdtempSync(join(tmpdir(), "keel-v3-git-"));
    t.after(() => rmSync(sandbox, { recursive: true, force: true }));

    const repoDir = join(sandbox, "repo");
    const bareDir = join(sandbox, "origin.git");
    const baseSha = initRepo(repoDir, { branch: "release", bareRemote: bareDir });

    await openWorkstream({ cwd: repoDir, slug: "git-ws", title: "Real Git Audits", baseBranch: "release" });
    await setPrStrategy({
        cwd: repoDir,
        slug: "git-ws",
        strategy: "tracer-slices",
        rationale: "Parent A then stacked child B",
        maxConcurrentWorkers: 2,
        slices: [
            { sliceId: "01-parent", title: "Parent A", ownedGlobs: ["src/parent/**", "tests/parent.test.js"] },
            { sliceId: "02-child", title: "Child B", dependsOn: ["01-parent"], ownedGlobs: ["src/child/**"] },
        ],
    });

    const claimedA = await claimSlice({
        cwd: repoDir,
        slug: "git-ws",
        sliceId: "01-parent",
        attemptId: "att-a",
        expectedRevision: 0,
    });
    assert.equal(claimedA.acquired, true);
    assert.equal(claimedA.targetBranch, "release");
    assert.equal(claimedA.baseSha, baseSha);

    const wtA = join(sandbox, "wt-parent");
    git(repoDir, ["worktree", "add", "-b", "feat/01-parent", wtA, "release"]);
    mkdirSync(join(wtA, "src", "parent"), { recursive: true });
    writeFileSync(join(wtA, "src", "parent", "mod.js"), "export const PARENT = true;\n", "utf8");
    git(wtA, ["add", "."]);
    git(wtA, ["commit", "-m", "feat: parent module"]);
    const headA1 = git(wtA, ["rev-parse", "HEAD"]);
    await assert.rejects(updateSliceStatus({
        cwd: repoDir, sliceId: "01-parent", attemptId: "att-a", expectedRevision: claimedA.revision,
        branch: "feat/01-parent", worktreePath: wtA, headSha: headA1, state: "verified",
        checks: { testsPassed: true, codeReviewClean: true },
    }), /explicit baseSha and headSha/);

    writeFileSync(join(wtA, "src", "parent", "untracked.tmp"), "dirty\n", "utf8");
    await assert.rejects(
        () =>
            updateSliceStatus({
                cwd: repoDir,
                slug: "git-ws",
                sliceId: "01-parent",
                attemptId: "att-a",
                expectedRevision: claimedA.revision,
                branch: "feat/01-parent",
                worktreePath: wtA,
                baseSha,
                headSha: headA1,
                state: "verified",
                checks: { testsPassed: true, codeReviewClean: true, fenceClean: true },
            }),
        /clean worker tree|clean working tree/,
    );
    rmSync(join(wtA, "src", "parent", "untracked.tmp"));

    mkdirSync(join(wtA, "tests"), { recursive: true });
    writeFileSync(join(wtA, "tests", "undeclared.test.js"), "// outside fence\n", "utf8");
    git(wtA, ["add", "."]);
    git(wtA, ["commit", "-m", "test: undeclared"]);
    const headBadFence = git(wtA, ["rev-parse", "HEAD"]);

    await assert.rejects(
        () =>
            updateSliceStatus({
                cwd: repoDir,
                slug: "git-ws",
                sliceId: "01-parent",
                attemptId: "att-a",
                expectedRevision: claimedA.revision,
                branch: "feat/01-parent",
                worktreePath: wtA,
                baseSha,
                headSha: headBadFence,
                state: "verified",
                checks: { testsPassed: true, codeReviewClean: true, fenceClean: true },
            }),
        /tests\/undeclared\.test\.js/,
    );

    git(wtA, ["reset", "--hard", headA1]);
    const verifiedA = await updateSliceStatus({
        cwd: repoDir,
        slug: "git-ws",
        sliceId: "01-parent",
        attemptId: "att-a",
        expectedRevision: claimedA.revision,
        branch: "feat/01-parent",
        worktreePath: wtA,
        baseSha,
        headSha: headA1,
        state: "verified",
        checks: { testsPassed: true, codeReviewClean: true },
        prStatus: "open",
        workerFinished: true,
    });
    assert.equal(verifiedA.verification, "passed");
    assert.equal(verifiedA.checks.fenceClean, true);
    assert.equal(verifiedA.checks.verifiedTargetBranch, "release");
    assert.equal(verifiedA.pr, "open");
    assert.equal(verifiedA.implementation, "done");

    git(wtA, ["push", "-u", "origin", "feat/01-parent"]);
    const frontierReady = await computeWorkstreamFrontier({ cwd: repoDir, slug: "git-ws" });
    assert.deepEqual(
        frontierReady.ready.map((item) => item.sliceId),
        ["02-child"],
    );
    assert.equal(frontierReady.ready[0].suggestedBaseBranch, "feat/01-parent");
    assert.equal(frontierReady.ready[0].baseSha, headA1);

    const sliceAPath = join(repoDir, ".git", "keel", "workstreams", "git-ws", "slices", "01-parent.json");
    const sliceABytesBefore = readFileSync(sliceAPath, "utf8");
    writeFileSync(join(wtA, "src", "parent", "mod.js"), "export const PARENT = 2;\n", "utf8");
    git(wtA, ["add", "."]);
    git(wtA, ["commit", "-m", "feat: unverified drift"]);
    const frontierDrifted = await computeWorkstreamFrontier({ cwd: repoDir, slug: "git-ws" });
    assert.deepEqual(frontierDrifted.ready, []);
    assert.equal(frontierDrifted.blocked[0].sliceId, "02-child");
    assert.equal(readFileSync(sliceAPath, "utf8"), sliceABytesBefore);

    git(wtA, ["reset", "--hard", headA1]);
    const claimedB = await claimSlice({
        cwd: repoDir,
        slug: "git-ws",
        sliceId: "02-child",
        attemptId: "att-b",
        expectedRevision: 0,
    });
    assert.equal(claimedB.acquired, true);
    assert.equal(claimedB.targetBranch, "feat/01-parent");
    assert.equal(claimedB.baseSha, headA1);
    const packet = await buildHandoffPacket({ cwd: repoDir, target: "ticket", sliceId: "02-child" });
    assert.ok(packet.includes(`\`feat/01-parent\` at \`${headA1}\``));

    await assert.rejects(
        () =>
            updateSliceStatus({
                cwd: repoDir,
                slug: "git-ws",
                sliceId: "01-parent",
                expectedRevision: verifiedA.revision,
                prStatus: "merged",
                landedSha: headA1,
            }),
        /Merge requires a confirmed landing SHA/,
    );

    git(repoDir, ["worktree", "remove", wtA]);
    git(repoDir, ["merge", "--no-ff", "feat/01-parent", "-m", "Merge feat/01-parent"]);
    const mergeCommit = git(repoDir, ["rev-parse", "HEAD"]);
    git(repoDir, ["branch", "-D", "feat/01-parent"]);

    const mergedA = await updateSliceStatus({
        cwd: repoDir,
        slug: "git-ws",
        sliceId: "01-parent",
        expectedRevision: verifiedA.revision,
        prStatus: "merged",
        landedSha: mergeCommit,
    });
    assert.equal(mergedA.pr, "merged");
    assert.equal(mergedA.state, "merged");
    assert.equal(mergedA.landedSha, mergeCommit);
});

test("live old lock is never stolen, abandoned lock needs explicit offline recovery, and BRIEF failure reports committed-but-needs-refresh", async (t) => {
    const sandbox = mkdtempSync(join(tmpdir(), "keel-v3-lock-"));
    t.after(() => rmSync(sandbox, { recursive: true, force: true }));

    const repoDir = join(sandbox, "repo");
    initRepo(repoDir);

    await openWorkstream({ cwd: repoDir, slug: "lock-ws", title: "Lock Safety", baseBranch: "release" });
    await setPrStrategy({
        cwd: repoDir,
        slug: "lock-ws",
        strategy: "single-surgical",
        rationale: "Lock test",
        slices: [{ sliceId: "01-lock", title: "Lock slice", ownedGlobs: ["src/lock.js"] }],
    });

    const wsDir = join(repoDir, ".git", "keel", "workstreams", "lock-ws");
    const lockPath = join(wsDir, "workstream.lock");
    const holdReady = join(sandbox, "holder-ready");
    const holdStop = join(sandbox, "holder-stop");

    const holderScript = [
        `import { writeFileSync, existsSync } from "node:fs";`,
        `import { hostname } from "node:os";`,
        `const payload = { token: "tok-live-old", pid: process.pid, host: hostname(), createdAt: new Date(Date.now() - 600000).toISOString() };`,
        `writeFileSync(${JSON.stringify(lockPath)}, JSON.stringify(payload), { flag: "wx" });`,
        `writeFileSync(${JSON.stringify(holdReady)}, String(process.pid), "utf8");`,
        `while (!existsSync(${JSON.stringify(holdStop)})) {`,
        `  await new Promise((resolve) => setTimeout(resolve, 20));`,
        `}`,
    ].join("\n");

    const holder = spawn(process.execPath, ["--input-type=module", "-e", holderScript], {
        cwd: repoDir,
        stdio: "ignore",
    });
    const exited = new Promise((resolve) => holder.once("exit", resolve));
    t.after(async () => {
        try {
            writeFileSync(holdStop, "stop", "utf8");
        } catch {}
        if (holder.exitCode === null) {
            try {
                holder.kill("SIGKILL");
            } catch {}
            await exited;
        }
    });

    await waitForFiles([holdReady]);
    const oldTime = new Date(Date.now() - 600_000);
    utimesSync(lockPath, oldTime, oldTime);

    await assert.rejects(
        () =>
            claimSlice({
                cwd: repoDir,
                slug: "lock-ws",
                sliceId: "01-lock",
                attemptId: "att-1",
                expectedRevision: 0,
                lockTimeoutMs: 250,
            }),
        /Timed out acquiring lock/,
    );
    assert.equal(JSON.parse(readFileSync(lockPath, "utf8")).token, "tok-live-old");

    writeFileSync(holdStop, "stop", "utf8");
    await exited;

    await assert.rejects(
        () =>
            claimSlice({
                cwd: repoDir,
                slug: "lock-ws",
                sliceId: "01-lock",
                attemptId: "att-1",
                expectedRevision: 0,
                lockTimeoutMs: 200,
            }),
        /Timed out acquiring lock/,
    );

    rmSync(lockPath);
    const replacement = JSON.stringify({ pid: process.pid, token: "replacement" });
    await assert.rejects(mutateWorkstream({
        cwd: repoDir,
        mutate() {
            rmSync(lockPath);
            writeFileSync(lockPath, replacement, { flag: "wx" });
            throw new Error("writer interrupted");
        },
    }), /writer interrupted/);
    assert.equal(readFileSync(lockPath, "utf8"), replacement);
    rmSync(lockPath);
    const briefPath = join(wsDir, "BRIEF.md");
    rmSync(briefPath, { force: true });
    mkdirSync(briefPath);

    let caught;
    try {
        await claimSlice({
            cwd: repoDir,
            slug: "lock-ws",
            sliceId: "01-lock",
            attemptId: "att-after-recovery",
            expectedRevision: 0,
        });
    } catch (err) {
        caught = err;
    }
    assert.ok(caught);
    assert.equal(caught.code, "BRIEF_REFRESH_FAILED");
    assert.equal(caught.committed, true);
    assert.equal(caught.needsBriefRefresh, true);

    const ws = await getWorkstream({ cwd: repoDir, slug: "lock-ws" });
    assert.equal(ws.sliceRecords["01-lock"].revision, 1);
    assert.equal(ws.sliceRecords["01-lock"].attempt.id, "att-after-recovery");
});

test("setPrStrategy preserves partial policy selections and unknowns, normalizes resources, and rejects stranding active attempts", async (t) => {
    const sandbox = mkdtempSync(join(tmpdir(), "keel-v3-policy-"));
    t.after(() => rmSync(sandbox, { recursive: true, force: true }));

    const repoDir = join(sandbox, "repo");
    initRepo(repoDir);

    await openWorkstream({ cwd: repoDir, slug: "policy-ws", title: "Policy Preservation", baseBranch: "release" });

    const wsFile = join(repoDir, ".git", "keel", "workstreams", "policy-ws", "workstream.json");
    const seeded = JSON.parse(readFileSync(wsFile, "utf8"));
    seeded.customRootFlag = "keep-root";
    seeded.strategy.customStrategyField = { version: 99 };
    writeFileSync(wsFile, JSON.stringify(seeded, null, 2), "utf8");

    const locked = await setPrStrategy({
        cwd: repoDir,
        slug: "policy-ws",
        strategy: "parallel-integration",
        rationale: "Initial plan",
        maxConcurrentWorkers: 3,
        profile: "full",
        learn: true,
        slices: [
            {
                sliceId: "01-api",
                title: "API",
                ownedGlobs: ["src/api/**"],
                exclusiveResources: [" db ", "db", "migrations"],
                customSliceMeta: "preserve-slice",
            },
            {
                sliceId: "02-web",
                title: "Web",
                dependsOn: ["01-api"],
                ownedGlobs: ["src/web/**"],
            },
        ],
    });

    assert.equal(locked.customRootFlag, "keep-root");
    assert.deepEqual(locked.strategy.customStrategyField, { version: 99 });
    assert.equal(locked.strategy.maxConcurrentWorkers, 3);
    assert.equal(locked.strategy.profile, "full");
    assert.equal(locked.strategy.learn, true);
    assert.deepEqual(locked.strategy.slices[0].exclusiveResources, ["db", "migrations"]);
    assert.equal(locked.strategy.slices[0].customSliceMeta, "preserve-slice");

    const partial = await setPrStrategy({
        cwd: repoDir,
        slug: "policy-ws",
        profile: "quick",
    });
    assert.equal(partial.strategy.selected, "parallel-integration");
    assert.equal(partial.strategy.maxConcurrentWorkers, 3);
    assert.equal(partial.strategy.profile, "quick");
    assert.equal(partial.strategy.learn, true);
    assert.equal(partial.strategy.slices.length, 2);
    assert.equal(partial.strategy.slices[0].customSliceMeta, "preserve-slice");
    assert.deepEqual(partial.strategy.customStrategyField, { version: 99 });

    await assert.rejects(
        () =>
            setPrStrategy({
                cwd: repoDir,
                slug: "policy-ws",
                slices: [
                    { sliceId: "01-api", title: "API", ownedGlobs: ["src/api/**"], exclusiveResources: ["  "] },
                ],
            }),
        /Invalid exclusiveResources/,
    );

    await claimSlice({
        cwd: repoDir,
        slug: "policy-ws",
        sliceId: "01-api",
        attemptId: "att-api-1",
        expectedRevision: 0,
    });

    await assert.rejects(
        () =>
            setPrStrategy({
                cwd: repoDir,
                slug: "policy-ws",
                slices: [{ sliceId: "02-web", title: "Web only", ownedGlobs: ["src/web/**"] }],
            }),
        /active attempt on slice '01-api' would be stranded/,
    );

    await assert.rejects(
        () =>
            setPrStrategy({
                cwd: repoDir,
                slug: "policy-ws",
                slices: [
                    { sliceId: "02-web", title: "Web", ownedGlobs: ["src/web/**"] },
                    { sliceId: "01-api", title: "API", dependsOn: ["02-web"], ownedGlobs: ["src/api/**"] },
                ],
            }),
        /changing dependencies on active slice '01-api' would strand/,
    );

    const packet = await buildHandoffPacket({ cwd: repoDir, slug: "policy-ws", target: "slice", sliceId: "01-api" });
    assert.match(packet, /strict explicit fence including tests/);
    assert.doesNotMatch(packet, /plus matching test files/);
    assert.match(packet, /`db`, `migrations`/);
});

test("legacy v2 fixtures load without disk rewrite, reject direct bypass, preserve malformed/orphan records, and support explicit adoption", async (t) => {
    const sandbox = mkdtempSync(join(tmpdir(), "keel-v3-legacy-"));
    t.after(() => rmSync(sandbox, { recursive: true, force: true }));

    const repoDir = join(sandbox, "repo");
    initRepo(repoDir);

    const wsDir = join(repoDir, ".git", "keel", "workstreams", "legacy-ws");
    const slicesDir = join(wsDir, "slices");
    mkdirSync(slicesDir, { recursive: true });
    writeFileSync(join(repoDir, ".git", "keel", "active.json"), JSON.stringify({ slug: "legacy-ws" }), "utf8");

    const rawWs = JSON.stringify(
        {
            schemaVersion: 2,
            slug: "legacy-ws",
            title: "Legacy v2 Workstream",
            stage: "execute",
            forge: "github",
            baseBranch: "release",
            strategy: {
                selected: "tracer-slices",
                rationale: "v2 plan",
                slices: [
                    { sliceId: "01-legacy", title: "Legacy Slice", ownedGlobs: ["src/legacy/**"] },
                    { sliceId: "02-broken", title: "Broken Slice", ownedGlobs: ["src/broken/**"] },
                ],
            },
            legacyExtra: "untouched",
        },
        null,
        2,
    );
    const rawLegacySlice = JSON.stringify(
        {
            sliceId: "01-legacy",
            state: "verified",
            branch: "feat/legacy",
            checks: { testsPassed: true, codeReviewClean: true },
            customLegacyField: "keep-me",
        },
        null,
        2,
    );
    const rawBroken = "{ not valid json";
    const rawOrphan = JSON.stringify({ sliceId: "99-orphan", state: "in_progress" }, null, 2);

    writeFileSync(join(wsDir, "workstream.json"), rawWs, "utf8");
    writeFileSync(join(slicesDir, "01-legacy.json"), rawLegacySlice, "utf8");
    writeFileSync(join(slicesDir, "02-broken.json"), rawBroken, "utf8");
    writeFileSync(join(slicesDir, "99-orphan.json"), rawOrphan, "utf8");

    const ws = await getWorkstream({ cwd: repoDir, slug: "legacy-ws" });
    assert.equal(ws.legacyExtra, "untouched");
    assert.equal(ws.sliceRecords["01-legacy"].verification, "pending");
    assert.equal(ws.sliceRecords["01-legacy"].customLegacyField, "keep-me");
    assert.equal(ws.sliceRecords["02-broken"].malformed, true);
    assert.equal(ws.sliceRecords["99-orphan"].sliceId, "99-orphan");

    const frontier = await computeWorkstreamFrontier({ cwd: repoDir, slug: "legacy-ws" });
    assert.deepEqual(frontier.ready, []);

    assert.equal(readFileSync(join(wsDir, "workstream.json"), "utf8"), rawWs);
    assert.equal(readFileSync(join(slicesDir, "01-legacy.json"), "utf8"), rawLegacySlice);
    assert.equal(readFileSync(join(slicesDir, "02-broken.json"), "utf8"), rawBroken);
    assert.equal(readFileSync(join(slicesDir, "99-orphan.json"), "utf8"), rawOrphan);

    await assert.rejects(
        () =>
            updateSliceStatus({
                cwd: repoDir,
                slug: "legacy-ws",
                sliceId: "01-legacy",
                expectedRevision: 0,
                notes: "bypass",
            }),
        /Worker writes require an active attempt/,
    );

    const adopted = await claimSlice({
        cwd: repoDir,
        slug: "legacy-ws",
        sliceId: "01-legacy",
        attemptId: "att-adopted-1",
        expectedRevision: 0,
        adoptLegacy: true,
    });
    assert.equal(adopted.acquired, true);
    assert.equal(adopted.revision, 1);
    assert.equal(adopted.attempt.id, "att-adopted-1");
    assert.equal(adopted.customLegacyField, "keep-me");
});

test("reconcileWorkstream is read-only by default, rejects ambiguous/stale apply, and applies unique guarded updates only", async (t) => {
    const sandbox = mkdtempSync(join(tmpdir(), "keel-v3-reconcile-"));
    t.after(() => rmSync(sandbox, { recursive: true, force: true }));

    const repoDir = join(sandbox, "repo");
    const baseSha = initRepo(repoDir);

    await openWorkstream({ cwd: repoDir, slug: "rec-ws", title: "Reconcile Guarded", baseBranch: "release" });
    await setPrStrategy({
        cwd: repoDir,
        slug: "rec-ws",
        strategy: "parallel-integration",
        rationale: "Reconcile test",
        maxConcurrentWorkers: 3,
        slices: [
            { sliceId: "01-attach", title: "Attach", ownedGlobs: ["src/attach/**"] },
            { sliceId: "02-release", title: "Release", ownedGlobs: ["src/release/**"] },
            { sliceId: "03-drift", title: "Drift", ownedGlobs: ["src/drift/**"] },
        ],
    });

    const a = await claimSlice({ cwd: repoDir, slug: "rec-ws", sliceId: "01-attach", attemptId: "att-attach", expectedRevision: 0 });
    const b = await claimSlice({ cwd: repoDir, slug: "rec-ws", sliceId: "02-release", attemptId: "att-release", expectedRevision: 0 });
    const c = await claimSlice({ cwd: repoDir, slug: "rec-ws", sliceId: "03-drift", attemptId: "att-drift", expectedRevision: 0 });

    const wtC = join(sandbox, "wt-drift");
    git(repoDir, ["worktree", "add", "-b", "feat/03-drift", wtC, "release"]);
    mkdirSync(join(wtC, "src", "drift"), { recursive: true });
    writeFileSync(join(wtC, "src", "drift", "x.js"), "export const X = 1;\n", "utf8");
    git(wtC, ["add", "."]);
    git(wtC, ["commit", "-m", "feat: drift v1"]);
    const headC1 = git(wtC, ["rev-parse", "HEAD"]);
    const verifiedC = await updateSliceStatus({
        cwd: repoDir,
        slug: "rec-ws",
        sliceId: "03-drift",
        attemptId: "att-drift",
        expectedRevision: c.revision,
        branch: "feat/03-drift",
        worktreePath: wtC,
        baseSha,
        headSha: headC1,
        state: "verified",
        checks: { testsPassed: true, codeReviewClean: true },
    });
    writeFileSync(join(wtC, "src", "drift", "x.js"), "export const X = 2;\n", "utf8");
    git(wtC, ["add", "."]);
    git(wtC, ["commit", "-m", "feat: drift v2"]);

    const sliceAPath = join(repoDir, ".git", "keel", "workstreams", "rec-ws", "slices", "01-attach.json");
    const sliceABefore = readFileSync(sliceAPath, "utf8");

    const externalObs = {
        sessions: {
            "att-attach": [{ sliceId: "01-attach", attemptId: "att-attach", sessionId: "sess-attach-1", status: "running" }],
            "att-release": [{ sliceId: "02-release", attemptId: "att-release", sessionId: null, status: "failed_launch" }],
            "att-drift": [{ sliceId: "03-drift", attemptId: "att-drift", sessionId: "sess-drift-1", status: "running" }],
        },
    };

    const reportOnly = await reconcileWorkstream({
        cwd: repoDir,
        slug: "rec-ws",
        externalObservations: externalObs,
    });
    assert.equal(reportOnly.workstream, "rec-ws");
    assert.ok(reportOnly.findings.some((f) => f.sliceId === "01-attach" && f.code === "attach_session"));
    assert.ok(reportOnly.findings.some((f) => f.sliceId === "02-release" && f.code === "release_claim"));
    assert.ok(reportOnly.findings.some((f) => f.sliceId === "03-drift" && f.code === "verdict_drift"));
    assert.equal(readFileSync(sliceAPath, "utf8"), sliceABefore);

    await assert.rejects(
        () =>
            reconcileWorkstream({
                cwd: repoDir,
                slug: "rec-ws",
                apply: true,
                externalObservations: {
                    sessions: {
                        "att-attach": [
                            { sliceId: "01-attach", attemptId: "att-attach", sessionId: "s1", status: "running" },
                            { sliceId: "01-attach", attemptId: "att-attach", sessionId: "s2", status: "running" },
                        ],
                    },
                },
            }),
        /ambiguous worker match/,
    );
    assert.equal(readFileSync(sliceAPath, "utf8"), sliceABefore);

    await assert.rejects(
        () =>
            reconcileWorkstream({
                cwd: repoDir,
                slug: "rec-ws",
                apply: true,
                expectedRevisions: { "01-attach": 99 },
                externalObservations: externalObs,
            }),
        /Stale revision/,
    );
    assert.equal(readFileSync(sliceAPath, "utf8"), sliceABefore);

    const applied1 = await reconcileWorkstream({
        cwd: repoDir,
        slug: "rec-ws",
        apply: true,
        expectedRevisions: {
            "01-attach": a.revision,
            "02-release": b.revision,
            "03-drift": verifiedC.revision,
        },
        externalObservations: externalObs,
    });
    assert.equal(applied1.applied.length, 2);

    const wsAfter = await getWorkstream({ cwd: repoDir, slug: "rec-ws" });
    assert.equal(wsAfter.sliceRecords["01-attach"].childSessionId, "sess-attach-1");
    assert.equal(wsAfter.sliceRecords["01-attach"].pr, "none");
    assert.equal(wsAfter.sliceRecords["02-release"].revision, b.revision);
    assert.equal(wsAfter.sliceRecords["02-release"].attempt.releasedAt, null);
    assert.equal(wsAfter.sliceRecords["03-drift"].verification, "stale");
    assert.equal(wsAfter.sliceRecords["03-drift"].checks.staleAfterRebase, true);
    assert.equal(wsAfter.sliceRecords["03-drift"].childSessionId, "sess-drift-1");

    const revAttach = wsAfter.sliceRecords["01-attach"].revision;
    const revDrift = wsAfter.sliceRecords["03-drift"].revision;
    const applied2 = await reconcileWorkstream({
        cwd: repoDir,
        slug: "rec-ws",
        apply: true,
        externalObservations: externalObs,
    });
    assert.equal(applied2.applied.length, 0);
    const wsAfter2 = await getWorkstream({ cwd: repoDir, slug: "rec-ws" });
    assert.equal(wsAfter2.sliceRecords["01-attach"].revision, revAttach);
    assert.equal(wsAfter2.sliceRecords["03-drift"].revision, revDrift);
});
