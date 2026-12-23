import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { adviseSkills } from "../extensions/keel/lib/advisor.mjs";
import { assertCheckOnly, runCheck, showCommand, splitCommand } from "../extensions/keel/lib/checks.mjs";
import { humanMessages, mergeRequest } from "../extensions/keel/lib/request.mjs";
import { resolveGoal } from "../extensions/keel/lib/store.mjs";
import { dispatchWorkstreamTool } from "../extensions/keel/lib/tools.mjs";
import { runWorkflowCommand } from "../extensions/keel/lib/workflow-commands.mjs";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "keel-cli.mjs");
const CHECK = "node check.mjs";

function repo(t) {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "keel v7 ")));
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
    const main = join(root, "app");
    mkdirSync(main);
    const env = { ...process.env, COPILOT_HOME: join(root, "home"), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "gitconfig") };
    const run = (cwd, command, args) => spawnSync(command, args, { cwd, env, encoding: "utf8" });
    const git = (cwd, ...args) => {
        const result = run(cwd, "git", args);
        assert.equal(result.status, 0, result.stderr);
        return result.stdout.trim();
    };
    const keel = (cwd, ...args) => {
        const result = run(cwd, process.execPath, [cli, ...args]);
        return { ok: result.status === 0, text: (result.stdout + (result.status ? result.stderr : "")).trim(), out: result.stdout.trim() };
    };
    git(root, "init", "-q", "-b", "main", main);
    git(main, "config", "user.name", "Test");
    git(main, "config", "user.email", "test@example.invalid");
    for (const name of ["a", "b", "c"]) writeFileSync(join(main, `${name}.txt`), "old\n");
    // Passes only when every file named in the ticket was changed to "new".
    writeFileSync(join(main, "check.mjs"), 'import { readFileSync } from "node:fs";\nif (!process.argv.slice(2).every(f => readFileSync(f, "utf8").startsWith("new"))) process.exit(1);\n');
    git(main, "add", ".");
    git(main, "commit", "-qm", "start");
    const plan = (slices, extra = {}) => {
        const result = keel(main, "workitem", "open", "demo", "--json", JSON.stringify({ title: "Demo", baseBranch: "main", slices, ...extra }));
        assert.ok(result.ok, result.text);
    };
    const begin = (...args) => JSON.parse(keel(main, "begin", "demo", ...args).out);
    const done = (cwd, ...command) => keel(cwd, "done", "--summary", "Changed it", "--review", "Read the diff", ...(command.length ? ["--", ...command] : []));
    const audit = () => JSON.parse(keel(main, "workitem", "audit", "demo").out).status;
    return { root, main, git, keel, plan, begin, done, audit };
}

const slice = (id, extra = {}) => ({ sliceId: id, title: `Change ${id}`, files: [`${id}.txt`], verificationCmds: [`${CHECK} ${id}.txt`], noPush: true, ...extra });
const edit = (dir, id, text = "new\n") => writeFileSync(join(dir, `${id}.txt`), text);

test("one local ticket finishes in three calls", t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    const work = ctx.begin();
    assert.equal(work.acquired, true);
    edit(work.worktreePath, "a");
    const result = ctx.done(work.worktreePath, "node", "check.mjs", "a.txt");
    assert.ok(result.ok, result.text);
    assert.match(result.text, /Workstream: complete/);
    assert.equal(ctx.audit(), "complete");
});

test("claiming that tests passed does not finish a ticket", t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    const work = ctx.begin();
    edit(work.worktreePath, "a");
    writeFileSync(join(work.worktreePath, "a.txt"), "broken\n");
    const claim = ctx.keel(ctx.main, "workitem", "complete_local", "demo", "--json", JSON.stringify({
        sliceId: "a", attemptId: work.attemptId, expectedRevision: work.revision, noPush: true, review: "ok", outcome: "ok",
        evidencePath: "a.txt", checks: { testsPassed: true, codeReviewClean: true } }));
    assert.equal(claim.ok, false);
    assert.match(claim.text, /has not seen these checks pass/);
    assert.equal(ctx.done(work.worktreePath, "node", "check.mjs", "a.txt").ok, false);
    assert.notEqual(ctx.audit(), "complete");
});

