import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { adviseSkills } from "../extensions/keel/lib/advisor.mjs";
import { EDGES, NODES, QUICK_SCENARIOS, STAGES } from "../extensions/keel/lib/atlas-data.mjs";
import { formatReconcileReport, formatWorkstreamSummary } from "../extensions/keel/lib/format.mjs";
import { resolveProfile } from "../extensions/keel/lib/profiles.mjs";
import { WORKFLOW_PROFILES } from "../extensions/keel/lib/store.mjs";
import { createKeelTools, dispatchAdviseTool, dispatchWorkstreamTool } from "../extensions/keel/lib/tools.mjs";

const cli = fileURLToPath(new URL("../scripts/keel-cli.mjs", import.meta.url));

test("profiles keep delivery gates across hosts and opt into teaching independently", () => {
    for (const profile of WORKFLOW_PROFILES) {
        for (const [capabilities, mode] of [
            [{ createSession: true, taskWorkers: true }, "worktree-session"],
            [{ createSession: false, taskWorkers: true }, "worktree-task"],
            [{}, "manual-packet"],
        ]) {
            const policy = resolveProfile({ profile, capabilities });
            assert.equal(policy.workerMode, profile === "explore" ? "none" : mode);
            assert.equal(policy.learn, profile === "learn");
            const teach = capabilities.createSession ? "interactive-session" : "inline-packet";
            assert.equal(policy.teachMode, profile === "learn" ? teach : "off");
            assert.equal(resolveProfile({ profile, capabilities, learn: true }).teachMode, teach);
            if (profile === "explore") {
                assert.deepEqual(policy.gates, ["findings"]);
                continue;
            }
            for (const gate of ["file-fence", "claim", "sha-evidence", "tests", "review", "verification"]) {
                assert.ok(policy.gates.includes(gate), `${profile} lacks ${gate}`);
            }
        }
    }
    assert.deepEqual(resolveProfile({ profile: "learn" }).gates, resolveProfile().gates);
    assert.ok(resolveProfile({ profile: "full" }).gates.includes("risk-review"));
    assert.throws(() => resolveProfile({ profile: "unsupported" }), /Unknown workflow profile/);
});

test("advice selects host tools independently of the forge and keeps required checks", () => {
    for (const forge of ["azdo", "github"]) {
        const options = { forge, profile: "quick", description: "Fix a crash" };
        const cliReport = adviseSkills({ ...options, capabilities: { taskWorkers: true, companionSkills: false } });
        assert.equal(cliReport.workerMode, "worktree-task");
        assert.equal(cliReport.teachMode, "off");
        assert.deepEqual(cliReport.ticketPhase, []);
        assert.ok(cliReport.gates.includes("review"));
        assert.doesNotMatch(JSON.stringify(cliReport), /create_session|porthole|canvas/i);
        const app = adviseSkills({ ...options, capabilities: { createSession: true, companionSkills: true } });
        assert.equal(app.workerMode, "worktree-session");
        assert.ok(app.ticketPhase.some(item => item.skill.includes("pstack:tdd")));
        assert.deepEqual(adviseSkills({ ...options, profile: "explore" }).ticketPhase, []);
    }
});

async function fixture(t) {
    const cwd = mkdtempSync(join(tmpdir(), "keel-adapters-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
    git("init", "-b", "release");
    git("config", "user.name", "Keel Test");
    git("config", "user.email", "test@example.com");
    git("commit", "--allow-empty", "-m", "base");
    const baseSha = git("rev-parse", "HEAD");
    const run = (action, args = {}) => dispatchWorkstreamTool({ action, slug: "demo", ...args }, cwd);
    await run("open", { title: "Adapter test", baseBranch: "release" });
    await run("set_strategy", {
        strategy: "parallel-integration", rationale: "Separate files", profile: "full", learn: true,
        maxConcurrentWorkers: 1,
        slices: ["a", "b"].map(sliceId => ({
            sliceId, title: sliceId, files: [`${sliceId}.js`], exclusiveResources: ["db"],
        })),
    });
    const assignment = { sliceId: "a", attemptId: "first", expectedRevision: 0 };
    const claim = JSON.parse(await run("claim", assignment));
    assert.equal(claim.acquired, true);
    return { cwd, git, baseSha, run, assignment, claim };
}

test("tool policy, replay, confirmed release and exploration use the active workstream", async t => {
    const { cwd, run, assignment, claim } = await fixture(t);
    const tools = createKeelTools(() => cwd);
    assert.equal(tools.length, 4);
    const tool = tools.find(item => item.name === "keel_workstream");
    for (const action of ["claim", "release", "reconcile"]) {
        assert.ok(tool.parameters.properties.action.enum.includes(action));
    }
    const replay = JSON.parse(await tool.handler({ action: "claim", ...assignment }));
    assert.equal(replay.acquired, false);
    const status = await run("status");
    assert.match(status, /Profile: +full .*Learn: on .*Worker cap: 1/);
    assert.match(status, /capacity/);
    assert.deepEqual(JSON.parse(await run("json")).strategy.slices[0].exclusiveResources, ["db"]);
    const advice = JSON.parse(await dispatchAdviseTool({ capabilities: { taskWorkers: true } }, cwd));
    assert.equal(advice.profile, "full");
    assert.equal(advice.teachMode, "inline-packet");
    const packet = await run("packet", { packetTarget: "teach", question: "Why is slice b waiting?" });
    assert.match(packet, /teach in place/i);
    assert.match(packet, /Why is slice b waiting\?/);
    assert.match(packet, /Adapter test/);
    assert.match(packet, /`keel-learn` canvas and `porthole` are optional/i);
    const released = JSON.parse(await run("release", {
        ...assignment, expectedRevision: claim.revision, reason: "launch error", spawnFailed: true,
    }));
    assert.equal(released.state, "planned");
    await run("set_strategy", { profile: "explore" });
    await assert.rejects(run("claim", { ...assignment, attemptId: "second", expectedRevision: released.revision }), /explore/);
});

test("CLI positional and flagged reconcile match read-only tool output and reject conflicting actions", async t => {
    const { cwd, run } = await fixture(t);
    const invoke = (...args) => spawnSync(process.execPath, [cli, "workitem", ...args], {
        cwd, encoding: "utf8", env: { ...process.env, COPILOT_HOME: join(cwd, ".copilot") },
    });
    const expected = await run("reconcile");
    assert.ok(JSON.parse(expected).findings.some(item => item.code === "confirm_worker"));
    for (const args of [["reconcile"], ["reconcile", "demo"], ["--action", "reconcile"]]) {
        const result = invoke(...args);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout.trim(), expected);
    }
    for (const args of [["reconcile", "--action", "status"], ["reconcile", "--action", "open", "--action", "reconcile"],
        ["reconcile", "--json", '{"action":"release"}']]) {
        const result = invoke(...args);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /conflicting actions/i);
    }
});

