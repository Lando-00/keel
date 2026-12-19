import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { adviseSkills } from "../extensions/keel/lib/advisor.mjs";
import { loadAtlasState, loadLearnState, saveAtlasState, saveLearnState } from "../extensions/keel/lib/canvases.mjs";
import { initTrackerAndDomainDocs, parseRemoteHost } from "../extensions/keel/lib/forge.mjs";
import {
    buildHandoffPacket,
    claimSlice,
    computeWorkstreamFrontier,
    openWorkstream,
    recordDecision,
    recordFact,
    recordLearnSession,
    recordQuestion,
    setPrStrategy,
    updateSliceStatus,
} from "../extensions/keel/lib/store.mjs";
import { dispatchAdviseTool, runAdviseCommand } from "../extensions/keel/lib/tools.mjs";

function git(cwd, args) {
    return execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
    }).trim();
}

function initAdoRepo(dir) {
    mkdirSync(dir, { recursive: true });
    git(dir, ["init", "-b", "main"]);
    git(dir, ["config", "user.email", "test@example.com"]);
    git(dir, ["config", "user.name", "Keel Test"]);
    git(dir, [
        "remote",
        "add",
        "origin",
        "https://dev.azure.com/contoso/CorePlatform/_git/BillingService",
    ]);
    writeFileSync(join(dir, "README.md"), "# BillingService\n", "utf8");
    git(dir, ["add", "README.md"]);
    git(dir, ["commit", "-m", "chore: initial"]);
}