test("an earlier pass cannot cover later edits, a later failure or a different command", t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    assert.ok(ctx.keel(dir, "check", "--", "node", "check.mjs", "a.txt").ok);
    edit(dir, "a", "new but untested\n");
    assert.match(ctx.done(dir).text, /have not passed on the current files/);
    assert.ok(ctx.keel(dir, "check", "--", "node", "-e", "0").ok);
    assert.match(ctx.done(dir).text, /have not passed on the current files/);
    edit(dir, "a");
    assert.ok(ctx.done(dir).ok);
});

test("staging or committing the tested files keeps the result, staging other content does not", t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    assert.ok(ctx.done(dir, "node", "check.mjs", "a.txt").ok);
    ctx.git(dir, "add", "a.txt");
    assert.equal(ctx.audit(), "complete");
    edit(dir, "a", "sneaky\n");
    ctx.git(dir, "add", "a.txt");
    edit(dir, "a");
    assert.notEqual(ctx.audit(), "complete");
    ctx.git(dir, "add", "a.txt");
    assert.equal(ctx.audit(), "complete");
    ctx.git(dir, "commit", "-qm", "a");
    assert.equal(ctx.audit(), "complete");
    ctx.git(dir, "rm", "-q", "--cached", "a.txt");
    assert.notEqual(ctx.audit(), "complete");
});

test("dependent local tickets build on finished commits without a push", t => {
    const ctx = repo(t);
    ctx.plan([slice("a"), slice("b", { dependsOn: ["a"] })]);
    const first = ctx.begin();
    const waiting = ctx.begin();
    assert.equal(waiting.acquired, false);
    assert.match(waiting.reason, /a is already reserved.*b waits for another ticket: a/);
    edit(first.worktreePath, "a");
    assert.match(ctx.done(first.worktreePath, "node", "check.mjs", "a.txt").text, /Commit the finished files/);
    ctx.git(first.worktreePath, "commit", "-qam", "a");
    assert.ok(ctx.done(first.worktreePath).ok);
    const second = ctx.begin();
    assert.equal(second.sliceId, "b");
    assert.equal(readFileSync(join(second.worktreePath, "a.txt"), "utf8").trim(), "new");
    edit(second.worktreePath, "b");
    assert.ok(ctx.done(second.worktreePath, "node", "check.mjs", "b.txt").ok);
    assert.equal(ctx.audit(), "complete");
});

test("a ticket that needs two local branches says what the user must do, then continues", t => {
    const ctx = repo(t);
    ctx.plan([slice("a"), slice("b"), slice("c", { dependsOn: ["a", "b"] })]);
    for (const id of ["a", "b"]) {
        const { worktreePath: dir } = ctx.begin("--slice", id);
        edit(dir, id);
        ctx.git(dir, "commit", "-qam", id);
        const result = ctx.done(dir, "node", "check.mjs", `${id}.txt`);
        assert.ok(result.ok, result.text);
    }
    assert.match(ctx.begin().reason, /c needs a and b together/);
    ctx.git(ctx.main, "merge", "-q", "--no-edit", "keel/demo-a");
    ctx.git(ctx.main, "merge", "-q", "--no-edit", "keel/demo-b");
    const last = ctx.begin();
    assert.equal(last.sliceId, "c", last.reason);
    edit(last.worktreePath, "c");
    assert.ok(ctx.done(last.worktreePath, "node", "check.mjs", "c.txt").ok);
    assert.equal(ctx.audit(), "complete");
});

test("an App checkout links itself with one command", t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    const work = ctx.begin("--host");
    assert.equal(work.worktreePath, null);
    assert.match(work.ticket, new RegExp(`start ${work.attemptId}`));
    const dir = join(ctx.root, "elsewhere");
    ctx.git(ctx.main, "worktree", "add", "-q", "-b", "app-branch", dir);
    assert.match(ctx.keel(dir, "check", "--", "node", "-e", "0").text, /Run the start command/);
    edit(dir, "c");
    const linked = ctx.keel(dir, "start", work.attemptId);
    assert.ok(linked.ok, linked.text);
    assert.ok(ctx.keel(dir, "start", work.attemptId).ok);
    edit(dir, "c", "old\n");
    edit(dir, "a");
    assert.ok(ctx.done(dir, "node", "check.mjs", "a.txt").ok);
    assert.equal(ctx.audit(), "complete");
});