test("reconcile describes the next action without attaching until a guarded apply", async t => {
    const { run, claim } = await fixture(t);
    const evidence = {
        observations: { slices: {} },
        externalObservations: { sessions: { first: [
            { attemptId: "first", sliceId: "a", sessionId: "live", status: "running" },
        ] } },
    };
    const report = JSON.parse(await run("reconcile", evidence));
    const attach = report.findings.find(item => item.code === "attach_session");
    const text = await run("reconcile", { ...evidence, format: "text" });
    assert.ok(text.includes(attach.nextAction));
    assert.equal(text, formatReconcileReport(report));
    assert.equal(JSON.parse(await run("json")).sliceRecords.a.revision, claim.revision);
    await assert.rejects(run("reconcile", { ...evidence, apply: true, expectedRevisions: { a: 0 } }), /Stale revision/);
    const applied = JSON.parse(await run("reconcile", {
        ...evidence, apply: true, expectedRevisions: { a: claim.revision },
    }));
    assert.equal(applied.applied.length, 1);
    assert.equal(JSON.parse(await run("json")).sliceRecords.a.childSessionId, "live");
});

test("update_slice verifies a committed change only with current ownership and SHA evidence", async t => {
    const { cwd, git, baseSha, run, claim, assignment } = await fixture(t);
    git("switch", "-c", "worker");
    writeFileSync(join(cwd, "a.js"), "export const a = 1;\n");
    git("add", "a.js");
    git("commit", "-m", "implement a");
    const update = {
        ...assignment, expectedRevision: claim.revision, branch: "worker", worktreePath: cwd,
        targetBranch: "release", baseSha, headSha: git("rev-parse", "HEAD"),
        state: "verified", checks: { testsPassed: true, codeReviewClean: true },
        prStatus: "open", workerFinished: true,
    };
    await assert.rejects(run("update_slice", { ...update, expectedRevision: 0 }), /revision/i);
    await assert.rejects(run("update_slice", { ...update, attemptId: "wrong" }), /attempt/i);
    await assert.rejects(run("update_slice", { ...update, headSha: undefined }), /headSha/i);
    const record = JSON.parse(await run("update_slice", update));
    assert.equal(record.verification, "passed");
    assert.equal(record.checks.verifiedHeadSha, update.headSha);
    assert.equal(record.pr, "open");
    assert.equal(record.implementation, "done");
});

test("status never presents a stale live verdict as verified", () => {
    const reasons = ["capacity", "resource", "dependency", "unknown", "stale"];
    const items = reasons.map(reason => ({ sliceId: reason, title: "Ticket", reason }));
    const summary = formatWorkstreamSummary({
        strategy: { slices: items }, sliceRecords: { stale: { state: "verified" } },
    }, { blocked: items.slice(0, 4), waitingVerification: items.slice(4) });
    for (const reason of reasons) assert.ok(summary.includes(`waiting: ${reason}`));
    assert.doesNotMatch(summary, /verified/);
});

test("Atlas scenario steps and edges resolve to visible workflow nodes", () => {
    const ids = new Set(NODES.map(node => node.id));
    for (const node of NODES) assert.ok(STAGES.some(stage => stage.col === node.col));
    for (const { from, to } of EDGES) assert.ok(ids.has(from) && ids.has(to), `${from} -> ${to}`);
    for (const { steps } of Object.values(QUICK_SCENARIOS)) {
        for (const id of steps) assert.ok(ids.has(id), id);
        if (steps.includes("ticket-sessions")) {
            assert.ok(steps.includes("atomic-claim") && steps.indexOf("atomic-claim") < steps.indexOf("ticket-sessions"));
        }
    }
});
