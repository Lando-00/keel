import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { resolveProfile } from "../extensions/keel/lib/profiles.mjs";
import { dispatchAdviseTool, dispatchWorkstreamTool } from "../extensions/keel/lib/tools.mjs";

const cli = fileURLToPath(new URL("../scripts/keel-cli.mjs", import.meta.url));
const tools = new URL("../extensions/keel/lib/tools.mjs", import.meta.url).href;
const slug = "simulation";
const checks = { testsPassed: true, codeReviewClean: true };

function git(cwd, ...args) {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
}

function commit(cwd, message) {
    git(cwd, "add", "-A");
    git(cwd, "commit", "--allow-empty", "-m", message);
    return git(cwd, "rev-parse", "HEAD");
}

function slice(sliceId, dependsOn = [], exclusiveResources = []) {
    return { sliceId, title: sliceId, files: [`${sliceId}.js`], dependsOn, exclusiveResources };
}

function fixture(t) {
    const root = mkdtempSync(join(tmpdir(), "keel-life-"));
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
    for (const [key, value] of Object.entries({
        COPILOT_HOME: join(root, "home"), GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
        GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file",
    })) {
        const prior = process.env[key];
        process.env[key] = value;
        t.after(() => {
            if (prior === undefined) delete process.env[key];
            else process.env[key] = prior;
        });
    }
    const cwd = join(root, "repo");
    const origin = join(root, "origin.git");
    git(root, "init", "-b", "release", cwd);
    git(root, "init", "--bare", "-b", "release", origin);
    git(cwd, "config", "user.name", "Keel Test");
    git(cwd, "config", "user.email", "test@example.com");
    git(cwd, "remote", "add", "origin", origin);
    const base = commit(cwd, "base");
    git(cwd, "push", "-u", "origin", "release");
    const dir = join(cwd, ".git", "keel", "workstreams", slug);
    const run = (action, args = {}) => dispatchWorkstreamTool({ action, slug, ...args }, cwd);
    const json = async (action, args) => JSON.parse(await run(action, args));
    const open = () => run("open", { title: "Lifecycle", baseBranch: "release" });
    const plan = slices => run("set_strategy", {
        strategy: "tracer-slices", rationale: "Independent files", maxConcurrentWorkers: 2, slices,
    });
    function tree(id, ref = "release") {
        const worktreePath = join(root, `worker-${id}`);
        const branch = `keel/${id}`;
        git(cwd, "worktree", "add", "-b", branch, worktreePath, ref);
        return { worktreePath, branch };
    }
    const reconcile = (args = {}) => execFileSync(process.execPath,
        [cli, "workitem", "reconcile", slug, "--json", JSON.stringify(args)], { cwd, encoding: "utf8" }).trim();
    return { cwd, dir, base, run, json, open, plan, tree, reconcile };
}

function guard(record) {
    return {
        sliceId: record.sliceId, expectedRevision: record.revision,
        attemptId: record.attempt.releasedAt ? undefined : record.attempt.id,
    };
}

function claim(sliceId, attemptId = `try-${sliceId}`, expectedRevision = 0) {
    return { sliceId, attemptId, expectedRevision };
}

function implement(tree, id) {
    writeFileSync(join(tree.worktreePath, `${id}.js`), `export const ${id} = true;\n`);
    const headSha = commit(tree.worktreePath, `implement ${id}`);
    git(tree.worktreePath, "push", "-u", "origin", tree.branch);
    return { ...tree, headSha };
}