test("a pull request ticket is verified at its commit", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { noPush: false })]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    assert.match(ctx.done(dir, "node", "check.mjs", "a.txt").text, /Commit your changes/);
    ctx.git(dir, "commit", "-qam", "a");
    const result = ctx.done(dir);
    assert.match(result.text, /Ready for a PR from keel\/demo into main/);
    const record = JSON.parse(ctx.keel(ctx.main, "workitem", "json", "demo").out).sliceRecords.a;
    assert.equal(record.verification, "passed");
    assert.equal(record.checks.source, "observed");
});

test("work outside the ticket is refused before the check runs", t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    edit(dir, "b");
    assert.match(ctx.done(dir, "node", "check.mjs", "a.txt").text, /outside your ticket: b\.txt/);
});

test("checks cannot hide installs or shells from the host's command approval", () => {
    for (const text of ["npm ci", "npx cowsay", "npm run postinstall", "pnpm add x", "corepack pnpm i", "cmd /c npm ci", "pwsh -Command npm ci",
        "bash -c ls", "node C:\\n\\npm-cli.js ci", "C:\\tools\\npm.cmd install", "node --no-warnings npm-cli.js install", "pip install x", "python -m pip install x", "dotnet tool install x",
        "powershell -NoProfile -Command Set-Content -f 1"]) {
        assert.throws(() => assertCheckOnly(splitCommand(text)[0]), undefined, text);
    }
    for (const text of ["npm test", "npm run lint", "pnpm test", "node --test", "pwsh -NoProfile -File .\\tools\\Check.ps1", "python -m pytest", "pip check", "cargo test add", "dotnet test"]) {
        assertCheckOnly(splitCommand(text)[0]);
    }
    assert.deepEqual(splitCommand('node --test "a b.mjs" && npm test'), [["node", "--test", "a b.mjs"], ["npm", "test"]]);
    assert.throws(() => splitCommand("npm test | tee log"), /List each command separately/);
});

test("tickets state each fact once and never contradict the delivery rule", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { summary: "Make a new." })]);
    const { ticket } = ctx.begin();
    const count = text => ticket.split(text).length - 1;
    assert.equal(count("node check.mjs a.txt"), 1);
    assert.equal(count("Make a new."), 1);
    assert.equal(count("You own: a.txt"), 1);
    assert.doesNotMatch(ticket, /skills|do not edit any file/i);
});

test("the advisor adds skills only for named risks", () => {
    for (const description of ["Add a session list to the sidebar", "Add a dark theme"]) {
        const plan = adviseSkills({ description });
        assert.deepEqual([...plan.specPhase, ...plan.ticketPhase], []);
        assert.equal(plan.direct, true);
    }
    const named = adviseSkills({ signals: ["bug", "performance", "concurrency", "wide-refactor"] });
    assert.equal(named.ticketPhase.length, 2);
    assert.throws(() => adviseSkills({ signals: ["scary"] }), /Unknown risk 'scary'. Use:/);
});

test("mistakes say how to recover", t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    assert.match(ctx.keel(ctx.main, "begin", "demo", "--slice", "z").text, /Tickets: a/);
    assert.match(ctx.keel(ctx.main, "workitem", "claim", "--attemptId", "x").text, /Unknown or incomplete option '--attemptId'/);
    assert.match(ctx.keel(ctx.main, "workitem", "status", "--json", "{bad}").text, /not valid JSON/);
    assert.equal(existsSync(join(ctx.main, ".git", "keel")), true);
});
test("a stopped ticket can be retried and the audit still completes", t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    const first = ctx.begin();
    edit(first.worktreePath, "a", "half finished\n");
    const released = ctx.keel(ctx.main, "workitem", "release", "demo", "--json", JSON.stringify({
        sliceId: "a", attemptId: first.attemptId, expectedRevision: first.revision, workerStopped: true }));
    assert.ok(released.ok, released.text);
    const second = ctx.begin();
    assert.notEqual(second.worktreePath, first.worktreePath);
    assert.match(second.ticket, /earlier attempt left unfinished work on keel\/demo/);
    assert.equal(readFileSync(join(first.worktreePath, "a.txt"), "utf8"), "half finished\n");
    edit(second.worktreePath, "a");
    assert.ok(ctx.done(second.worktreePath, "node", "check.mjs", "a.txt").ok);
    assert.equal(ctx.audit(), "complete");
});