test("parseRemoteHost and initTrackerAndDomainDocs support Azure DevOps and GitHub", async (t) => {
    const adoHttps = parseRemoteHost(
        "https://contoso@dev.azure.com/contoso/CorePlatform/_git/BillingService.git",
    );
    assert.equal(adoHttps.forge, "azdo");
    assert.equal(adoHttps.organization, "https://dev.azure.com/contoso");
    assert.equal(adoHttps.project, "CorePlatform");
    assert.equal(adoHttps.repo, "BillingService");

    const adoSsh = parseRemoteHost("git@ssh.dev.azure.com:v3/contoso/CorePlatform/BillingService");
    assert.equal(adoSsh.forge, "azdo");
    assert.equal(adoSsh.project, "CorePlatform");

    const adoVs = parseRemoteHost("https://contoso.visualstudio.com/CorePlatform/_git/BillingService");
    assert.equal(adoVs.forge, "azdo");
    assert.equal(adoVs.organization, "https://contoso.visualstudio.com");

    const gh = parseRemoteHost("git@github.com:Lando-00/keel.git");
    assert.equal(gh.forge, "github");
    assert.equal(gh.nameWithOwner, "Lando-00/keel");

    const sandbox = mkdtempSync(join(tmpdir(), "keel-ado-"));
    t.after(() => rmSync(sandbox, { recursive: true, force: true }));

    const repoDir = join(sandbox, "BillingService");
    initAdoRepo(repoDir);

    const initialized = await initTrackerAndDomainDocs({ cwd: repoDir, mode: "auto" });
    assert.equal(initialized.mode, "azdo");
    assert.equal(existsSync(initialized.trackerPath), true);
    assert.equal(existsSync(initialized.domainPath), true);
    assert.match(readFileSync(initialized.trackerPath, "utf8"), /az boards work-item/);
    assert.match(readFileSync(initialized.steeringFile, "utf8"), /## Agent skills/);
});

test("adviseSkills recommends selective pstack/Matt skills and respects Azure DevOps forge", () => {
    const complexAuth = adviseSkills({
        description: "Rotate OAuth session leases concurrently under WebSocket reconnect storms",
        forge: "azdo",
        stage: "both",
    });
    assert.equal(complexAuth.detectedSignals.includes("concurrency"), true);
    assert.equal(complexAuth.detectedSignals.includes("security-or-auth"), true);
    assert.equal(
        complexAuth.specPhase.some((s) => s.skill.includes("interrogate")),
        true,
    );
    assert.equal(
        complexAuth.optInHeavyGates.some((g) => g.skill === "thermos"),
        true,
    );
    assert.match(complexAuth.forgeNotes, /Azure DevOps detected/);

    const simpleBug = adviseSkills({
        description: "Fix crash when invoice line item discount is zero",
        forge: "github",
        stage: "ticket",
    });
    assert.equal(simpleBug.suggestedStrategy, "single-surgical");
    assert.equal(
        simpleBug.ticketPhase.some((s) => s.skill.includes("pstack:tdd")),
        true,
    );
    assert.equal(simpleBug.optInHeavyGates.length, 0, "Lean Autopilot skips heavy thermos/swarm on simple bugs");
});

test("Lean Autopilot enforces parallel file fencing, computes ready frontier, and builds Teach + Ticket packets", async (t) => {
    const sandbox = mkdtempSync(join(tmpdir(), "keel-frontier-"));
    t.after(() => rmSync(sandbox, { recursive: true, force: true }));

    const repoDir = join(sandbox, "BillingService");
    initAdoRepo(repoDir);

    const ws = await openWorkstream({
        cwd: repoDir,
        ref: "AB#4821",
        title: "Idempotent invoice retry queue",
    });
    assert.equal(ws.forge, "azdo");
    assert.equal(ws.source.kind, "azdo-work-item");
    assert.equal(ws.source.number, 4821);

    // Parallel slices claiming overlapping ownedGlobs WITHOUT dependsOn MUST fail!
    await assert.rejects(
        () =>
            setPrStrategy({
                cwd: repoDir,
                strategy: "tracer-slices",
                rationale: "Two parallel slices",
                slices: [
                    { sliceId: "01-queue", title: "feat: queue", ownedGlobs: ["src/queue/**"] },
                    { sliceId: "02-worker", title: "feat: worker", ownedGlobs: ["src/queue/**"] },
                ],
            }),
        /Parallel slices '01-queue' and '02-worker' both claim/,
    );

    // Valid DAG: 01-contract -> [02-queue, 03-api (disjoint!)] -> 04-cleanup
    await setPrStrategy({
        cwd: repoDir,
        strategy: "tracer-slices",
        rationale: "Contract first, then parallel queue + API, then cleanup",
        slices: [
            {
                sliceId: "01-contract",
                title: "feat(billing): retry queue types",
                ownedGlobs: ["src/contracts/**"],
                exitPredicate: "npm test -- tests/contracts.test.js",
            },
            {
                sliceId: "02-queue",
                title: "feat(billing): concurrent retry worker",
                dependsOn: ["01-contract"],
                ownedGlobs: ["src/queue/**"],
                exitPredicate: "npm test -- tests/queue.test.js",
            },
            {
                sliceId: "03-api",
                title: "feat(billing): retry status endpoint",
                dependsOn: ["01-contract"],
                ownedGlobs: ["src/api/**"],
                exitPredicate: "npm test -- tests/api.test.js",
            },
        ],
    });

    await recordLearnSession({ cwd: repoDir, learnSessionId: "session-learn-4821" });

    // Initial frontier: only 01-contract is ready!
    const f1 = await computeWorkstreamFrontier({ cwd: repoDir });
    assert.equal(f1.learnSessionSpawned, true);
    assert.deepEqual(
        f1.ready.map((r) => r.sliceId),
        ["01-contract"],
    );
    assert.equal(f1.blocked.length, 2);

    const bareDir = join(sandbox, "origin.git");
    git(sandbox, ["init", "--bare", bareDir]);
    git(repoDir, ["remote", "set-url", "origin", bareDir]);
    git(repoDir, ["push", "-u", "origin", "main"]);
    const baseSha = git(repoDir, ["rev-parse", "main"]);

    const claimed = await claimSlice({
        cwd: repoDir,
        sliceId: "01-contract",
        attemptId: "att-contract-1",
        expectedRevision: 0,
    });
    assert.equal(claimed.acquired, true);

    git(repoDir, ["checkout", "-b", "feat/4821-01-contract"]);
    mkdirSync(join(repoDir, "src", "contracts"), { recursive: true });
    writeFileSync(join(repoDir, "src", "contracts", "types.js"), "export const RETRY_LIMIT = 3;\n", "utf8");
    git(repoDir, ["add", "src/contracts/types.js"]);
    git(repoDir, ["commit", "-m", "feat(billing): retry queue types"]);
    const headSha = git(repoDir, ["rev-parse", "HEAD"]);

    const opened = await updateSliceStatus({
        cwd: repoDir,
        sliceId: "01-contract",
        attemptId: "att-contract-1",
        expectedRevision: claimed.revision,
        branch: "feat/4821-01-contract",
        worktreePath: repoDir,
        childSessionId: "session-child-01",
        baseSha,
        headSha,
        state: "pr_open",
    });

    const fOpenOnly = await computeWorkstreamFrontier({ cwd: repoDir });
    assert.deepEqual(fOpenOnly.ready, []);
    assert.equal(fOpenOnly.blocked.length, 2);

    await updateSliceStatus({
        cwd: repoDir,
        sliceId: "01-contract",
        attemptId: "att-contract-1",
        expectedRevision: opened.revision,
        baseSha,
        headSha,
        state: "verified",
        checks: { testsPassed: true, codeReviewClean: true },
        workerFinished: true,
    });

    const fLocalVerified = await computeWorkstreamFrontier({ cwd: repoDir });
    assert.deepEqual(fLocalVerified.ready, []);
    assert.equal(fLocalVerified.blocked.length, 2);

    git(repoDir, ["push", "-u", "origin", "feat/4821-01-contract"]);

    const f2 = await computeWorkstreamFrontier({ cwd: repoDir });
    assert.deepEqual(
        f2.ready.map((r) => r.sliceId),
        ["02-queue", "03-api"],
    );
    assert.equal(f2.ready[0].suggestedBaseBranch, "feat/4821-01-contract");
    assert.equal(f2.ready[1].suggestedBaseBranch, "feat/4821-01-contract");

    const teachPacket = await buildHandoffPacket({ cwd: repoDir, target: "teach" });
    assert.match(teachPacket, /keel-learn/);
    assert.match(teachPacket, /pstack:teach/);
    assert.match(teachPacket, /porthole/);

    const ticketPacket = await buildHandoffPacket({
        cwd: repoDir,
        target: "ticket",
        sliceId: "02-queue",
    });
    assert.match(ticketPacket, /src\/queue\/\*\*/);
    assert.match(ticketPacket, /strict explicit fence including tests/);
    assert.doesNotMatch(ticketPacket, /plus matching test files/);
    assert.match(ticketPacket, /npm test -- tests\/queue\.test\.js/);
    assert.match(ticketPacket, /record_retry.*fresh evidence/);
    assert.doesNotMatch(ticketPacket, /2 rounds/);
});

test("canvas state stores persist cleanly by domain key in isolated COPILOT_HOME", (t) => {
    const fakeHome = mkdtempSync(join(tmpdir(), "keel-home-"));
    const prevHome = process.env.COPILOT_HOME;
    process.env.COPILOT_HOME = fakeHome;
    t.after(() => {
        if (prevHome === undefined) delete process.env.COPILOT_HOME;
        else process.env.COPILOT_HOME = prevHome;
        rmSync(fakeHome, { recursive: true, force: true });
    });

    const savedAtlas = saveAtlasState("work", {
        view: "pr-strategies",
        scenario: "ado-work",
        selectedNodeId: "grill-docs-auto",
    });
    assert.equal(savedAtlas.scenario, "ado-work");
    assert.equal(loadAtlasState("work").selectedNodeId, "grill-docs-auto");

    const savedLesson = saveLearnState("4821-retry", {
        title: "Retry Queue Architecture",
        quizzes: [
            {
                question: "Why are parallel slice globs disjoint?",
                options: ["Avoid merge conflicts", "Speed up git clone", "Skip running tests"],
                correctIndex: 0,
            },
        ],
    });
    assert.equal(savedLesson.quizzes.length, 1);
    assert.equal(loadLearnState("4821-retry").title, "Retry Queue Architecture");
});

test("dispatchAdviseTool synthesizes active workstream context when description is omitted", async (t) => {
    const sandbox = mkdtempSync(join(tmpdir(), "keel-auto-advise-"));
    t.after(() => rmSync(sandbox, { recursive: true, force: true }));

    const repoDir = join(sandbox, "AuthService");
    initAdoRepo(repoDir);

    const ws = await openWorkstream({
        cwd: repoDir,
        ref: "AB#9102",
        title: "Refresh session leases",
    });
    await recordFact({
        cwd: repoDir,
        claim: "OAuth token rotation runs on concurrent worker callbacks",
        evidence: "src/auth/lease.ts:42",
    });
    await recordDecision({
        cwd: repoDir,
        topic: "Lease locking",
        decision: "Use atomic lease mutex per tenant",
        rationale: "Avoid duplicate OAuth token refresh storms",
        authority: "human-taste",
        seam: "TokenLeaseStore.acquire(tenantId)",
    });
    await recordQuestion({
        cwd: repoDir,
        kind: "product",
        question: "Should expired leases log out active tabs immediately?",
    });

    const jsonOut = await dispatchAdviseTool({}, repoDir);
    const report = JSON.parse(jsonOut);
    assert.equal(report.workstream, ws.slug);
    assert.equal(report.detectedSignals.includes("concurrency"), true);
    assert.equal(report.detectedSignals.includes("security-or-auth"), true);
    assert.equal(report.detectedSignals.includes("ambiguous-product"), true);

    const textOut = await dispatchAdviseTool({ format: "text" }, repoDir);
    assert.match(textOut, new RegExp(`\\(workstream: ${ws.slug}, forge: azdo`));

    const emptyRepoDir = join(sandbox, "EmptyService");
    initAdoRepo(emptyRepoDir);

    await assert.rejects(
        () => dispatchAdviseTool({}, emptyRepoDir),
        /No description provided and no active workstream/,
    );
});

test("runAdviseCommand sends chat prompts with or without a saved workstream and supports --print", async (t) => {
    const sandbox = mkdtempSync(join(tmpdir(), "keel-run-advise-"));
    t.after(() => rmSync(sandbox, { recursive: true, force: true }));

    function createFakeSession() {
        const sent = [];
        const logs = [];
        return {
            sent,
            logs,
            async send(payload) {
                sent.push(payload);
            },
            async log(message, options) {
                logs.push({ message, options });
            },
        };
    }

    const repoDir = join(sandbox, "AuthService");
    initAdoRepo(repoDir);
    const ws = await openWorkstream({
        cwd: repoDir,
        ref: "AB#9102",
        title: "Refresh session leases",
    });
    await recordFact({
        cwd: repoDir,
        claim: "OAuth token rotation runs on concurrent worker callbacks",
        evidence: "src/auth/lease.ts:42",
    });
    await recordDecision({
        cwd: repoDir,
        topic: "Lease locking",
        decision: "Use atomic lease mutex per tenant",
        rationale: "Avoid duplicate OAuth token refresh storms",
        authority: "human-taste",
        seam: "TokenLeaseStore.acquire(tenantId)",
    });

    const activeSession = createFakeSession();
    const activeResult = await runAdviseCommand(activeSession, "", repoDir);
    assert.deepEqual(activeResult, { mode: "send", precomputed: true });
    assert.equal(activeSession.logs.length, 1);
    assert.equal(activeSession.logs[0].options?.ephemeral, true);
    assert.match(activeSession.logs[0].message, /Stage 3/i);
    assert.equal(activeSession.sent.length, 1);
    assert.match(activeSession.sent[0].prompt, new RegExp(`workstream: ${ws.slug}`));
    assert.match(activeSession.sent[0].prompt, /keel_workstream/);
    assert.match(activeSession.sent[0].prompt, /keel_advise_skills/);
    assert.match(activeSession.sent[0].prompt, /set_strategy/);

    const emptyRepoDir = join(sandbox, "EmptyService");
    initAdoRepo(emptyRepoDir);

    const emptySession = createFakeSession();
    const emptyResult = await runAdviseCommand(emptySession, "", emptyRepoDir);
    assert.deepEqual(emptyResult, { mode: "send", precomputed: false });
    assert.equal(emptySession.logs.length, 1);
    assert.equal(emptySession.logs[0].options?.ephemeral, true);
    assert.equal(emptySession.sent.length, 1);
    assert.match(emptySession.sent[0].prompt, /keel_workstream/);
    assert.match(emptySession.sent[0].prompt, /open/);
    assert.match(emptySession.sent[0].prompt, /keel_advise_skills/);
    assert.match(emptySession.sent[0].prompt, /Stage 3/);

    const printSession = createFakeSession();
    const printResult = await runAdviseCommand(printSession, "--print", repoDir);
    assert.equal(printResult.mode, "print");
    assert.equal(printSession.sent.length, 0);
    assert.equal(printSession.logs.length, 1);
    assert.match(printSession.logs[0].message, new RegExp(`workstream: ${ws.slug}`));
});
