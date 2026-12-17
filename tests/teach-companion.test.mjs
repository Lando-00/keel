import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
    buildHandoffPacket,
    claimSlice,
    openWorkstream,
    recordDecision,
    recordLearnSession,
    recordQuestion,
    setPrStrategy,
    updateSliceStatus,
} from "../extensions/keel/lib/store.mjs";
import { dispatchWorkstreamTool, runTeachCommand } from "../extensions/keel/lib/tools.mjs";

const cli = fileURLToPath(new URL("../scripts/keel-cli.mjs", import.meta.url));
const manifestPath = fileURLToPath(new URL("../extensions/keel/extension.json", import.meta.url));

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

function initGitRepo(dir) {
    mkdirSync(dir, { recursive: true });
    const git = (...args) =>
        execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    git("init", "-b", "main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Keel Test");
    writeFileSync(join(dir, "README.md"), "# Demo\n", "utf8");
    git("add", "README.md");
    git("commit", "-m", "chore: initial");
    return git;
}

test("runTeachCommand loads Keel teach-me via session.send with or without a question", async () => {
    const withQuestion = createFakeSession();
    const res1 = await runTeachCommand(withQuestion, "Why does the second worker have to wait?");
    assert.deepEqual(res1, { mode: "send", question: "Why does the second worker have to wait?" });
    assert.equal(withQuestion.logs.length, 1);
    assert.equal(withQuestion.logs[0].options?.ephemeral, true);
    assert.equal(withQuestion.sent.length, 1);
    assert.match(withQuestion.sent[0].prompt, /keel:teach-me/);
    assert.match(withQuestion.sent[0].prompt, /Why does the second worker have to wait\?/);

    const empty = createFakeSession();
    const res2 = await runTeachCommand(empty, "   ");
    assert.deepEqual(res2, { mode: "send", question: null });
    assert.equal(empty.sent.length, 1);
    assert.match(empty.sent[0].prompt, /keel:teach-me/);
    assert.match(empty.sent[0].prompt, /No specific question was passed/i);
});

