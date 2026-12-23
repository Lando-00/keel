// Results and locks must survive a change or a crash at the worst moment.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { isTestFile } from "../extensions/keel/lib/weak-check.mjs";
import { mutateWorkstream } from "../extensions/keel/lib/store.mjs";
import { edit, repo, slice } from "./v7-fixtures.mjs";
import { context, createRoot } from "./v5-fixtures.mjs";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(here, "scripts", "keel-cli.mjs");
const commit = (ctx, dir) => { ctx.git(dir, "add", "-A"); ctx.git(dir, "commit", "-qm", "work"); };
const folder = ctx => join(ctx.main, ".git", "keel", "workstreams", "demo");
const saved = ctx => JSON.parse(readFileSync(join(folder(ctx), "workstream.json"), "utf8"));
const environment = (ctx, extra) => {
    const env = { ...process.env, COPILOT_HOME: join(ctx.root, "home"), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(ctx.root, "gitconfig"), ...extra };
    delete env.NODE_TEST_CONTEXT;
    return env;
};

test("verify saves nothing when the plan changes while it runs", async t => {
    const changes = [[0, plan => plan("node check.mjs c.txt")], [1, plan => plan("node check.mjs c.txt")], [0, plan => plan("node slow.mjs").map(item => ({ ...item, files: [...item.files, "c.txt"], dependsOn: item.sliceId === "b" ? ["a"] : [] }))]];
    for (const [exit, change] of changes) {
        const ctx = repo(t);
        writeFileSync(join(ctx.main, "slow.mjs"), `import { existsSync, writeFileSync } from "node:fs";
const { STARTED, GO } = process.env;
if (STARTED) { writeFileSync(STARTED, ""); while (!existsSync(GO)) await new Promise(done => setTimeout(done, 50)); process.exit(${exit}); }
`);
        commit(ctx, ctx.main);
        const plan = command => ["a", "b"].map(id => slice(id, { verificationCmds: [command] }));
        ctx.plan(plan("node slow.mjs"));
        for (const id of ["a", "b"]) {
            const work = ctx.begin("--slice", id);
            edit(work.worktreePath, id);
            commit(ctx, work.worktreePath);
            assert.ok(ctx.done(work.worktreePath, "node", "slow.mjs").ok);
            ctx.git(ctx.main, "merge", "-q", "--no-edit", work.branch);
        }
        const STARTED = join(ctx.root, "started"), GO = join(ctx.root, "go");
        const child = spawn(process.execPath, [cli, "verify", "demo"], { cwd: ctx.main, env: environment(ctx, { STARTED, GO }) });
        let output = "";
        for (const stream of [child.stdout, child.stderr]) stream.on("data", data => { output += data; });
        const ended = new Promise(done => child.on("exit", done));
        while (!existsSync(STARTED) && child.exitCode === null) await new Promise(done => setTimeout(done, 50));
        const replanned = ctx.keel(ctx.main, "workitem", "set_strategy", "demo", "--json", JSON.stringify({ reason: "Changed", slices: change(plan) }));
        writeFileSync(GO, "");
        assert.notEqual(await ended, 0);
        assert.ok(replanned.ok, replanned.text);
        assert.match(output, /plan changed while the checks ran/);
        assert.equal(saved(ctx).together, undefined);
    }
});

test("a late report closes its own job, not a newer one", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { verificationCmds: [], prove: [{ id: "look", what: "Looks right" }] })]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    commit(ctx, dir);
    const jobs = () => JSON.parse(readFileSync(join(folder(ctx), "slices", "a.json"), "utf8")).testing.look?.run;
    const report = (...extra) => ctx.keel(dir, "prove", "look", "--result", "unclear", "--how", "ran it", "--actual", "timed out", ...extra);
    ctx.keel(dir, "test", "look");
    ctx.keel(dir, "test", "look", "--run", "https://ci.invalid/1");
    ctx.keel(dir, "test", "look", "--run", "https://ci.invalid/2");
    assert.match(report().text, /Add --run.*ci\.invalid\/1, https:\/\/ci\.invalid\/2/);
    assert.match(report("--run", "https://ci.invalid/other").text, /was not saved for the current code/);
    assert.ok(report("--run", "https://ci.invalid/2").ok);
    assert.equal(jobs(), "https://ci.invalid/1", "the older job still counts");
    ctx.keel(dir, "test", "look", "--run", "https://ci.invalid/2");
    assert.ok(report("--run", "https://ci.invalid/1").ok);
    assert.equal(jobs(), "https://ci.invalid/2");
    assert.match(ctx.keel(dir, "test", "look").text, /--run "https:\/\/ci\.invalid\/2"/);
    assert.ok(report().ok, "only one job is left, so it needs no name");
    assert.equal(jobs(), undefined);
});