test("parallel ownership rejects aliases and verification reports moves, deletions and undeclared tests", async t => {
    const { cwd, open, plan, tree, json } = fixture(t);
    mkdirSync(join(cwd, "src", "a"), { recursive: true });
    writeFileSync(join(cwd, "src", "a", "owned.js"), "owned\n");
    writeFileSync(join(cwd, "other.js"), "other\n");
    const baseSha = commit(cwd, "seed owned and unowned files");
    await open();
    function pair(left, right) {
        return [{ sliceId: "a", title: "a", ownedGlobs: left }, { sliceId: "b", title: "b", ownedGlobs: right }];
    }
    for (const [left, right] of [
        [["src/**"], ["src/*.js"]],
        [["src/**/x*"], ["src/x.js"]],
        [["src\\a\\owned.js"], ["src/a/owned.js"]],
        [["a.js", "tests/shared.js"], ["b.js", "tests/shared.js"]],
    ]) {
        await assert.rejects(plan(pair(left, right)), /overlapping paths/, `${left} vs ${right}`);
    }
    await plan(pair(["src/a/**"], ["src/ab/**"]));
    const a = await json("claim", claim("a"));
    const worker = tree("a");
    const path = worker.worktreePath;
    renameSync(join(path, "src", "a", "owned.js"), join(path, "moved.js"));
    rmSync(join(path, "other.js"));
    mkdirSync(join(path, "tests"));
    writeFileSync(join(path, "tests", "extra.test.js"), "extra\n");
    const headSha = commit(path, "move, delete and add outside ownership");
    await assert.rejects(json("update_slice", {
        ...guard(a), ...worker, baseSha, headSha, state: "verified", checks,
    }), error => {
        assert.match(error.message, /outside fence/);
        for (const file of ["moved.js", "other.js", "tests/extra.test.js"]) assert.ok(error.message.includes(file));
        return true;
    });
    assert.equal((await json("json")).sliceRecords.a.revision, a.revision);
});

test("diamond joins require both landings on the local release even after squash and branch deletion", async t => {
    const { cwd, base, open, plan, tree, json, run } = fixture(t);
    await open();
    await plan([slice("a"), slice("b", ["a"]), slice("c", ["a"]), slice("d", ["b", "c"])]);
    async function blocked(id, reason) {
        const frontier = await json("frontier");
        assert.equal(frontier.blocked.find(item => item.sliceId === id)?.reason, reason);
        await assert.rejects(json("claim", claim(id)), /not ready/);
    }
    async function land(record, squash = false) {
        git(cwd, "merge", squash ? "--squash" : "--no-ff", "--no-commit", record.branch);
        const landedSha = commit(cwd, `land ${record.sliceId}`);
        git(cwd, "push", "origin", "release");
        const merged = await json("update_slice", { ...guard(record), prStatus: "merged", landedSha });
        assert.equal(merged.state, "merged");
        git(cwd, "worktree", "remove", record.worktreePath);
        git(cwd, "branch", "-D", record.branch);
        git(cwd, "push", "origin", "--delete", record.branch);
        return landedSha;
    }
    const a = await json("claim", claim("a"));
    const parent = implement(tree("a"), "a");
    const opened = await json("update_slice", { ...guard(a), ...parent, prStatus: "open" });
    await blocked("b", "dependency");
    await blocked("c", "dependency");
    const verified = await json("update_slice", {
        ...guard(opened), baseSha: base, headSha: parent.headSha, checks, state: "verified", workerFinished: true,
    });
    const children = [];
    for (const id of ["b", "c"]) {
        const child = await json("claim", claim(id));
        assert.equal(child.targetBranch, parent.branch);
        assert.equal(child.baseSha, parent.headSha);
        const packet = await run("packet", { packetTarget: "ticket", sliceId: id });
        assert.ok(packet.includes(`${parent.branch} at ${parent.headSha}`));
        const worker = implement(tree(id, child.baseSha), id);
        children.push(await json("update_slice", {
            ...guard(child), ...worker, baseSha: child.baseSha, checks, state: "verified", prStatus: "open",
        }));
    }
    await blocked("d", "dependency");
    let baseSha = await land(verified);
    const landings = [];
    for (const child of children) {
        const frontier = await json("frontier");
        assert.ok(frontier.waitingVerification.find(item => item.sliceId === child.sliceId)?.retargetRequired);
        git(child.worktreePath, "rebase", "release");
        const headSha = git(child.worktreePath, "rev-parse", "HEAD");
        const ready = await json("update_slice", {
            ...guard(child), targetBranch: "release", baseSha, headSha, checks, state: "verified", workerFinished: true,
        });
        baseSha = await land(ready, true);
        landings.push(baseSha);
        if (child.sliceId === "b") await blocked("d", "dependency");
    }
    git(cwd, "switch", "--detach");
    git(cwd, "branch", "-f", "release", landings[0]);
    git(cwd, "switch", "release");
    await blocked("d", "unknown");
    git(cwd, "pull", "--ff-only", "origin", "release");
    const d = await json("claim", claim("d"));
    assert.equal(d.targetBranch, "release");
    assert.equal(d.baseSha, landings[1]);
    for (const sha of landings) git(cwd, "merge-base", "--is-ancestor", sha, d.baseSha);
});