test("a lock left by a crashed process clears itself, a lock from elsewhere does not", t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    const lock = join(ctx.main, ".git", "keel", "workstreams", "demo", "workstream.lock");
    const dead = spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" });
    const space = process.platform === "linux" ? readlinkSync("/proc/self/ns/pid") : process.platform;
    const holder = { token: "old", pid: Number(dead.stdout), host: hostname(), space };
    writeFileSync(lock, JSON.stringify({ ...holder, space: "another machine" }));
    assert.match(ctx.keel(ctx.main, "begin", "demo").text, /Timed out acquiring lock/);
    writeFileSync(lock, JSON.stringify(holder));
    assert.equal(ctx.begin().acquired, true);
    assert.equal(existsSync(lock), false);
});

test("a goal can be continued by name, and uncertainty shows choices", async t => {
    const ctx = repo(t);
    for (const [slug, title] of [["vision", "Face recognition"], ["albums", "Smart albums"]]) {
        assert.ok(ctx.keel(ctx.main, "workitem", "open", slug, "--json", JSON.stringify({ title, baseBranch: "main", slices: [slice("a")] })).ok);
    }
    const goal = text => resolveGoal({ cwd: ctx.main, text });
    assert.deepEqual(await goal("continue the face recognition feature"), { slug: "vision" });
    assert.deepEqual(await goal("albums"), { slug: "albums" });
    assert.deepEqual((await goal("")).choices.map(item => item.title).sort(), ["Face recognition", "Smart albums"]);
    assert.equal((await goal("dark mode")).choices.length, 2);
    const messages = [];
    const session = { log: text => messages.push(text), send: ({ prompt }) => messages.push(prompt) };
    await runWorkflowCommand(session, "resume", "face recognition", ctx.main);
    assert.match(messages.at(-1), /"workstream":"vision"/);
    await runWorkflowCommand(session, "resume", "", ctx.main);
    assert.match(messages.at(-1), /Face recognition \(0\/1 tickets done, runnable\)/);
    const picker = { ...session, capabilities: { ui: { elicitation: true } }, ui: { select: async (_, rows) => rows.find(row => row.startsWith("Smart")) } };
    await runWorkflowCommand(picker, "resume", "", ctx.main);
    assert.match(messages.at(-1), /"workstream":"albums"/);
});

test("project docs are never overwritten by automatic setup", async t => {
    const ctx = repo(t);
    mkdirSync(join(ctx.main, "docs", "agents"), { recursive: true });
    const guide = join(ctx.main, "docs", "agents", "issue-tracker.md");
    writeFileSync(guide, "ours\n");
    assert.ok(ctx.keel(ctx.main, "workitem", "init_tracker_docs").ok);
    assert.equal(readFileSync(guide, "utf8"), "ours\n");
});
test("after a restart a new agent continues in the same checkout", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { summary: "Make a new." })]);
    const work = ctx.begin();
    edit(work.worktreePath, "a", "half\n");
    const [found] = JSON.parse(ctx.keel(ctx.main, "workitem", "resume", "demo").out).interrupted;
    assert.equal(found.checkout, work.worktreePath);
    assert.equal(found.uncommitted, 1);
    assert.match(found.ticket, /Goal: Make a new\./);
    edit(found.checkout, "a");
    assert.ok(ctx.done(found.checkout, "node", "check.mjs", "a.txt").ok);
    assert.equal(ctx.audit(), "complete");
});
test("the user's own words reach every ticket and survive a restart", async t => {
    const ctx = repo(t);
    const said = [{ id: "1", text: "Round halves to even.\nNever touch legacy.txt. token=abc123secret" }];
    const call = args => dispatchWorkstreamTool({ slug: "demo", ...args }, ctx.main, undefined, async () => said);
    await call({ action: "open", title: "Demo", baseBranch: "main", slices: [slice("a", { summary: "Add tax." }), slice("b")] });
    said.push({ id: "2", text: "Also support CHF." });
    const { ticket } = JSON.parse(await call({ action: "begin", sliceId: "a" }));
    for (const text of ["> Round halves to even.", "> Never touch legacy.txt.", "> Also support CHF.", "Build only your part"]) assert.ok(ticket.includes(text), text);
    assert.doesNotMatch(ticket, /abc123secret/);
    const resumed = JSON.parse(ctx.keel(ctx.main, "workitem", "resume", "demo").out);
    assert.match(resumed.interrupted[0].ticket, /Round halves to even/);
});

