#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { once } from "node:events";
import { readFileSync, realpathSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { context, createRoot, hash, read, seed } from "../tests/v5-fixtures.mjs";

const exec = promisify(execFile);
const actor = new URL("../tests/v6-recovery-process.mjs", import.meta.url);
// The release commit may be absent in shallow CI clones. Pin the v0.5 dispatcher instead.
const baselineDispatcher = "2a0c90d21cc027bff915a11770200454a1508847b5c04ab842b31130998942ee";
const slug = "invoices";
const neighbor = "invoices-old";
const decision = {
    topic: "Publication", decision: "Keep changes local", rationale: "Billing is not approved for release",
    authority: "human", seam: "Preserve the charge signature",
};
const slices = [
    { sliceId: "a", files: ["billing.mjs"], exclusiveResources: ["billing-db"] },
    { sliceId: "b", files: ["check.mjs"] },
    { sliceId: "c", files: ["receipt.mjs"], dependsOn: ["a"] },
    { sliceId: "contender", files: ["schema.mjs"], exclusiveResources: ["billing-db"] },
].map(slice => ({ ...slice, title: slice.files[0], requiredInputs: ["billing.mjs"], noPush: true }));

async function evaluate(root, checkout, children) {
    const ctx = context(root, checkout);
    const { git, repo, cli, home } = ctx;
    assert.equal(realpathSync.native(git(checkout, "rev-parse", "--show-toplevel")), checkout);
    const sha = git(checkout, "rev-parse", "HEAD");
    const dispatcher = hash(readFileSync(join(checkout, "extensions", "keel", "lib", "tools.mjs"), "utf8")
        .replaceAll("\r\n", "\n"));
    const version = read(join(checkout, "plugin.json")).version;
    const env = {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root,
        TEMP: root, TMP: root, TMPDIR: root, COPILOT_HOME: home, GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
        GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file", GIT_TERMINAL_PROMPT: "0",
    };
    const commands = [];
    async function run(action, args = {}, target = slug) {
        const argv = ["workitem", action, ...(target ? [target] : []), "--cwd", repo, "--json", JSON.stringify(args)];
        commands.push(argv);
        try {
            const { stdout } = await exec(process.execPath, [cli, ...argv], { cwd: repo, env, timeout: 30000 });
            if (["open", "resolve_decision", "set_strategy", "packet"].includes(action)) return stdout;
            const result = JSON.parse(stdout);
            assert.ok(result && typeof result === "object", `Missing ${action} evidence`);
            return result;
        } catch (error) {
            if (["resume", "audit"].includes(action) && error.code === 1 &&
                error.stderr.trim() === `keel-cli error: Unknown keel_workstream action '${action}'.`) return null;
            throw error;
        }
    }
    seed(ctx, "feature");
    git(repo, "add", "billing.mjs", "check.mjs", ".gitignore");
    git(repo, "commit", "-m", "Seed billing inputs");
    const baseSha = git(repo, "rev-parse", "HEAD");
    await run("open", { title: "Invoice calculations", baseBranch: "main" });
    await run("resolve_decision", decision);
    await run("set_strategy", { strategy: "tracer-slices", rationale: "Independent billing checks",
        maxConcurrentWorkers: 3, slices });
    await run("open", { title: "Invoice calculations archive", baseBranch: "main" }, neighbor);
    const unrelated = await run("json", {}, neighbor);
    const initial = await run("json");
    assert.equal(initial.decisions.length, 1);
    for (const key of ["topic", "decision", "rationale", "authority"]) assert.equal(initial.decisions[0][key], decision[key]);
    assert.deepEqual(initial.agreedSeams, [decision.seam]);

    const starts = [];
    function spawn(role, cwd) {
        const child = fork(actor, [role, root, checkout], { cwd, env, execArgv: [], timeout: 120000 });
        children.push(child);
        return child;
    }
    async function exchange(child, payload) {
        const reply = once(child, "message", { signal: AbortSignal.timeout(30000) });
        child.send(payload);
        return (await reply)[0];
    }
    const claimFor = sliceId => ({ sliceId, attemptId: `invoice-${sliceId}`, expectedRevision: 0,
        launchMode: "local", baseSha, worktreePath: join(root, "ledger.worktrees", sliceId) });
    async function launch(request) {
        const { claim, packet } = request;
        const { sliceId, worktreePath } = claim;
        git(repo, "worktree", "add", "-b", `keel/${sliceId}`, worktreePath, baseSha);
        const child = spawn("worker", worktreePath);
        const receipt = await exchange(child, request);
        starts.push({ pid: child.pid, ...receipt });
        assert.equal(receipt.worker.sessionId, `local-${child.pid}`);
        assert.equal(receipt.packet, packet);
        assert.equal(packet, await run("packet", { packetTarget: "ticket", sliceId }));
        for (const text of [slug, claim.attemptId, baseSha, decision.decision, decision.rationale]) {
            assert.ok(packet.includes(text), `Missing ${text} in ${sliceId} packet`);
        }
        return { child, worker: receipt.worker };
    }

    const coordinator = spawn("coordinator", repo);
    const claim = claimFor("a");
    const request = await exchange(coordinator, { slug, claim });
    commands.push(...request.commands);
    const a = await launch(request.launch);
    assert.deepEqual(await exchange(coordinator, a.worker), { ready: a.worker.sessionId });
    const exited = once(coordinator, "exit");
    assert.ok(coordinator.kill("SIGKILL"));
    await exited;
    assert.deepEqual(await exchange(a.child, "ping"), a.worker);
    const saved = (await run("json")).sliceRecords.a;
    assert.ok(!saved.childSessionId);
    assert.equal(saved.attempt.delivery.status, "pending");
    assert.ok(saved.attempt.delivery.key);
    assert.equal(saved.attempt.delivery.key, a.worker.deliveryKey);
    assert.equal((await run("claim", claim)).acquired, false);

    const missing = [];
    const resumes = [];
    const notifications = [];
    const sessions = {};
    const observations = () => ({ externalObservations: { sessions } });
    const resume = async (args) => {
        const result = await run("resume", args);
        if (result === null) return null;
        assert.ok(["runnable", "working", "waiting", "needs_input"].includes(result.status));
        for (const key of ["nextActions", "held", "parked", "evidenceGaps"]) assert.ok(Array.isArray(result[key]), key);
        assert.ok("notificationKey" in result && result.snapshotRevision != null);
        if (args.apply && result.notificationKey != null) notifications.push(result.notificationKey);
        assert.ok(!result.nextActions.some(x => x.type === "claim" && x.sliceId !== "b"));
        resumes.push(result);
        return result;
    };
    const first = await resume({ ...observations(), apply: true, expectedRevisions: { a: saved.revision } });
    if (!first) {
        missing.push("resume");
        const report = await run("reconcile", observations());
        assert.ok(report.findings.some(f => f.sliceId === "a" && f.code === "confirm_worker"));
    } else {
        assert.ok(first.held.some(item => (item.sliceId ?? item) === "a"));
        assert.deepEqual(first.nextActions.filter(x => x.type === "claim").map(x => x.sliceId), ["b"]);
        assert.ok(first.notificationKey);
    }
    const uncertain = await run("json");
    assert.ok(!uncertain.sliceRecords.a.childSessionId);
    assert.equal(uncertain.sliceRecords.a.attempt.releasedAt, null);
    const frontier = await run("frontier");
    assert.deepEqual(frontier.ready.map(x => x.sliceId), ["b"]);
    assert.ok(frontier.blocked.some(x => x.sliceId === "contender" && x.reason === "resource"));
    assert.ok(frontier.blocked.some(x => x.sliceId === "c" && x.reason === "dependency"));
    const bClaim = claimFor("b");
    const acquired = await run("claim", bClaim);
    assert.equal(acquired.acquired, true);
    const b = await launch({ slug, claim: bClaim, deliveryKey: acquired.attempt.delivery.key,
        packet: await run("packet", { packetTarget: "ticket", sliceId: "b" }) });
    const registered = await run("update_slice", { sliceId: "b", attemptId: bClaim.attemptId,
        expectedRevision: acquired.revision, childSessionId: b.worker.sessionId,
        deliveryKey: b.worker.deliveryKey, deliveryStatus: "confirmed" });
    sessions[claim.attemptId] = [await exchange(a.child, "ping")];
    sessions[bClaim.attemptId] = [await exchange(b.child, "ping")];
    const apply = { ...observations(), apply: true,
        expectedRevisions: { a: uncertain.sliceRecords.a.revision, b: registered.revision } };
    if (first) {
        const before = await run("json");
        assert.ok(await resume(observations()));
        assert.deepEqual(await run("json"), before);
        const race = await Promise.allSettled([resume(apply), resume(apply)]);
        for (const result of race) {
            if (result.status === "rejected") {
                if (!/stale revision/i.test(result.reason.stderr)) throw result.reason;
                assert.ok(await resume(observations()));
            } else assert.ok(result.value);
        }
        assert.ok(race.some(r => r.status === "fulfilled"));
    } else {
        await run("reconcile", apply);
    }
    const attached = await run("json");
    const record = attached.sliceRecords.a;
    assert.equal(record.childSessionId, a.worker.sessionId);
    assert.equal(record.revision, uncertain.sliceRecords.a.revision + 1);
    assert.equal(record.attempt.id, claim.attemptId);
    assert.equal(record.attempt.delivery.key, a.worker.deliveryKey);
    assert.equal(record.attempt.releasedAt, null);
    assert.equal(attached.sliceRecords.b.childSessionId, b.worker.sessionId);
    assert.deepEqual(Object.keys(attached.sliceRecords).sort(), ["a", "b"]);
    assert.deepEqual(attached.decisions, initial.decisions);
    assert.deepEqual(attached.agreedSeams, initial.agreedSeams);
    assert.deepEqual(attached.strategy, initial.strategy);
    const repeat = { ...apply, expectedRevisions: { a: record.revision, b: attached.sliceRecords.b.revision } };
    if (first) {
        const replay = await resume(repeat);
        const path = join(repo, ".git", "keel", "workstreams", slug, "RESUME.md");
        const brief = readFileSync(path, "utf8");
        for (const text of [slug, initial.decisions[0].id, decision.rationale, baseSha]) assert.ok(brief.includes(text), text);
        unlinkSync(path);
        const rebuilt = await resume(repeat);
        assert.equal(readFileSync(path, "utf8"), brief);
        assert.equal(rebuilt.snapshotRevision, replay.snapshotRevision);
        assert.equal(rebuilt.notificationKey, replay.notificationKey);
        assert.deepEqual(rebuilt.nextActions, replay.nextActions);
        assert.ok(!rebuilt.notify && !replay.notify, "Repeated resume emitted a notice");
        for (const result of resumes.slice(1)) assert.ok(!result.nextActions.some(x => x.type === "claim"));
        for (const { packet, worker } of starts) assert.ok(packet.includes(worker.deliveryKey));
    } else {
        await run("reconcile", repeat);
    }
    const audit = await run("audit", observations());
    if (!audit) missing.push("audit");
    else assert.ok(["working", "waiting", "needs_input"].includes(audit.status));
    assert.deepEqual(await run("json"), attached);
    assert.deepEqual(await run("json", {}, neighbor), unrelated);
    assert.deepEqual(await run("json", {}, ""), unrelated);
    assert.deepEqual(await exchange(a.child, "ping"), a.worker);
    assert.deepEqual(starts.map(x => x.worker.sliceId), ["a", "b"]);
    const baseline = version === "0.5.0" && dispatcher === baselineDispatcher;
    return { sha, version, dispatcher, baseline, cliHash: hash(readFileSync(cli)), baseSha, coordinatorPid: coordinator.pid,
        starts, commands, decisions: attached.decisions, claims: attached.sliceRecords, blocked: frontier.blocked,
        revisions: [saved.revision, uncertain.sliceRecords.a.revision, record.revision],
        resumes, notificationKeys: notifications, audit, missing };
}

const children = [];
const root = createRoot();
try {
    const [checkout, option, extra] = process.argv.slice(2);
    if (!checkout || extra || (option && option !== "--require-v6")) {
        throw new Error("Usage: node scripts/evaluate-recovery.mjs <checkout> [--require-v6]");
    }
    const report = await evaluate(root, realpathSync.native(checkout), children);
    console.log(JSON.stringify(report));
    if (report.missing.length && (option || !report.baseline || report.missing.length !== 2)) process.exitCode = 1;
} catch (error) {
    console.error(error);
    process.exitCode = 2;
} finally {
    await Promise.all(children.map(async child => {
        if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
        const exited = once(child, "exit");
        child.kill("SIGKILL");
        await exited;
    }));
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