test("jobs saved at the same moment are both kept, and stay visible after the ticket finishes", async t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { verificationCmds: [], prove: [{ id: "look", what: "Looks right" }] })]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    commit(ctx, dir);
    ctx.keel(dir, "test", "look");
    let children;
    await mutateWorkstream({ cwd: ctx.main, slug: "demo", async mutate() {
        children = ["job-1", "job-2"].map(job => spawn(process.execPath, [cli, "test", "look", "--run", job], { cwd: dir, env: environment(ctx), stdio: "ignore" }));
        children = children.map(child => new Promise(done => child.on("exit", done)));
        await new Promise(done => setTimeout(done, 2500));
    } });
    assert.deepEqual(await Promise.all(children), [0, 0]);
    const brief = ctx.keel(dir, "test", "look").text;
    assert.match(brief, /job-1/);
    assert.match(brief, /job-2/);
    writeFileSync(join(ctx.root, "seen.txt"), "fine");
    assert.ok(ctx.keel(dir, "prove", "look", "--result", "pass", "--how", "ran", "--expected", "ok", "--actual", "ok", "--evidence", join(ctx.root, "seen.txt"), "--run", "job-1").ok);
    assert.ok(ctx.done(dir).ok);
    assert.deepEqual(JSON.parse(ctx.keel(ctx.main, "workitem", "audit", "demo").out).openJobs, [{ sliceId: "a", test: "look", jobs: ["job-2"] }]);
    const text = () => ctx.keel(ctx.main, "workitem", "audit", "demo", "--json", '{"format":"text"}').text;
    assert.match(text(), /no result was collected for look: job-2/);
    ctx.keel(ctx.main, "workitem", "set_strategy", "demo", "--json", JSON.stringify({ reason: "Not needed", slices: [slice("a", { verificationCmds: [] })] }));
    assert.doesNotMatch(text(), /job-2/, "a test nobody asks for has no open jobs");
});

test("a crash at any step of taking or clearing a lock clears itself", t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    const hook = join(ctx.root, "crash.cjs");
    // Stops the process just before its Nth change to a lock file.
    writeFileSync(hook, `const fs = require("node:fs"); let left = Number(process.env.CRASH_AT);
for (const name of ["openSync", "writeFileSync", "linkSync", "unlinkSync"]) {
    const real = fs[name];
    fs[name] = (...args) => {
        const lock = args.some(arg => typeof arg === "string" && arg.includes("workstream.lock") && !arg.includes("{"));
        if (lock && --left === 0) process.kill(process.pid, "SIGKILL");
        return real(...args);
    };
}
require("node:module").syncBuiltinESMExports();`);
    const plan = JSON.stringify({ reason: "Again", slices: [slice("a")] });
    const run = crashAt => spawnSync(process.execPath, [...(crashAt ? ["--require", hook] : []), cli, "workitem", "set_strategy", "demo", "--json", plan],
        { cwd: ctx.main, env: environment(ctx, { CRASH_AT: String(crashAt ?? 0) }), encoding: "utf8" });
    // Start every round from a lock that a dead process left, so clean-up steps are covered too.
    let crashes = 0;
    for (let step = 1; step < 40; step++) {
        const gone = spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" });
        const seed = spawnSync(process.execPath, ["--input-type=module", "-e", `import { writeFileSync, readlinkSync } from "node:fs"; import { hostname } from "node:os";
writeFileSync(${JSON.stringify(join(folder(ctx), "workstream.lock"))}, JSON.stringify({ token: "old", pid: ${gone.stdout.trim()}, host: hostname(), space: process.platform === "linux" ? readlinkSync("/proc/self/ns/pid") : process.platform }));`]);
        assert.equal(seed.status, 0);
        const crashed = run(step).status !== 0;
        const next = run();
        assert.equal(next.status, 0, `after a crash at step ${step}: ${next.stderr}`);
        // A finished clean-up may leave its own lock behind. The next round shows that it does no harm.
        assert.equal(existsSync(join(folder(ctx), "workstream.lock")), false);
        if (!crashed) break;
        crashes++;
    }
    assert.ok(crashes >= 6, `only ${crashes} steps were tried`);
});

test("a lock that names nobody is never removed, and Keel says how to clear it", t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    const lock = join(folder(ctx), "workstream.lock");
    writeFileSync(lock, "");
    utimesSync(lock, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
    const again = () => ctx.keel(ctx.main, "workitem", "set_strategy", "demo", "--json", JSON.stringify({ reason: "Again", slices: [slice("a")] }));
    assert.match(again().text, /Close the other Copilot sessions.*then delete: .*workstream\.lock$/);
    assert.ok(existsSync(lock));
    rmSync(lock);
    assert.ok(again().ok);
});