test("only messages a person typed are kept, and long histories keep the first and newest", () => {
    const event = (content, data = {}, extra = {}) => ({ type: "user.message", id: content, data: { content, ...data }, ...extra });
    const kept = humanMessages([event("real"), event("skill text", { source: "skill-keel" }), event("go on", { isAutopilotContinuation: true }),
        event("from agent", { causalDependencies: ["x"] }), event("<system_notification>done"), event("child", {}, { agentId: "a" }), { type: "assistant.message", data: { content: "x" } }]);
    assert.deepEqual(kept.map(item => item.text), ["real"]);
    const talk = ["one", "two", "three"].map(id => ({ id, text: id }));
    assert.deepEqual(mergeRequest([talk[0], talk[2]], talk).map(item => item.id), ["one", "three"], "older history is not promoted");
    assert.deepEqual(mergeRequest([], talk, new Set(["one"])).map(item => item.id), ["two", "three"], "another goal's message stays there");
    const long = Array.from({ length: 9 }, (_, i) => ({ id: String(i), text: `${i}`.repeat(3000) }));
    const merged = mergeRequest([], long);
    assert.equal(merged.at(-1).id, "8");
    assert.ok(merged.length < 9);
    const grown = mergeRequest([{ id: "goal", text: "goal" }], long);
    assert.deepEqual([grown[0].id, grown.at(-1).id], ["goal", "8"]);
    assert.equal(mergeRequest(merged, [long[8]]), merged);
});

const commit = (ctx, dir, message = "work") => { ctx.git(dir, "add", "-A"); ctx.git(dir, "commit", "-qm", message); };
const finish = (ctx, work, id) => {
    const result = ctx.done(work.worktreePath, "node", "check.mjs", `${id}.txt`);
    assert.ok(result.ok, result.text);
};

test("merging later untested commits does not complete a ticket", t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    const work = ctx.begin();
    edit(work.worktreePath, "a");
    commit(ctx, work.worktreePath);
    finish(ctx, work, "a");
    edit(work.worktreePath, "a", "broken\n");
    commit(ctx, work.worktreePath);
    ctx.git(ctx.main, "merge", "-q", work.branch);
    assert.notEqual(ctx.audit(), "complete");
    edit(work.worktreePath, "a", "new again\n");
    commit(ctx, work.worktreePath);
    finish(ctx, work, "a");
    assert.equal(ctx.audit(), "complete");
});

test("a dependent ticket never starts from commits its parent did not own", t => {
    const ctx = repo(t);
    ctx.plan([slice("a"), slice("b", { dependsOn: ["a"] })]);
    const work = ctx.begin();
    edit(work.worktreePath, "a");
    commit(ctx, work.worktreePath);
    finish(ctx, work, "a");
    edit(work.worktreePath, "c", "rogue\n");
    commit(ctx, work.worktreePath);
    assert.equal(ctx.begin().acquired, false);
    ctx.git(work.worktreePath, "reset", "-q", "--hard", "HEAD~1");
    assert.equal(ctx.begin().acquired, true);
});

test("local tickets keep working when the base branch or a parent commit moves", t => {
    const ctx = repo(t);
    ctx.plan([slice("a"), slice("b"), slice("c", { dependsOn: ["b"] })]);
    const a = ctx.begin("--slice", "a");
    const b = ctx.begin("--slice", "b");
    edit(a.worktreePath, "a");
    commit(ctx, a.worktreePath);
    finish(ctx, a, "a");
    ctx.git(ctx.main, "merge", "-q", a.branch);
    edit(b.worktreePath, "b");
    commit(ctx, b.worktreePath);
    ctx.git(b.worktreePath, "rebase", "-q", "main");
    finish(ctx, b, "b");
    const c = ctx.begin("--slice", "c");
    edit(c.worktreePath, "c");
    commit(ctx, c.worktreePath);
    ctx.git(b.worktreePath, "commit", "-q", "--amend", "-m", "Reworded");
    finish(ctx, c, "c");
    assert.equal(ctx.audit(), "complete");
    edit(b.worktreePath, "b", "new, but different\n");
    commit(ctx, b.worktreePath);
    finish(ctx, b, "b");
    const blocked = ctx.done(c.worktreePath, "node", "check.mjs", "c.txt");
    assert.match(blocked.text, /changed after this ticket started from it\. Rebase onto/);
});