test("Teach packet is unified across store, tool, and CLI paths with full context and teach-in-place guard", async (t) => {
    const sandbox = mkdtempSync(join(tmpdir(), "keel-teach-packet-"));
    t.after(() => rmSync(sandbox, { recursive: true, force: true }));

    const repoDir = join(sandbox, "repo");
    const git = initGitRepo(repoDir);
    const baseSha = git("rev-parse", "HEAD");

    const ws = await openWorkstream({
        cwd: repoDir,
        slug: "retry-queue",
        title: "Idempotent retry queue",
        baseBranch: "main",
    });
    await recordDecision({
        cwd: repoDir,
        slug: ws.slug,
        topic: "Concurrency cap",
        decision: "Limit active workers to 2",
        rationale: "Avoid lock contention on shared schema migrations",
        authority: "human-taste",
        adrPath: "docs/adr/0004-worker-cap.md",
        seam: "ClaimStore.claimSlice()",
    });
    await recordQuestion({
        cwd: repoDir,
        slug: ws.slug,
        kind: "empirical",
        question: "Does retry backoff jitter under burst load?",
    });
    await setPrStrategy({
        cwd: repoDir,
        slug: ws.slug,
        strategy: "tracer-slices",
        rationale: "Contract before worker",
        slices: [
            {
                sliceId: "01-contract",
                title: "Define queue contract",
                summary: "Add typed envelope",
                files: ["src/contract.js"],
            },
            {
                sliceId: "02-worker",
                title: "Run retry worker",
                dependsOn: ["01-contract"],
                files: ["src/worker.js"],
            },
        ],
    });

    const claimed = await claimSlice({
        cwd: repoDir,
        slug: ws.slug,
        sliceId: "01-contract",
        attemptId: "att-1",
        expectedRevision: 0,
    });
    assert.equal(claimed.acquired, true);

    git("checkout", "-b", "feat/01-contract");
    mkdirSync(join(repoDir, "src"), { recursive: true });
    writeFileSync(join(repoDir, "src", "contract.js"), "export const v = 1;\n", "utf8");
    git("add", "src/contract.js");
    git("commit", "-m", "feat: contract");
    const headSha = git("rev-parse", "HEAD");

    await updateSliceStatus({
        cwd: repoDir,
        slug: ws.slug,
        sliceId: "01-contract",
        attemptId: "att-1",
        expectedRevision: claimed.revision,
        branch: "feat/01-contract",
        worktreePath: repoDir,
        targetBranch: "main",
        baseSha,
        headSha,
        prStatus: "open",
        notes: "Waiting for review",
    });

    await recordLearnSession({
        cwd: repoDir,
        slug: ws.slug,
        learnSessionId: "learn-session-01",
    });

    const question = "Why does 02-worker have to wait?";
    const fromStore = await buildHandoffPacket({
        cwd: repoDir,
        slug: ws.slug,
        target: "teach",
        question,
    });
    const fromTool = await dispatchWorkstreamTool(
        { action: "packet", slug: ws.slug, packetTarget: "teach", question },
        repoDir,
    );
    const cliRun = spawnSync(
        process.execPath,
        [
            cli,
            "workitem",
            "packet",
            "--json",
            JSON.stringify({ slug: ws.slug, packetTarget: "teach", question }),
        ],
        {
            cwd: repoDir,
            encoding: "utf8",
            env: { ...process.env, COPILOT_HOME: join(sandbox, ".copilot") },
        },
    );
    assert.equal(cliRun.status, 0, cliRun.stderr);

    assert.equal(fromTool, fromStore);
    assert.equal(cliRun.stdout.trim(), fromStore.trim());

    assert.match(fromStore, /teach in place/i);
    assert.match(fromStore, /Do not spawn another child session or grandchild/i);
    assert.match(fromStore, /Why does 02-worker have to wait\?/);
    assert.match(fromStore, /\*\*Goal\*\*: Idempotent retry queue/);
    assert.match(fromStore, /\*\*Selected Slug\*\*: `retry-queue`/);
    assert.match(fromStore, /\*\*Base Branch\*\*: `main`/);
    assert.match(fromStore, /\*\*Recorded Learn Session\*\*: `learn-session-01`/);
    assert.match(fromStore, /GLOSSARY\.md/);
    assert.match(fromStore, /docs\/adr\/0004-worker-cap\.md/);
    assert.match(fromStore, /Limit active workers to 2/);
    assert.match(fromStore, /01-contract.*feat\/01-contract/);
    assert.match(fromStore, new RegExp(headSha.slice(0, 8)));
    assert.match(fromStore, /02-worker.*depends on: 01-contract/);
    assert.match(fromStore, /Evidence Gaps/);
    assert.match(fromStore, /Does retry backoff jitter under burst load\?/);
    assert.match(fromStore, /No empirical codebase facts are recorded yet/);

    const run = (action, args) => dispatchWorkstreamTool({ action, slug: ws.slug, ...args }, repoDir);
    await assert.rejects(run("reserve_learn_session"), /changed/);
    const replace = () => run("reserve_learn_session", { learnSessionId: "learn-session-01" });
    const race = await Promise.allSettled([replace(), replace()]);
    assert.equal(race.filter(r => r.status === "fulfilled").length, 1);
    assert.match(race.find(r => r.status === "rejected").reason.message, /pending/);
    const { attemptId } = JSON.parse(race.find(r => r.status === "fulfilled").value);
    await assert.rejects(run("record_learn_session", { learnSessionId: "wrong" }), /reservation/);
    await run("record_learn_session", { attemptId, spawnFailed: true });
    const retry = JSON.parse(await replace());
    await assert.rejects(run("record_learn_session", { attemptId, learnSessionId: "late" }), /reservation/);
    await run("record_learn_session", { attemptId: retry.attemptId, learnSessionId: "learn-session-02" });
    const jsonState = JSON.parse(await dispatchWorkstreamTool({ action: "json", slug: ws.slug }, repoDir));
    assert.equal(jsonState.learnSessionId, "learn-session-02");
    assert.equal(jsonState.learnLaunchId, undefined);
});

test("extension.json registers bare keel-teach command without changing teach-me skill", () => {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const teachCmd = (manifest.commands || []).find((c) => c.name === "keel-teach");
    assert.ok(teachCmd, "extension.json must declare bare 'keel-teach' command");
    assert.match(teachCmd.description, /\/keel-teach/);
});