const contender = `
    import { execFileSync } from "node:child_process";
    import { dispatchWorkstreamTool } from "${tools}";
    process.once("message", async ({ cwd, request, crash }) => {
        let record;
        try {
            record = JSON.parse(await dispatchWorkstreamTool(request, cwd));
        } catch (error) {
            process.send({ error: error.message });
            process.disconnect();
            return;
        }
        if (crash === "claimed") process.exit(77);
        if (record.acquired) {
            execFileSync(process.execPath, ["-e",
                "require('node:fs').appendFileSync('.git/spawns', process.argv[1] + '\\\\n')",
                record.attempt.id]);
        }
        if (crash === "spawned") process.exit(77);
        process.send({ record });
        process.disconnect();
    });
    process.send("ready");
`;

async function race(cwd, action, requests, crash) {
    const workers = requests.map(args => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", contender], {
            cwd, stdio: ["ignore", "ignore", "inherit", "ipc"], timeout: 60000,
        });
        const messages = [];
        child.on("message", message => messages.push(message));
        const finished = once(child, "close");
        const ready = Promise.race([once(child, "message"), finished]).then(([message]) => {
            assert.equal(message, "ready");
        });
        return { child, ready, finished, messages, request: { action, slug, ...args } };
    });
    try {
        await Promise.all(workers.map(worker => worker.ready));
        for (const { child, request } of workers) child.send({ cwd, request, crash });
        return await Promise.all(workers.map(async ({ finished, messages }) => {
            const [code] = await finished;
            assert.equal(code, crash ? 77 : 0);
            assert.equal(messages.length, crash ? 1 : 2);
            return messages[1];
        }));
    } finally {
        for (const { child } of workers) if (child.exitCode === null) child.kill();
        await Promise.allSettled(workers.map(worker => worker.finished));
    }
}

function snapshot(dir) {
    return Object.fromEntries(readdirSync(dir, { recursive: true })
        .filter(file => file.endsWith(".json"))
        .map(file => [file, readFileSync(join(dir, file), "utf8")]));
}

test("only one contender spawns; guarded retries preserve both metadata and attachment", async t => {
    const { cwd, open, plan, json } = fixture(t);
    await open();
    await plan([slice("a")]);
    const first = await json("claim", claim("a", "initial"));
    const released = await json("release", { ...guard(first), spawnFailed: true, reason: "failed launch" });
    const late = { ...guard(first), expectedRevision: released.revision, notes: "late" };
    await assert.rejects(json("update_slice", late), /attemptId/);
    const requests = ["left", "right"].map(id => claim("a", id, released.revision));
    const results = await race(cwd, "claim", requests);
    const winner = results.findIndex(result => result.record?.acquired === true);
    assert.notEqual(winner, -1);
    assert.match(results[1 - winner].error, /stale expectedRevision/);
    const current = results[winner].record;
    const [replay] = await race(cwd, "claim", [requests[winner]]);
    assert.equal(replay.record.acquired, false);
    assert.equal(readFileSync(join(cwd, ".git", "spawns"), "utf8"), `${current.attempt.id}\n`);
    await assert.rejects(json("update_slice", { ...late, expectedRevision: current.revision }), /attemptId/);

    const updates = [{ notes: "review pending" }, { childSessionId: "session" }];
    const writes = await race(cwd, "update_slice", updates.map(fields => ({ ...guard(current), ...fields })));
    const conflict = writes.findIndex(result => result.error);
    assert.notEqual(conflict, -1);
    assert.match(writes[conflict].error, /stale expectedRevision/);
    const fresh = (await json("json")).sliceRecords.a;
    assert.equal(fresh.revision, current.revision + 1);
    await json("update_slice", { ...guard(fresh), ...updates[conflict] });
    const saved = (await json("json")).sliceRecords.a;
    assert.equal(saved.notes, "review pending");
    assert.equal(saved.childSessionId, "session");
    assert.equal(saved.revision, current.revision + 2);
});