test("finished work reopens on a newer failure or a changed plan, and can finish again after edits", t => {
    const ctx = repo(t);
    writeFileSync(join(ctx.main, ".gitignore"), "tmp/\n");
    writeFileSync(join(ctx.main, "flaky.mjs"), 'import { existsSync } from "node:fs";\nprocess.exit(existsSync("tmp/fail") ? 1 : 0);\n');
    commit(ctx, ctx.main);
    ctx.plan([slice("a", { verificationCmds: ["node flaky.mjs"] })]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    assert.ok(ctx.done(dir, "node", "flaky.mjs").ok);
    mkdirSync(join(dir, "tmp"));
    writeFileSync(join(dir, "tmp", "fail"), "");
    ctx.keel(dir, "check", "--", "node", "flaky.mjs");
    assert.notEqual(ctx.audit(), "complete");
    rmSync(join(dir, "tmp"), { recursive: true });
    edit(dir, "a", "new and better\n");
    assert.ok(ctx.done(dir, "node", "flaky.mjs").ok);
    assert.equal(ctx.audit(), "complete");
    ctx.keel(ctx.main, "workitem", "set_strategy", "demo", "--json", JSON.stringify({ slices: [slice("a", { verificationCmds: ["node -e process.exit(7)"] })] }));
    assert.notEqual(ctx.audit(), "complete");
});

test("a pull request cannot be verified without the files that were tested", t => {
    const ctx = repo(t);
    writeFileSync(join(ctx.main, ".gitignore"), "made/\n");
    commit(ctx, ctx.main);
    const command = "node check.mjs a.txt made/x.txt";
    ctx.plan([slice("a", { noPush: false, files: ["a.txt", "made/x.txt"], verificationCmds: [command] })]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    mkdirSync(join(dir, "made"));
    writeFileSync(join(dir, "made", "x.txt"), "new\n");
    commit(ctx, dir);
    assert.match(ctx.done(dir, ...command.split(" ")).text, /does not contain the tested version of: made\/x\.txt/);
    ctx.git(dir, "add", "-f", "made/x.txt");
    ctx.git(dir, "commit", "-qm", "add file");
    assert.ok(ctx.done(dir, ...command.split(" ")).ok);
});

test("workstreams share a repository without sharing checkouts or blocking each other", t => {
    const ctx = repo(t);
    ctx.plan([slice("a-b"), slice("c")].map(item => ({ ...item, files: [`${item.sliceId[0]}.txt`], verificationCmds: [`node check.mjs ${item.sliceId[0]}.txt`] })));
    ctx.keel(ctx.main, "workitem", "open", "demo-a", "--json", JSON.stringify({ title: "Other", baseBranch: "main", slices: [slice("b"), slice("c")] }));
    const one = ctx.begin("--slice", "a-b");
    const two = JSON.parse(ctx.keel(ctx.main, "begin", "demo-a", "--slice", "b").out);
    assert.notEqual(one.worktreePath, two.worktreePath);
    const broken = join(ctx.main, ".git", "keel", "workstreams", "broken");
    mkdirSync(broken);
    writeFileSync(join(broken, "workstream.json"), "{oops");
    edit(two.worktreePath, "b");
    finish(ctx, two, "b");
    const gaps = JSON.parse(ctx.keel(ctx.main, "workitem", "audit", "demo-a").out).evidenceGaps;
    assert.ok(!gaps.some(gap => gap.reason === "orphan_worktree"));
});

test("a failed launch can be retried in its own checkout, and a ticket can claim another file", t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    const first = ctx.begin();
    assert.ok(ctx.keel(ctx.main, "workitem", "release", "demo", "--json", JSON.stringify({
        sliceId: "a", attemptId: first.attemptId, expectedRevision: first.revision, reason: "spawn_failed" })).ok);
    const second = ctx.begin();
    assert.notEqual(second.worktreePath, first.worktreePath);
    edit(second.worktreePath, "a");
    edit(second.worktreePath, "c");
    assert.match(ctx.done(second.worktreePath, "node", "check.mjs", "a.txt").text, /outside your ticket: c\.txt/);
    assert.ok(ctx.keel(second.worktreePath, "own", "c.txt", "--reason", "The change needs it").ok);
    finish(ctx, second, "a");
    assert.equal(ctx.audit(), "complete");
});

test("a timeout stops everything the check started", async t => {
    const { main } = repo(t);
    writeFileSync(join(main, "slow.mjs"), 'import { spawn } from "node:child_process";\nspawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: "inherit" });\nsetTimeout(() => {}, 20000);\n');
    const started = Date.now();
    const result = await runCheck(["node", "slow.mjs"], { cwd: main, timeoutMs: 1000, echo: false });
    assert.equal(result.timedOut, true);
    assert.ok(Date.now() - started < 10_000);
});

test("commands shown to workers survive being pasted back", () => {
    for (const argv of [["node", "t.mjs", "A=1&B=2"], ["npx.cmd", "--grep", "a b"], ["node", "x", "$HOME"], ["node", "x", "it's"]]) {
        assert.deepEqual(splitCommand(showCommand(argv)), [argv]);
    }
    assert.equal(showCommand(["node", "x", "A=1&B=2", "$x"]), `node x "A=1&B=2" '$x'`);
    const shell = process.platform === "win32" ? ["powershell", ["-NoProfile", "-Command"]] : ["sh", ["-c"]];
    const shown = showCommand(["node", "-p", "process.argv[1]", "Bob's $5"]);
    assert.equal(spawnSync(shell[0], [...shell[1], shown], { encoding: "utf8" }).stdout.trim(), "Bob's $5");
});

test("a merge that changes the finished files does not complete the ticket", t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    const work = ctx.begin();
    edit(work.worktreePath, "a");
    commit(ctx, work.worktreePath);
    finish(ctx, work, "a");
    edit(ctx.main, "a", "other\n");
    commit(ctx, ctx.main);
    spawnSync("git", ["merge", "-q", work.branch], { cwd: ctx.main });
    edit(ctx.main, "a", "broken resolution\n");
    commit(ctx, ctx.main, "merge");
    assert.notEqual(ctx.audit(), "complete");
});

