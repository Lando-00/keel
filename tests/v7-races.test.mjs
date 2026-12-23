// Results and locks must survive a change or a crash at the worst moment.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { isTestFile } from "../extensions/keel/lib/weak-check.mjs";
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
    for (const exit of [0, 1]) {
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
        const replanned = ctx.keel(ctx.main, "workitem", "set_strategy", "demo", "--json", JSON.stringify({ reason: "Another check", slices: plan("node check.mjs c.txt") }));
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
    assert.ok(report("--run", "https://ci.invalid/1").ok);
    assert.equal(jobs(), "https://ci.invalid/2");
    assert.match(ctx.keel(dir, "test", "look").text, /--run "https:\/\/ci\.invalid\/2"/);
    assert.ok(report().ok, "only one job is left, so it needs no name");
    assert.equal(jobs(), undefined);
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

test("an unfinished lock from an older Keel clears once it is old, and never while it is new", t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    const lock = join(folder(ctx), "workstream.lock");
    for (const path of [lock, `${lock}.cleanup`]) writeFileSync(path, "");
    const again = () => ctx.keel(ctx.main, "workitem", "set_strategy", "demo", "--json", JSON.stringify({ reason: "Again", slices: [slice("a")] }));
    assert.match(again().text, /Timed out acquiring lock/);
    for (const path of [lock, `${lock}.cleanup`]) utimesSync(path, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    assert.ok(again().ok);
    assert.equal(existsSync(lock), false);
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