test("coordinators cannot steal a live old lock, double-book db or exceed two workers", async t => {
    const { cwd, dir, open, plan, json } = fixture(t);
    await open();
    await plan([slice("a", [], ["db"]), slice("b", [], ["db"]), slice("c", [], ["cpu"]), slice("d")]);
    const ids = items => items.map(item => item.sliceId).sort();
    assert.deepEqual(ids((await json("frontier")).ready), ["a", "c"]);
    const lock = join(dir, "workstream.lock");
    const owner = JSON.stringify({ pid: process.pid, host: hostname(), token: "held", createdAt: new Date(0).toISOString() });
    writeFileSync(lock, owner, { flag: "wx" });
    await assert.rejects(json("claim", { ...claim("a"), lockTimeoutMs: 0 }), /Timed out acquiring lock/);
    assert.equal(readFileSync(lock, "utf8"), owner);
    rmSync(lock);
    const results = await race(cwd, "claim", ["a", "b", "c", "d"].map(id => claim(id)));
    const acquired = results.filter(result => result.record?.acquired).map(result => result.record);
    assert.equal(acquired.length, 2);
    assert.ok(acquired.filter(item => ["a", "b"].includes(item.sliceId)).length < 2, "db was double-booked");
    for (const { error } of results.filter(result => result.error)) assert.match(error, /not ready.*(resource|capacity)/);
    assert.deepEqual(ids((await json("frontier")).inProgress), ids(acquired));
    const [first] = acquired;
    await json("release", { ...guard(first), workerStopped: true, reason: "stopped" });
    const next = ["d", "c", "b", "a"].find(id => !ids(acquired).includes(id) &&
        !(["a", "b"].includes(id) && ["a", "b"].includes(acquired[1].sliceId)));
    assert.equal((await json("claim", claim(next))).acquired, true, "a chosen slice must not lose its slot to other ready work");
    assert.deepEqual(ids((await json("frontier")).inProgress), [acquired[1].sliceId, next].sort());
});

test("crashes before launch and before attachment preserve reservations across fresh CLI processes", async t => {
    const { cwd, dir, open, plan, json, reconcile } = fixture(t);
    await open();
    await plan([slice("a"), slice("b")]);
    const log = join(cwd, ".git", "spawns");
    writeFileSync(log, "");
    for (const [id, crash, expected] of [["a", "claimed", ""], ["b", "spawned", "try-b\n"]]) {
        await race(cwd, "claim", [claim(id)], crash);
        const before = snapshot(dir);
        const report = reconcile();
        assert.equal(reconcile(), report);
        assert.ok(JSON.parse(report).findings.some(item => item.sliceId === id && item.code === "confirm_worker"));
        assert.deepEqual(snapshot(dir), before);
        const record = (await json("json")).sliceRecords[id];
        assert.equal(record.attempt.id, `try-${id}`);
        assert.equal(record.attempt.releasedAt, null);
        assert.ok(!record.childSessionId);
        assert.equal(readFileSync(log, "utf8"), expected);
    }
});

