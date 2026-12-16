import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
    auditCarve,
    buildCarveInventory,
    saveCarvePlan,
} from "../extensions/keel/lib/carve.mjs";
import {
    buildHandoffPacket,
    claimSlice,
    openWorkstream,
    recordDecision,
    recordFact,
    recordQuestion,
    setPrStrategy,
    updateSliceStatus,
} from "../extensions/keel/lib/store.mjs";

function git(cwd, args) {
    return execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
    }).trim();
}

function setupRepo(dir) {
    mkdirSync(join(dir, "src"), { recursive: true });
    git(dir, ["init", "-b", "main"]);
    git(dir, ["config", "user.email", "test@example.com"]);
    git(dir, ["config", "user.name", "Keel Test"]);
    writeFileSync(
        join(dir, "src", "auth.js"),
        [
            "export function verifySession(token) {",
            "  if (!token) return false;",
            "  return token.startsWith('valid:');",
            "}",
            "",
        ].join("\n"),
        "utf8",
    );
    writeFileSync(
        join(dir, "src", "api.js"),
        [
            "import { verifySession } from './auth.js';",
            "export function handleRequest(req) {",
            "  return verifySession(req.token) ? 200 : 401;",
            "}",
            "",
        ].join("\n"),
        "utf8",
    );
    git(dir, ["add", "."]);
    git(dir, ["commit", "-m", "chore: baseline"]);
}

test("workstream enforces product-question gate, permits empirical spike questions, and invalidates slice checks on rebase", async (t) => {
    const sandbox = mkdtempSync(join(tmpdir(), "keel-store-"));
    t.after(() => rmSync(sandbox, { recursive: true, force: true }));

    const repoDir = join(sandbox, "StoreApp");
    setupRepo(repoDir);
    const baseSha = git(repoDir, ["rev-parse", "HEAD"]);

    await openWorkstream({
        cwd: repoDir,
        slug: "142-lease",
        title: "Refresh lease grace window",
        ref: "#142",
    });

    // Concurrent fact writes must serialize cleanly via lockfile without losing entries.
    await Promise.all([
        recordFact({ cwd: repoDir, claim: "verifySession is synchronous", evidence: "src/auth.js:1" }),
        recordFact({ cwd: repoDir, claim: "handleRequest returns 401 on false", evidence: "src/api.js:3" }),
    ]);

    await recordQuestion({
        cwd: repoDir,
        kind: "product",
        question: "Should grace window be 30s or 5m?",
    });
    await recordQuestion({
        cwd: repoDir,
        kind: "empirical",
        question: "Does concurrent refresh race under load?",
        spikeCandidate: true,
    });

    // Cannot lock tracer-slices while a product question is still open!
    await assert.rejects(
        () =>
            setPrStrategy({
                cwd: repoDir,
                strategy: "tracer-slices",
                rationale: "Two vertical slices",
                slices: [{ sliceId: "01-core", title: "feat: core" }],
            }),
        /product decisions remain open/,
    );

    // CAN lock spike-then-carve with open questions to explore empirically, or after resolving product Q01!
    await recordDecision({
        cwd: repoDir,
        topic: "Grace window duration",
        decision: "Use 30s grace window",
        rationale: "Limits stolen-token exposure while covering tab reload",
        questionId: "Q01",
        seam: "verifySession(token, clock)",
    });

    // Now even with empirical Q02 still open, spike-then-carve is allowed!
    const afterStrategy = await setPrStrategy({
        cwd: repoDir,
        strategy: "spike-then-carve",
        rationale: "De-risk concurrent refresh behavior in a spike first",
        spikeHypotheses: ["Verify 30s grace window under concurrent retries"],
    });
    assert.equal(afterStrategy.stage, "spike");
    assert.equal(afterStrategy.empiricalFacts.length, 2);

    const spikePacket = await buildHandoffPacket({
        cwd: repoDir,
        target: "spike",
    });
    assert.match(spikePacket, /Use 30s grace window/);
    assert.match(spikePacket, /Q02: Does concurrent refresh race under load\?/);

    await setPrStrategy({
        cwd: repoDir,
        strategy: "tracer-slices",
        rationale: "Single planned core slice after spike hypotheses are captured",
        slices: [
            {
                sliceId: "01-core",
                title: "feat: core grace window",
                ownedGlobs: ["src/auth.js"],
            },
        ],
    });
    const claimed = await claimSlice({
        cwd: repoDir,
        sliceId: "01-core",
        attemptId: "att-core-1",
        expectedRevision: 0,
    });
    assert.equal(claimed.acquired, true);

    git(repoDir, ["checkout", "-b", "feat/01-core"]);
    writeFileSync(
        join(repoDir, "src", "auth.js"),
        [
            "export function verifySession(token) {",
            "  if (!token) return false;",
            "  return token.startsWith('valid:') || token === 'grace:ok';",
            "}",
            "",
        ].join("\n"),
        "utf8",
    );
    git(repoDir, ["add", "src/auth.js"]);
    git(repoDir, ["commit", "-m", "feat: add grace window"]);
    const head1 = git(repoDir, ["rev-parse", "HEAD"]);

    const v1 = await updateSliceStatus({
        cwd: repoDir,
        sliceId: "01-core",
        attemptId: "att-core-1",
        expectedRevision: claimed.revision,
        branch: "feat/01-core",
        worktreePath: repoDir,
        baseSha,
        headSha: head1,
        state: "verified",
        checks: { testsPassed: true, codeReviewClean: true },
    });
    assert.equal(v1.verification, "passed");
    assert.equal(v1.checks.fenceClean, true);
    assert.equal(v1.checks.staleAfterRebase, false);

    writeFileSync(
        join(repoDir, "src", "auth.js"),
        [
            "export function verifySession(token) {",
            "  if (!token) return false;",
            "  return token.startsWith('valid:') || token.startsWith('grace:');",
            "}",
            "",
        ].join("\n"),
        "utf8",
    );
    git(repoDir, ["add", "src/auth.js"]);
    git(repoDir, ["commit", "-m", "feat: generalize grace prefix"]);
    const head2 = git(repoDir, ["rev-parse", "HEAD"]);

    const v2 = await updateSliceStatus({
        cwd: repoDir,
        sliceId: "01-core",
        attemptId: "att-core-1",
        expectedRevision: v1.revision,
        baseSha,
        headSha: head2,
        state: "pr_open",
    });
    assert.equal(v2.verification, "stale");
    assert.equal(v2.checks.staleAfterRebase, true);
});