test("finished work stays complete after the user merges it and cleans up", t => {
    const ctx = repo(t);
    ctx.plan([slice("a"), slice("b", { dependsOn: ["a"] })]);
    const a = ctx.begin();
    edit(a.worktreePath, "a");
    commit(ctx, a.worktreePath);
    finish(ctx, a, "a");
    const b = ctx.begin();
    const clean = work => {
        ctx.git(ctx.main, "merge", "-q", "--no-edit", work.branch);
        ctx.git(ctx.main, "worktree", "remove", work.worktreePath);
        ctx.git(ctx.main, "branch", "-D", work.branch);
    };
    clean(a);
    edit(b.worktreePath, "b");
    finish(ctx, b, "b");
    commit(ctx, b.worktreePath);
    clean(b);
    assert.equal(ctx.audit(), "complete");
});

test("a third ticket waits until a rebuilt first ticket is tested again", t => {
    const ctx = repo(t);
    ctx.plan([slice("a"), slice("b", { dependsOn: ["a"] }), slice("c", { dependsOn: ["b"] })]);
    const a = ctx.begin();
    edit(a.worktreePath, "a");
    commit(ctx, a.worktreePath);
    finish(ctx, a, "a");
    const b = ctx.begin();
    edit(a.worktreePath, "a", "broken\n");
    commit(ctx, a.worktreePath);
    ctx.git(b.worktreePath, "rebase", "-q", a.branch);
    edit(b.worktreePath, "b");
    commit(ctx, b.worktreePath);
    finish(ctx, b, "b");
    assert.equal(ctx.begin().acquired, false);
});