test("many processes at once lose no update, even after a crash", async t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    const lock = join(folder(ctx), "workstream.lock");
    const gone = spawnSync(process.execPath, ["-e", `console.log(JSON.stringify({ token: "old", pid: process.pid, host: require("os").hostname(), space: process.platform === "linux" ? require("fs").readlinkSync("/proc/self/ns/pid") : process.platform }))`], { encoding: "utf8" });
    for (const path of [lock, `${lock}.cleanup`]) writeFileSync(path, gone.stdout);
    const script = `import { mutateWorkstream } from ${JSON.stringify(pathToFileURL(join(here, "extensions/keel/lib/store.mjs")).href)};
for (let i = 0; i < 15; i++) await mutateWorkstream({ cwd: ${JSON.stringify(ctx.main)}, slug: "demo", lockTimeoutMs: 60000, mutate(ws) { ws.count = (ws.count ?? 0) + 1; } });`;
    const workers = Array.from({ length: 6 }, () => spawn(process.execPath, ["--input-type=module", "-e", script], { env: environment(ctx), stdio: ["ignore", "ignore", "pipe"] }));
    let errors = "";
    for (const worker of workers) worker.stderr.on("data", data => { errors += data; });
    assert.deepEqual(await Promise.all(workers.map(worker => new Promise(done => worker.on("exit", done)))), workers.map(() => 0), errors);
    assert.equal(saved(ctx).count, 90);
});

test("a test that cannot load on the old code is not proof that it would catch a mistake", t => {
    const ctx = repo(t);
    writeFileSync(join(ctx.main, "calc.mjs"), "export const one = 1;\n");
    commit(ctx, ctx.main);
    ctx.plan([slice("a", { files: ["calc.mjs", "tests/calc.test.mjs"], verificationCmds: ["node --test tests/calc.test.mjs"] })]);
    const { worktreePath: dir } = ctx.begin();
    mkdirSync(join(dir, "tests"));
    const write = body => writeFileSync(join(dir, "tests", "calc.test.mjs"), `import test from "node:test";\nimport assert from "node:assert";\nimport * as calc from "../calc.mjs";\n${body}`);
    const check = () => ctx.keel(dir, "check", "--", "node", "--test", "tests/calc.test.mjs").text;
    write('import { add } from "../calc.mjs";\ntest("add", () => { typeof add; });\n');
    assert.match(check(), /Failed/, "an earlier failure to load says nothing either");
    writeFileSync(join(dir, "calc.mjs"), "export const one = 1;\nexport const add = (a, b) => a - b;\n");
    assert.match(check(), /cannot tell whether they would catch a mistake/);
    write('test("add", () => assert.equal(calc.add?.(3, 1), 2));\n');
    assert.doesNotMatch(check(), /Note:/);
    write('test("add", () => assert.equal("SyntaxError: bad", calc.add?.(2, 1) === 3 ? "SyntaxError: bad" : "fine"));\n');
    assert.match(check(), /Failed/);
    write('test("add", () => {});\n');
    writeFileSync(join(dir, "calc.mjs"), "export const one = 1;\nexport const add = (a, b) => a + b;\n");
    assert.match(check(), /also passes without your change/);
});

test("test folders and files are recognised in .NET and Java layouts, similar words are not", () => {
    for (const path of ["src/Foo.Tests/Calc.cs", "Foo.UnitTests/Calc.cs", "src/FooTests/Calc.cs", "src/Foo/CalcTests.cs", "app/CalcTest.java", "tests/a.js"]) assert.ok(isTestFile(path), path);
    for (const path of ["src/latest/index.js", "src/contest.cs", "docs/Testing.md", "src/Foo/Calc.cs", "src/attestation/a.ts"]) assert.ok(!isTestFile(path), path);
});

test("the evaluation notices when empty repositories are no longer refused", t => {
    const root = createRoot();
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
    const checkout = join(root, "keel");
    const { git } = context(root, checkout);
    git(root, "init", checkout);
    git(checkout, "fetch", "--depth=1", "--no-tags", here, "HEAD");
    git(checkout, "checkout", "--detach", "FETCH_HEAD");
    const refused = () => {
        const result = spawnSync(process.execPath, [join(here, "scripts", "evaluate-autopilot.mjs"), "prepare", "bug", checkout], { encoding: "utf8" });
        assert.equal(result.status, 0, result.stderr);
        const run = JSON.parse(result.stdout);
        rmSync(run.root, { recursive: true, force: true, maxRetries: 3 });
        return run.rejectedEmpty;
    };
    assert.equal(refused(), true);
    const file = join(checkout, "extensions", "keel", "lib", "preflight.mjs"), source = readFileSync(file, "utf8");
    const weakened = source.replace(/problems\.push\("empty tree;[^"]*"\)/, "{}");
    assert.notEqual(weakened, source);
    writeFileSync(file, weakened);
    git(checkout, "-c", "user.name=T", "-c", "user.email=t@x.invalid", "commit", "-qam", "Weaken");
    assert.equal(refused(), false);
});

test("a request that is not text is refused before anything is created", t => {
    const ctx = repo(t);
    const result = ctx.keel(ctx.main, "workitem", "open", "demo", "--json", JSON.stringify({ title: "Demo", baseBranch: "main", request: ["one"], slices: [slice("a")] }));
    assert.match(result.text, /'request' must be text/);
    assert.equal(existsSync(folder(ctx)), false);
});