test("carve engine handles split hunks, rewrites, drops, net-new test files, and catches forgotten spike guards", async (t) => {
    const sandbox = mkdtempSync(join(tmpdir(), "keel-carve-"));
    t.after(() => rmSync(sandbox, { recursive: true, force: true }));

    const repoDir = join(sandbox, "CarveApp");
    setupRepo(repoDir);

    await openWorkstream({
        cwd: repoDir,
        slug: "proto-breakdown",
        title: "Break down big auth prototype PR",
    });

    // Build a realistic messy prototype branch (`spike/auth`)
    git(repoDir, ["checkout", "-b", "spike/auth"]);

    // 1. Single contiguous hunk in src/auth.js that touches BOTH Slice 1 (clock seam) AND Slice 2 (grace guard)
    writeFileSync(
        join(repoDir, "src", "auth.js"),
        [
            "export function verifySession(token, now = () => Date.now()) {",
            "  if (!token) return false;",
            "  if (token === 'grace:expired-just-now' && now() > 0) return true;",
            "  return token.startsWith('valid:');",
            "}",
            "",
        ].join("\n"),
        "utf8",
    );

    // 2. Messy prototype hack in src/api.js that will be cleanly REWRITTEN in Slice 2
    writeFileSync(
        join(repoDir, "src", "api.js"),
        [
            "import { verifySession } from './auth.js';",
            "export function handleRequest(req) {",
            "  // SPIKE HACK: messy inline status logic",
            "  if (verifySession(req.token, req.clock)) { return 200; } else { return req.token?.startsWith('grace:') ? 498 : 401; }",
            "}",
            "",
        ].join("\n"),
        "utf8",
    );

    // 3. Throwaway spike debug file to DROP
    writeFileSync(join(repoDir, "src", "__spike-debug.js"), "console.log('spike');\n", "utf8");

    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "spike(auth): big prototype PR"]);

    const inv = await buildCarveInventory({
        cwd: repoDir,
        spikeRef: "spike/auth",
        baseRef: "main",
    });
    assert.equal(inv.files.length, 3);
    assert.equal(inv.hunks.length, 3);

    const byPath = Object.fromEntries(inv.hunks.map((h) => [h.path, h.hunkId]));

    // Partial ledger (omitting __spike-debug.js) MUST be rejected!
    await assert.rejects(
        () =>
            saveCarvePlan({
                cwd: repoDir,
                slices: [
                    { sliceId: "01-clock-seam", title: "refactor(auth): add clock seam" },
                    {
                        sliceId: "02-grace-api",
                        title: "feat(auth): grace window and 498 status",
                        dependsOn: ["01-clock-seam"],
                    },
                ],
                ledger: {
                    [byPath["src/auth.js"]]: {
                        disposition: "slice",
                        slices: ["01-clock-seam", "02-grace-api"],
                        splitNote: "01 adds now parameter; 02 adds grace:expired-just-now guard",
                    },
                    [byPath["src/api.js"]]: {
                        disposition: "rewrite",
                        slices: ["02-grace-api"],
                        reason: "Replace messy spike one-liner with clean status helper",
                        verification: "test/api.test.js covers 200, 401, and 498",
                    },
                },
            }),
        /Unassigned spike hunks/,
    );

    // Complete 100%-accounted ledger succeeds
    await saveCarvePlan({
        cwd: repoDir,
        slices: [
            { sliceId: "01-clock-seam", title: "refactor(auth): add clock seam" },
            {
                sliceId: "02-grace-api",
                title: "feat(auth): grace window and 498 status",
                dependsOn: ["01-clock-seam"],
            },
        ],
        ledger: {
            [byPath["src/auth.js"]]: {
                disposition: "slice",
                slices: ["01-clock-seam", "02-grace-api"],
                splitNote: "01 adds now parameter; 02 adds grace:expired-just-now guard",
            },
            [byPath["src/api.js"]]: {
                disposition: "rewrite",
                slices: ["02-grace-api"],
                reason: "Replace messy spike one-liner with clean status helper",
                verification: "test/api.test.js covers 200, 401, and 498",
            },
            [byPath["src/__spike-debug.js"]]: {
                disposition: "drop",
                reason: "Remove temporary spike debug script",
            },
        },
    });

    // Carve Slice 1 off main (only the clock seam half of the split hunk!)
    git(repoDir, ["checkout", "-b", "feat/01-clock-seam", "main"]);
    writeFileSync(
        join(repoDir, "src", "auth.js"),
        [
            "export function verifySession(token, now = () => Date.now()) {",
            "  if (!token) return false;",
            "  return token.startsWith('valid:');",
            "}",
            "",
        ].join("\n"),
        "utf8",
    );
    git(repoDir, ["add", "src/auth.js"]);
    git(repoDir, ["commit", "-m", "refactor(auth): add clock seam"]);

    const slice1Audit = await auditCarve({
        cwd: repoDir,
        mode: "slice",
        sliceId: "01-clock-seam",
        baseRef: "main",
        headRef: "HEAD",
    });
    // Allowed because src/auth.js hunk is marked splitAcrossSlices!
    assert.equal(slice1Audit.ok, true);

    // Carve Slice 2 stacked on Slice 1, DELIBERATELY forgetting the grace guard in src/auth.js first!
    git(repoDir, ["checkout", "-b", "feat/02-grace-api", "feat/01-clock-seam"]);
    writeFileSync(
        join(repoDir, "src", "api.js"),
        [
            "import { verifySession } from './auth.js';",
            "export function resolveAuthStatus(req) {",
            "  if (verifySession(req.token, req.clock)) return 200;",
            "  return req.token?.startsWith('grace:') ? 498 : 401;",
            "}",
            "export function handleRequest(req) {",
            "  return resolveAuthStatus(req);",
            "}",
            "",
        ].join("\n"),
        "utf8",
    );
    // Add a brand-new clean test file that wasn't in the messy prototype!
    mkdirSync(join(repoDir, "tests"), { recursive: true });
    writeFileSync(join(repoDir, "tests", "api.test.js"), "// clean tests\n", "utf8");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "feat(auth): incomplete slice 2 missing auth.js guard"]);

    const badStackAudit = await auditCarve({
        cwd: repoDir,
        mode: "stack-top",
        headRef: "HEAD",
    });
    assert.equal(badStackAudit.ok, false, "Must catch forgotten prototype guard in src/auth.js!");
    assert.equal(badStackAudit.unaccountedDrift.length, 1);
    assert.equal(badStackAudit.unaccountedDrift[0].path, "src/auth.js");

    // Now restore the forgotten guard in src/auth.js and re-run stack-top audit!
    writeFileSync(
        join(repoDir, "src", "auth.js"),
        [
            "export function verifySession(token, now = () => Date.now()) {",
            "  if (!token) return false;",
            "  if (token === 'grace:expired-just-now' && now() > 0) return true;",
            "  return token.startsWith('valid:');",
            "}",
            "",
        ].join("\n"),
        "utf8",
    );
    git(repoDir, ["add", "src/auth.js"]);
    git(repoDir, ["commit", "--amend", "-m", "feat(auth): complete slice 2 with grace guard"]);

    const cleanStackAudit = await auditCarve({
        cwd: repoDir,
        mode: "stack-top",
        headRef: "HEAD",
    });
    assert.equal(cleanStackAudit.ok, true);
    assert.equal(cleanStackAudit.unaccountedDrift.length, 0);
    assert.equal(cleanStackAudit.accountedDrops.length, 1);
    assert.equal(cleanStackAudit.accountedRewrites.length >= 1, true);
    assert.deepEqual(cleanStackAudit.netNewFiles, ["tests/api.test.js"]);
});