test("each guarded SHA change invalidates the verdict; live drift blocks without writing", async t => {
    const { cwd, dir, open, plan, tree, json } = fixture(t);
    await open();
    await plan([slice("a"), slice("b", ["a"])]);
    const a = await json("claim", claim("a"));
    const worker = implement(tree("a"), "a");
    let record = await json("update_slice", {
        ...guard(a), ...worker, baseSha: a.baseSha, checks, state: "verified", prStatus: "open",
    });
    const ready = async () => assert.deepEqual((await json("frontier")).ready.map(item => item.sliceId), ["b"]);
    async function stale() {
        const frontier = await json("frontier");
        assert.equal(frontier.waitingVerification.find(item => item.sliceId === "a")?.reason, "stale");
        assert.equal(frontier.blocked.find(item => item.sliceId === "b")?.reason, "stale");
        await assert.rejects(json("claim", claim("b")), /not ready.*stale/);
    }
    await ready();
    for (const change of ["base", "head", "both"]) {
        const refs = {};
        if (change !== "base") refs.headSha = commit(worker.worktreePath, `advance head ${change}`);
        if (change !== "head") {
            refs.baseSha = commit(cwd, `advance base ${change}`);
            await assert.rejects(json("update_slice", { ...guard(record), baseSha: refs.baseSha,
                headSha: refs.headSha ?? record.headSha, checks, state: "verified" }), /not built on/);
            git(worker.worktreePath, "rebase", record.targetBranch);
            refs.headSha = git(worker.worktreePath, "rev-parse", "HEAD");
        }
        git(worker.worktreePath, "push", "--force", "origin", worker.branch);
        const updated = await json("update_slice", { ...guard(record), ...refs });
        const saved = JSON.parse(readFileSync(join(dir, "slices", "a.json"), "utf8"));
        for (const result of [updated, saved]) {
            assert.equal(result.state, "pr_open");
            assert.equal(result.verification, "stale");
            assert.equal(result.checks.staleAfterRebase, true);
            assert.equal(result.checks.verifiedBaseSha, record.baseSha);
            assert.equal(result.checks.verifiedHeadSha, record.headSha);
        }
        await stale();
        const proof = { ...guard(updated), baseSha: updated.baseSha, headSha: updated.headSha };
        await assert.rejects(json("update_slice", { ...proof, checks: { testsPassed: true } }), /mandatory/);
        record = await json("update_slice", { ...proof, checks, state: "verified" });
        assert.equal(record.verification, "passed");
        await ready();
    }
    const before = snapshot(dir);
    const headSha = commit(worker.worktreePath, "unreported drift");
    await stale();
    const drift = (await json("reconcile")).findings.find(item => item.code === "verdict_drift");
    assert.equal(drift.recorded.headSha, record.headSha);
    assert.equal(drift.observed.local.headSha, headSha);
    assert.deepEqual(snapshot(dir), before);
});

test("recovery distinguishes absent and idle sessions, detached and missing trees, and orphan branches", async t => {
    const { cwd, dir, open, plan, tree, json } = fixture(t);
    await open();
    await plan([slice("a")]);
    const a = await json("claim", claim("a"));
    const worker = tree("a");
    await json("update_slice", { ...guard(a), ...worker, childSessionId: "worker" });
    const before = snapshot(dir);
    const orphan = tree("orphan");
    const { findings } = await json("reconcile");
    assert.ok(findings.some(item => item.code === "confirm_worker" && item.sliceId === "a"));
    assert.equal(findings.find(item => item.code === "orphan_worktree").observed.branch, orphan.branch);
    const idle = await json("reconcile", {
        externalObservations: { sessions: { [a.attempt.id]: [{ sessionId: "worker", status: "idle" }] } },
    });
    assert.ok(idle.findings.some(item => item.code === "idle_without_pr" && item.sliceId === "a"));
    git(worker.worktreePath, "switch", "--detach");
    assert.ok((await json("reconcile")).findings.some(item => item.code === "detached_head"));
    git(cwd, "worktree", "remove", worker.worktreePath);
    git(cwd, "branch", "-D", worker.branch);
    const missing = (await json("reconcile")).findings.filter(item => item.sliceId === "a");
    for (const code of ["missing_worktree", "missing_branch"]) assert.ok(missing.some(item => item.code === code));
    assert.deepEqual(snapshot(dir), before);
});

test("v2 reads preserve bytes, CLI and tool agree, and guarded updates preserve unknown fields", async t => {
    const { dir, json, run, reconcile } = fixture(t);
    mkdirSync(join(dir, "slices"), { recursive: true });
    const core = join(dir, "workstream.json");
    const file = join(dir, "slices", "a.json");
    writeFileSync(core, JSON.stringify({
        schemaVersion: 2, slug, title: "Legacy", baseBranch: "release", forge: "github", extra: { keep: true },
        strategy: { selected: "tracer-slices", rationale: "Legacy", slices: [slice("a")] },
    }));
    writeFileSync(file, JSON.stringify({
        sliceId: "a", state: "verified", branch: "legacy", custom: ["keep"], checks,
    }));
    const before = snapshot(dir);
    assert.equal((await json("json")).sliceRecords.a.verification, "pending");
    const report = await run("reconcile");
    assert.equal(reconcile(), report);
    assert.ok(JSON.parse(report).findings.some(item => item.code === "missing_branch"));
    assert.deepEqual(snapshot(dir), before);
    await run("set_strategy", { learn: true });
    assert.deepEqual(JSON.parse(readFileSync(core, "utf8")).extra, { keep: true });
    const adopted = await json("claim", { ...claim("a"), adoptLegacy: true });
    await json("update_slice", { ...guard(adopted), notes: "adopted" });
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).custom, ["keep"]);
});

test("host and Learn choices change delivery and teaching modes but not profile gates", async t => {
    const { cwd, open, plan } = fixture(t);
    await open();
    await plan([slice("a")]);
    for (const profile of ["quick", "standard", "full", "explore", "learn"]) {
        const gates = resolveProfile({ profile }).gates;
        if (profile === "explore") assert.deepEqual(gates, ["findings"]);
        else for (const gate of ["file-fence", "claim", "sha-evidence", "tests", "review", "verification"]) {
            assert.ok(gates.includes(gate), `${profile} lacks ${gate}`);
        }
        for (const createSession of [false, true]) {
            for (const learn of [false, true]) {
                const args = { slug, profile, learn, capabilities: { createSession, taskWorkers: true } };
                const policy = resolveProfile(args);
                const advice = JSON.parse(await dispatchAdviseTool(args, cwd));
                const mode = createSession ? "worktree-session" : "worktree-task";
                const teach = createSession ? "interactive-session" : "inline-packet";
                for (const result of [policy, advice]) {
                    assert.equal(result.profile, profile);
                    assert.equal(result.workerMode, profile === "explore" ? "none" : mode);
                    assert.equal(result.teachMode, learn || profile === "learn" ? teach : "off");
                    assert.deepEqual(result.gates, gates);
                }
            }
        }
    }
});

test("ADO stacked PR guidance targets the parent then release", async t => {
    const { cwd, open, json } = fixture(t);
    git(cwd, "remote", "set-url", "origin", "https://dev.azure.com/example/project/_git/repo");
    await open();
    assert.equal((await json("json")).baseBranch, "release");
    const advice = JSON.parse(await dispatchAdviseTool({ slug }, cwd));
    assert.equal(advice.forge, "azdo");
    const { trackerPath } = await json("init_tracker_docs");
    const tracker = readFileSync(trackerPath, "utf8");
    assert.match(tracker, /--target-branch <lower-branch>/);
    assert.match(tracker, /az repos pr update .*--target-branch release/);
    assert.doesNotMatch(tracker, /\bmain\b/);
});
