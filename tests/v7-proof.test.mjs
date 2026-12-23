import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { assertCheckOnly } from "../extensions/keel/lib/checks.mjs";
import { redact } from "../extensions/keel/lib/request.mjs";
import { dispatchWorkstreamTool } from "../extensions/keel/lib/tools.mjs";
import { isLocalTest } from "../extensions/keel/lib/weak-check.mjs";
import { edit, repo, slice } from "./v7-fixtures.mjs";

const commit = (ctx, dir) => { ctx.git(dir, "add", "-A"); ctx.git(dir, "commit", "-qm", "work"); };
const item = (extra = {}) => ({ id: "reads-well", what: "The text reads well", ...extra });
const audit = ctx => JSON.parse(ctx.keel(ctx.main, "workitem", "audit", "demo").out);
function report(ctx, dir, extra = {}, id = "reads-well") {
    const proof = join(ctx.root, "response.txt");
    writeFileSync(proof, "looks right token=abc123secret\n");
    const fields = { result: "pass", how: "Read it", expected: "Clear", actual: "Clear", evidence: proof, ...extra };
    return ctx.keel(dir, "prove", id, ...Object.entries(fields).filter(([, value]) => value !== null).flatMap(([key, value]) => [`--${key}`, value]));
}

test("a ticket no command can prove finishes on an agent's evidence, and the audit says so", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { verificationCmds: [], prove: [item()] })]);
    const { worktreePath: dir, ticket } = ctx.begin();
    assert.match(ticket, /The text reads well/);
    edit(dir, "a");
    assert.match(ctx.done(dir).text, /not tested on the current files/);
    assert.match(report(ctx, dir).text, /Start with: test reads-well/);
    const brief = ctx.keel(dir, "test", "reads-well");
    assert.match(brief.text, /prove reads-well --cwd/);
    assert.match(report(ctx, dir, { evidence: null }).text, /--evidence/);
    assert.ok(report(ctx, dir).ok);
    assert.ok(ctx.done(dir).ok);
    const result = audit(ctx);
    assert.equal(result.status, "complete");
    assert.deepEqual(result.agentTested.map(entry => [entry.test, entry.by]), [["reads-well", "agent"]]);
});

test("a pass needs both the planned command and the agent's test on the same files", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { prove: [item()] })]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    assert.match(ctx.done(dir, "node", "check.mjs", "a.txt").text, /reads-well/);
    ctx.keel(dir, "test", "reads-well");
    edit(dir, "a", "new, edited during the test\n");
    assert.match(report(ctx, dir).text, /changed after this test started/);
    ctx.keel(dir, "test", "reads-well");
    assert.ok(report(ctx, dir).ok);
    assert.ok(ctx.done(dir, "node", "check.mjs", "a.txt").ok);
    edit(dir, "a", "new, edited afterwards\n");
    assert.notEqual(audit(ctx).status, "complete");
});

test("could not tell and failed never count, and the newest result wins", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { verificationCmds: [], prove: [item()] })]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    const run = result => { ctx.keel(dir, "test", "reads-well"); return report(ctx, dir, { result, actual: `it was ${result}` }); };
    assert.match(run("unclear").text, /is unclear/);
    assert.match(ctx.done(dir).text, /could not tell: it was unclear/);
    run("pass");
    assert.ok(ctx.done(dir).ok);
    run("fail");
    assert.notEqual(audit(ctx).status, "complete");
    assert.match(ctx.done(dir).text, /failed: it was fail/);
});

test("a deployed test must match the ticket's commit", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { noPush: false, verificationCmds: [], prove: [item({ deployed: true })] })]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    assert.match(ctx.keel(dir, "test", "reads-well").text, /Commit your changes first/);
    commit(ctx, dir);
    assert.ok(ctx.keel(dir, "test", "reads-well").ok);
    assert.match(report(ctx, dir).text, /--build/);
    assert.match(report(ctx, dir, { build: ctx.git(ctx.main, "rev-parse", "HEAD") }).text, /Deploy this commit/);
    assert.ok(report(ctx, dir, { build: ctx.git(dir, "rev-parse", "--short=9", "HEAD") }).ok);
    const done = ctx.done(dir);
    assert.ok(done.ok, done.text);
    assert.match(done.text, /Ready for a PR/);
});

test("an independent test names its tester", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { verificationCmds: [], prove: [item({ by: "independent" })] })]);
    const { worktreePath: dir, ticket } = ctx.begin();
    assert.match(ticket, /fresh agent that did not write this code/);
    edit(dir, "a");
    assert.match(ctx.keel(dir, "test", "reads-well").text, /Try to show that it does not work/);
    assert.match(report(ctx, dir).text, /--tester/);
    assert.ok(report(ctx, dir, { tester: "another model" }).ok);
    assert.ok(ctx.done(dir).ok);
    assert.equal(audit(ctx).agentTested[0].tester, "another model");
});

test("required proof cannot be dropped silently once work has started", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { prove: [item({ by: "independent" })] })]);
    const { worktreePath: dir } = ctx.begin();
    const replan = (next, extra = {}) => ctx.keel(ctx.main, "workitem", "set_strategy", "demo", "--json", JSON.stringify({ slices: [next], ...extra }));
    assert.match(replan(slice("a")).text, /would stop requiring: reads-well/);
    assert.match(replan(slice("a", { prove: [item()] })).text, /no longer independent/);
    assert.ok(replan(slice("a"), { reason: "The user said to skip it" }).ok);
    edit(dir, "a");
    assert.ok(ctx.done(dir, "node", "check.mjs", "a.txt").ok);
    const [dropped] = audit(ctx).relaxed;
    assert.match(dropped.dropped, /reads-well/);
    assert.equal(dropped.reason, "The user said to skip it");
});

test("evidence is kept without secrets, and losing it reopens the ticket", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { verificationCmds: [], prove: [item()] })]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    ctx.keel(dir, "test", "reads-well");
    assert.ok(report(ctx, dir).ok);
    assert.ok(ctx.done(dir).ok);
    const receipts = join(ctx.main, ".git", "keel", "workstreams", "demo", "receipts");
    const saved = readdirSync(receipts).find(name => name.endsWith("response.txt"));
    assert.doesNotMatch(readFileSync(join(receipts, saved), "utf8"), /abc123secret/);
    rmSync(join(ctx.root, "response.txt"));
    assert.equal(audit(ctx).status, "complete");
    rmSync(join(receipts, saved));
    assert.notEqual(audit(ctx).status, "complete");
});

test("opening a goal that matches unfinished work offers to continue it", async t => {
    const ctx = repo(t);
    const open = (title, extra = {}) => dispatchWorkstreamTool({ action: "open", title, baseBranch: "main", slices: [slice("a")], ...extra }, ctx.main);
    await open("Saved searches in the sidebar");
    const again = JSON.parse(await open("Add saved searches"));
    assert.equal(again.needsChoice, true);
    assert.deepEqual(again.choices.map(choice => choice.slug), ["saved-searches-in-the-sidebar"]);
    assert.equal(existsSync(join(ctx.main, ".git", "keel", "workstreams", "add-saved-searches")), false);
    assert.match(await open("Add saved searches", { separate: true }), /Add saved searches/);
    assert.match(await open("Export invoices"), /Export invoices/);
    assert.match(await open("修复登录"), /修复登录/);
    assert.match(await open("添加搜索"), /添加搜索/, "titles without Latin letters stay separate");
});

test("a test that also passes on the old code is flagged, a real one is not", t => {
    const ctx = repo(t);
    writeFileSync(join(ctx.main, "sum.mjs"), "export const sum = (a, b) => a - b;\n");
    commit(ctx, ctx.main);
    const command = ["node", "--test", "sum.test.mjs"];
    ctx.plan([slice("a", { files: ["sum.mjs", "sum.test.mjs"], verificationCmds: [command.join(" ")] })]);
    const { worktreePath: dir } = ctx.begin();
    writeFileSync(join(dir, "sum.mjs"), "export const sum = (a, b) => a + b;\n");
    const write = body => writeFileSync(join(dir, "sum.test.mjs"), `import assert from "node:assert/strict";\nimport test from "node:test";\nimport { sum } from "./sum.mjs";\ntest("sum", () => ${body});\n`);
    write("assert.equal(typeof sum, 'function')");
    assert.match(ctx.keel(dir, "check", "--", ...command).text, /also passes without your change/);
    assert.ok(ctx.done(dir, ...command).ok);
    assert.deepEqual(audit(ctx).weakChecks.map(entry => entry.sliceId), ["a"]);
    write("assert.equal(sum(2, 1), 3)");
    const done = ctx.done(dir, ...command);
    assert.ok(done.ok, done.text);
    assert.doesNotMatch(done.text, /also passes/);
    assert.equal(audit(ctx).weakChecks, undefined);
});

test("only recognised local test commands are ever run a second time", () => {
    for (const argv of [["npm", "test"], ["node", "--test"], ["python", "-m", "pytest"], ["dotnet", "test"]]) assert.ok(isLocalTest(argv), argv.join(" "));
    for (const argv of [["pwsh", "-File", "deploy.ps1"], ["node", "scripts/deploy.mjs"], ["npm", "run", "deploy"], ["dotnet", "publish"]]) assert.ok(!isLocalTest(argv), argv.join(" "));
});

test("a long job survives a restart and is collected, not started again", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { verificationCmds: [], prove: [item()] })]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    assert.match(ctx.keel(dir, "test", "reads-well", "--run", "job-42").text, /Start with/);
    ctx.keel(dir, "test", "reads-well");
    assert.ok(ctx.keel(dir, "test", "reads-well", "--run", "https://ci.example/job/42").ok);
    const [found] = JSON.parse(ctx.keel(ctx.main, "workitem", "resume", "demo").out).interrupted;
    assert.match(found.ticket, /Already started for test reads-well: https:\/\/ci\.example\/job\/42\. Collect the result/);
    assert.match(ctx.keel(dir, "test", "reads-well").text, /Collect its result instead of starting another/);
    assert.ok(report(ctx, dir).ok);
    edit(dir, "a", "new code\n");
    assert.doesNotMatch(ctx.keel(dir, "test", "reads-well").text, /job\/42/);
});

test("an answer only counts for the question it was asked", t => {
    const ctx = repo(t);
    const reported = { proof: "reported" };
    ctx.plan([slice("a", { verificationCmds: [], prove: [item()] })], reported);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    assert.match(ctx.done(dir).text, /not tested on the current files/, "trusting reported commands does not waive an agent test");
    ctx.keel(dir, "test", "reads-well");
    assert.ok(report(ctx, dir).ok);
    ctx.keel(ctx.main, "workitem", "set_strategy", "demo", "--json", JSON.stringify({ reason: "Reworded", slices: [slice("a", { verificationCmds: [], prove: [item({ what: "The text is in French" })] })] }));
    assert.match(ctx.done(dir).text, /in French\): not tested/);
});

test("a hand-edited merge must be tested again before the PR counts as merged", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { noPush: false })]);
    const { worktreePath: dir, branch } = ctx.begin();
    edit(dir, "a");
    commit(ctx, dir);
    assert.ok(ctx.done(dir, "node", "check.mjs", "a.txt").ok);
    const update = fields => ctx.keel(ctx.main, "workitem", "update_slice", "demo", "--json", JSON.stringify({ sliceId: "a", coordinator: true,
        expectedRevision: JSON.parse(ctx.keel(ctx.main, "workitem", "json", "demo").out).sliceRecords.a.revision, ...fields }));
    assert.ok(update({ state: "pr_open", prNumber: 1 }).ok);
    ctx.git(ctx.main, "merge", "-q", "--no-ff", "--no-commit", branch);
    edit(ctx.main, "a", "new, edited in the merge\n");
    commit(ctx, ctx.main);
    const landedSha = ctx.git(ctx.main, "rev-parse", "HEAD");
    assert.match(update({ state: "merged", landedSha }).text, /edited or undone while merging.*a\.txt/);
    ctx.git(dir, "merge", "-q", "--ff-only", landedSha);
    assert.ok(ctx.keel(dir, "check", "--", "node", "check.mjs", "a.txt").ok);
    const merged = update({ state: "merged", landedSha });
    assert.ok(merged.ok, merged.text);
    assert.equal(audit(ctx).status, "complete");
});

const openPr = (ctx, change) => {
    ctx.plan([slice("a", { noPush: false, files: ["a.txt", "b.txt"] })]);
    const { worktreePath: dir, branch } = ctx.begin();
    change(dir);
    assert.ok(ctx.done(dir, "node", "check.mjs", "a.txt").ok);
    const update = fields => ctx.keel(ctx.main, "workitem", "update_slice", "demo", "--json", JSON.stringify({ sliceId: "a", coordinator: true,
        expectedRevision: JSON.parse(ctx.keel(ctx.main, "workitem", "json", "demo").out).sliceRecords.a.revision, ...fields }));
    assert.ok(update({ state: "pr_open", prNumber: 1 }).ok);
    return { branch, land: () => update({ state: "merged", landedSha: ctx.git(ctx.main, "rev-parse", "HEAD") }) };
};

test("a PR undone, even in part, before it reaches the base branch does not count as merged", t => {
    for (const docs of [false, true]) {
        const ctx = repo(t);
        let feature;
        const { branch, land } = openPr(ctx, dir => {
            edit(dir, "a");
            commit(ctx, dir);
            feature = ctx.git(dir, "rev-parse", "HEAD");
            if (docs) { edit(dir, "b", "new docs\n"); commit(ctx, dir); }
        });
        ctx.git(ctx.main, "switch", "-qc", "integration");
        ctx.git(ctx.main, "merge", "-q", "--no-ff", "--no-edit", branch);
        ctx.git(ctx.main, "revert", "--no-edit", feature);
        ctx.git(ctx.main, "switch", "-q", "main");
        ctx.git(ctx.main, "merge", "-q", "--no-ff", "--no-edit", "integration");
        assert.match(land().text, /undone while merging.*a\.txt/);
    }
});

test("a clean squash counts as merged when nearby lines changed too, an edited one does not", t => {
    for (const edited of [false, true]) {
        const ctx = repo(t);
        edit(ctx.main, "a", "old\ncommon\nfooter\n");
        commit(ctx, ctx.main);
        const { branch, land } = openPr(ctx, dir => { edit(dir, "a", "new\ncommon\nfooter\n"); commit(ctx, dir); });
        edit(ctx.main, "a", "old\ncommon\nnew footer\n");
        commit(ctx, ctx.main);
        ctx.git(ctx.main, "merge", "-q", "--squash", branch);
        if (edited) edit(ctx.main, "a", "newer\ncommon\nnew footer\n");
        commit(ctx, ctx.main);
        const result = land();
        assert.equal(result.ok, !edited, result.text);
        if (!edited) assert.equal(audit(ctx).status, "complete");
    }
});

test("comparing with the old code never touches installed packages or runs other scripts", t => {
    const ctx = repo(t);
    writeFileSync(join(ctx.main, ".gitignore"), "node_modules/\n");
    writeFileSync(join(ctx.main, "a.test.mjs"), 'import { readFileSync, writeFileSync } from "node:fs";\nimport "dep";\nwriteFileSync("node_modules/cache.txt", readFileSync("a.txt"));\n');
    commit(ctx, ctx.main);
    ctx.plan([slice("a", { verificationCmds: ["node --test a.test.mjs"] })]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    mkdirSync(join(dir, "node_modules", "dep"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "dep", "package.json"), '{ "name": "dep", "main": "index.js" }');
    writeFileSync(join(dir, "node_modules", "dep", "index.js"), "");
    assert.match(ctx.keel(dir, "check", "--", "node", "--test", "a.test.mjs").text, /also passes without your change/);
    assert.equal(readFileSync(join(dir, "node_modules", "cache.txt"), "utf8"), "new\n");
    assert.ok(existsSync(join(dir, "node_modules", "dep", "index.js")));
    assert.ok(!isLocalTest(["node", "publish.mjs", "tests/manifest.json"]));
});

test("common secret shapes are removed, ordinary words are not", () => {
    for (const text of ['{"password":"hunter2x"}', "https://x.invalid/?access_token=hunter2x", "https://me:hunter2x@x.invalid", "Authorization: Bearer hunter2x", "api_key = 'hunter2x'"]) {
        assert.doesNotMatch(redact(text), /hunter2x/, text);
    }
    const plain = "Tokens expire after 5 minutes. The key idea: keep max_tokens: 20.";
    assert.equal(redact(plain), plain);
});

test("a merge without the finished files is not complete, and says what is missing", t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    const { worktreePath: dir, branch } = ctx.begin();
    edit(dir, "a", "broken\n");
    commit(ctx, dir);
    edit(dir, "a");
    assert.ok(ctx.done(dir, "node", "check.mjs", "a.txt").ok);
    assert.equal(audit(ctx).status, "complete", "finished but not committed yet is visible in git status");
    ctx.git(ctx.main, "merge", "-q", branch);
    assert.notEqual(audit(ctx).status, "complete");
    assert.match(ctx.keel(ctx.main, "workitem", "reconcile", "demo").text, /merged branch does not contain the finished version of: a\.txt/);
    ctx.git(dir, "update-index", "--skip-worktree", "a.txt");
    assert.match(ctx.done(dir, "node", "check.mjs", "a.txt").text, /Git may be ignoring/);
});

test("tickets that pass alone are tested together before the audit stops mentioning it", t => {
    const ctx = repo(t);
    ctx.plan([slice("a"), slice("b", { verificationCmds: ["node check.mjs b.txt"] })]);
    const [a, b] = [ctx.begin("--slice", "a"), ctx.begin("--slice", "b")];
    for (const [work, id] of [[a, "a"], [b, "b"]]) {
        edit(work.worktreePath, id);
        commit(ctx, work.worktreePath);
        assert.ok(ctx.done(work.worktreePath, "node", "check.mjs", `${id}.txt`).ok);
    }
    assert.deepEqual(audit(ctx).untestedTogether, ["a", "b"]);
    assert.match(ctx.keel(a.worktreePath, "verify", "demo").text, /does not contain: b\./);
    for (const work of [a, b]) ctx.git(ctx.main, "merge", "-q", "--no-edit", work.branch);
    const together = ctx.keel(ctx.main, "verify", "demo");
    assert.match(together.text, /2 checks pass together/);
    assert.equal(audit(ctx).untestedTogether, undefined);
    edit(ctx.main, "b", "broken together\n");
    commit(ctx, ctx.main);
    assert.match(ctx.keel(ctx.main, "verify", "demo").text, /fail on the combined work: node check\.mjs b\.txt/);
});

test("a worker that edits its own check, or files that move during a check, are noticed", t => {
    const ctx = repo(t);
    writeFileSync(join(ctx.main, "touch.mjs"), 'import { readFileSync, writeFileSync } from "node:fs";\nwriteFileSync("a.txt", readFileSync("a.txt"));\n');
    commit(ctx, ctx.main);
    ctx.plan([slice("a", { files: ["a.txt", "check.mjs"], verificationCmds: ["node check.mjs a.txt", "node touch.mjs"] })]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    writeFileSync(join(dir, "check.mjs"), "process.exit(0);\n");
    assert.ok(ctx.keel(dir, "check", "--", "node", "check.mjs", "a.txt").ok);
    assert.match(ctx.keel(dir, "check", "--", "node", "touch.mjs").text, /written while it ran/);
    assert.ok(ctx.done(dir, "node", "touch.mjs").ok, "a check that always rewrites files is accepted the second time");
    assert.deepEqual(audit(ctx).changedChecks.map(entry => entry.files), [["check.mjs"]]);
});

const plainWork = ctx => (action, fields) => ctx.keel(ctx.main, "workitem", action, "demo", "--json", JSON.stringify(fields));

test("a check started from a subfolder never runs a different program", t => {
    const ctx = repo(t);
    mkdirSync(join(ctx.main, "pkg"));
    writeFileSync(join(ctx.main, "pkg", "check.mjs"), "process.exit(1);\n");
    writeFileSync(join(ctx.main, "check.mjs"), "process.exit(0);\n");
    commit(ctx, ctx.main);
    ctx.plan([slice("a", { files: ["pkg/a.txt"], verificationCmds: ["node check.mjs"] })]);
    const { worktreePath: dir } = ctx.begin();
    writeFileSync(join(dir, "pkg", "a.txt"), "new\n");
    const nested = ctx.done(join(dir, "pkg"), "node", "check.mjs");
    assert.equal(nested.ok, false);
    assert.match(nested.text, /run from the top of the checkout/);
    assert.ok(ctx.done(dir, "node", "check.mjs").ok);
});

test("a saved job cannot answer a question that changed after it started", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { verificationCmds: [], prove: [item({ what: "Is it English?" })] })]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    ctx.keel(dir, "test", "reads-well");
    ctx.keel(dir, "test", "reads-well", "--run", "job-42");
    assert.ok(plainWork(ctx)("set_strategy", { reason: "Reworded", slices: [slice("a", { verificationCmds: [], prove: [item({ what: "Is it French?" })] })] }).ok);
    const [found] = JSON.parse(ctx.keel(ctx.main, "workitem", "resume", "demo").out).interrupted;
    assert.doesNotMatch(found.ticket, /job-42/);
    assert.match(report(ctx, dir).text, /Start with: test reads-well/);
    assert.doesNotMatch(ctx.keel(dir, "test", "reads-well").text, /job-42/);
});

test("a deployed test counts only for the commit that is delivered", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { noPush: false, verificationCmds: [], prove: [item({ deployed: true })] })]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    commit(ctx, dir);
    ctx.keel(dir, "test", "reads-well");
    const build = ctx.git(dir, "rev-parse", "HEAD");
    ctx.git(dir, "commit", "-q", "--allow-empty", "-m", "Another commit");
    assert.match(report(ctx, dir, { build }).text, /new commit/);
    ctx.keel(dir, "test", "reads-well");
    assert.ok(report(ctx, dir, { build: ctx.git(dir, "rev-parse", "HEAD") }).ok);
    ctx.git(dir, "commit", "-q", "--allow-empty", "-m", "One more");
    assert.match(ctx.done(dir).text, /tested build is not this commit/);
});

test("verify succeeds only for finished work that is all there, and keeps agent tests visible", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { verificationCmds: ["node --check check.mjs"] }), slice("b", { verificationCmds: [], prove: [item()] })]);
    const early = ctx.keel(ctx.main, "verify", "demo");
    assert.equal(early.ok, false);
    assert.match(early.text, /not finished: a, b/);
    const [a, b] = [ctx.begin("--slice", "a"), ctx.begin("--slice", "b")];
    edit(a.worktreePath, "a");
    commit(ctx, a.worktreePath);
    assert.ok(ctx.done(a.worktreePath, "node", "--check", "check.mjs").ok);
    edit(b.worktreePath, "b");
    commit(ctx, b.worktreePath);
    ctx.keel(b.worktreePath, "test", "reads-well");
    assert.ok(report(ctx, b.worktreePath).ok);
    assert.ok(ctx.done(b.worktreePath).ok);
    const absent = ctx.keel(ctx.main, "verify", "demo");
    assert.equal(absent.ok, false);
    assert.match(absent.text, /does not contain: a, b/);
    for (const work of [a, b]) ctx.git(ctx.main, "merge", "-q", "--no-edit", work.branch);
    const checked = ctx.keel(ctx.main, "verify", "demo");
    assert.ok(checked.ok, checked.text);
    assert.match(checked.text, /not repeated on the combined work: b: reads-well/);
    assert.deepEqual(audit(ctx).notRepeatedTogether, ["b: reads-well"]);
    assert.ok(ctx.keel(ctx.main, "verify", "demo", "--review", "Read the combined text again").ok);
    const result = audit(ctx);
    assert.equal(result.notRepeatedTogether, undefined);
    assert.equal(result.repeatedTogether, "Read the combined text again");
});

test("evidence that is only a link is labelled as not kept", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { verificationCmds: [], prove: [item()] })]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    ctx.keel(dir, "test", "reads-well");
    assert.ok(report(ctx, dir, { evidence: "https://missing.invalid/nothing" }).ok);
    assert.ok(ctx.done(dir).ok);
    assert.equal(audit(ctx).agentTested[0].linkOnly, true);
    assert.match(ctx.keel(ctx.main, "workitem", "audit", "demo", "--json", '{"format":"text"}').text, /only a link/);
});

test("package commands can name a package in a larger repository", () => {
    for (const argv of [["npm", "--prefix", "pkg", "test"], ["pnpm", "--filter", "web", "test"], ["yarn", "workspace", "web", "test"]]) assertCheckOnly(argv);
    for (const argv of [["npm", "--prefix", "test", "ci"], ["pnpm", "--filter", "test", "add", "x"], ["yarn", "workspace", "web", "add", "test"], ["npm", "exec", "test"]]) {
        assert.throws(() => assertCheckOnly(argv), undefined, argv.join(" "));
    }
});

function twoFinished(ctx, checks = id => [`node check.mjs ${id}.txt`]) {
    ctx.plan(["a", "b"].map(id => slice(id, { verificationCmds: checks(id) })));
    return ["a", "b"].map(id => {
        const work = ctx.begin("--slice", id);
        edit(work.worktreePath, id);
        commit(ctx, work.worktreePath);
        const done = ctx.done(work.worktreePath, ...checks(id)[0].split(" "));
        assert.ok(done.ok, done.text);
        return work;
    });
}

test("a failed combined run counts until a later one passes, and a changed plan needs a new one", t => {
    const ctx = repo(t);
    const flag = join(ctx.root, "status");
    writeFileSync(flag, "0");
    writeFileSync(join(ctx.main, "outside.mjs"), `import { readFileSync } from "node:fs";\nprocess.exitCode = Number(readFileSync(${JSON.stringify(flag)}, "utf8"));\n`);
    commit(ctx, ctx.main);
    for (const work of twoFinished(ctx, id => [`node outside.mjs ${id}`])) ctx.git(ctx.main, "merge", "-q", "--no-edit", work.branch);
    const verify = () => ctx.keel(ctx.main, "verify", "demo");
    assert.ok(verify().ok);
    assert.equal(audit(ctx).status, "complete");
    writeFileSync(flag, "1");
    assert.equal(verify().ok, false);
    assert.ok(audit(ctx).evidenceGaps.some(gap => gap.reason === "combined_check_failed"));
    assert.notEqual(audit(ctx).status, "complete");
    writeFileSync(flag, "0");
    assert.ok(verify().ok);
    assert.equal(audit(ctx).status, "complete");
});

test("a merge that dropped a ticket's work does not verify", t => {
    const ctx = repo(t);
    const [a, b] = twoFinished(ctx, id => [`node --check check.mjs ${id}`]);
    ctx.git(ctx.main, "merge", "-q", a.branch);
    ctx.git(ctx.main, "merge", "-q", "--no-edit", "-s", "ours", b.branch);
    const result = ctx.keel(ctx.main, "verify", "demo");
    assert.equal(result.ok, false);
    assert.match(result.text, /does not contain: b\./);
});

test("a new commit after done reopens a deployed test", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { verificationCmds: [], prove: [item({ deployed: true })] })]);
    const { worktreePath: dir, branch } = ctx.begin();
    edit(dir, "a");
    commit(ctx, dir);
    ctx.keel(dir, "test", "reads-well");
    assert.ok(report(ctx, dir, { build: ctx.git(dir, "rev-parse", "HEAD") }).ok);
    assert.ok(ctx.done(dir).ok);
    ctx.git(dir, "commit", "-q", "--allow-empty", "-m", "Later");
    assert.notEqual(audit(ctx).status, "complete");
    ctx.git(dir, "reset", "-q", "--hard", "HEAD~1");
    ctx.git(ctx.main, "merge", "-q", branch);
    ctx.git(ctx.main, "worktree", "remove", dir);
    ctx.git(ctx.main, "branch", "-D", branch);
    assert.equal(audit(ctx).status, "complete");
});

test("a job started by the worker does not become an independent one", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { verificationCmds: [], prove: [item()] })]);
    const { worktreePath: dir } = ctx.begin();
    edit(dir, "a");
    ctx.keel(dir, "test", "reads-well");
    ctx.keel(dir, "test", "reads-well", "--run", "job-42");
    assert.ok(plainWork(ctx)("set_strategy", { slices: [slice("a", { verificationCmds: [], prove: [item({ by: "independent" })] })] }).ok);
    assert.doesNotMatch(JSON.parse(ctx.keel(ctx.main, "workitem", "resume", "demo").out).interrupted[0].ticket, /job-42/);
    assert.match(report(ctx, dir, { tester: "the worker" }).text, /Start with: test reads-well/);
});

test("repeating verify keeps the combined review while nothing changed", t => {
    const ctx = repo(t);
    ctx.plan([slice("a"), slice("b", { verificationCmds: [], prove: [item()] })]);
    const [a, b] = [ctx.begin("--slice", "a"), ctx.begin("--slice", "b")];
    for (const [work, id] of [[a, "a"], [b, "b"]]) { edit(work.worktreePath, id); commit(ctx, work.worktreePath); }
    assert.ok(ctx.done(a.worktreePath, "node", "check.mjs", "a.txt").ok);
    ctx.keel(b.worktreePath, "test", "reads-well");
    assert.ok(report(ctx, b.worktreePath).ok);
    assert.ok(ctx.done(b.worktreePath).ok);
    for (const work of [a, b]) ctx.git(ctx.main, "merge", "-q", "--no-edit", work.branch);
    assert.ok(ctx.keel(ctx.main, "verify", "demo", "--review", "Read together").ok);
    assert.doesNotMatch(ctx.keel(ctx.main, "verify", "demo").text, /not repeated/);
    assert.equal(audit(ctx).repeatedTogether, "Read together");
    edit(ctx.main, "c", "something new\n");
    commit(ctx, ctx.main);
    assert.ok(ctx.keel(ctx.main, "verify", "demo").ok);
    assert.deepEqual(audit(ctx).notRepeatedTogether, ["b: reads-well"]);
});

test("a ticket that improves its parent's file does not reopen the parent when merged", t => {
    const ctx = repo(t);
    ctx.plan([slice("a"), slice("b", { files: ["a.txt", "b.txt"], dependsOn: ["a"], verificationCmds: ["node check.mjs a.txt b.txt"] })]);
    const a = ctx.begin();
    edit(a.worktreePath, "a");
    commit(ctx, a.worktreePath);
    assert.ok(ctx.done(a.worktreePath, "node", "check.mjs", "a.txt").ok);
    const b = ctx.begin();
    edit(b.worktreePath, "a", "new and improved\n");
    edit(b.worktreePath, "b");
    commit(ctx, b.worktreePath);
    assert.ok(ctx.done(b.worktreePath, "node", "check.mjs", "a.txt", "b.txt").ok);
    ctx.git(ctx.main, "merge", "-q", "--no-ff", "--no-edit", b.branch);
    assert.equal(audit(ctx).status, "complete", JSON.stringify(audit(ctx).evidenceGaps));
});

const resolveWith = (ctx, side, file, message = "resolve") => {
    ctx.git(ctx.main, "checkout", `--${side}`, file);
    ctx.git(ctx.main, "add", file);
    ctx.git(ctx.main, "commit", "-qm", message);
};

test("work lost in a later merge is noticed, even after a clean first one", t => {
    const ctx = repo(t);
    const [a, b] = twoFinished(ctx);
    ctx.git(ctx.main, "switch", "-qc", "integration");
    for (const work of [a, b]) ctx.git(ctx.main, "merge", "-q", "--no-ff", "--no-edit", work.branch);
    ctx.git(ctx.main, "switch", "-q", "main");
    edit(ctx.main, "b", "new unrelated hotfix\n");
    commit(ctx, ctx.main);
    assert.throws(() => ctx.git(ctx.main, "merge", "-q", "--no-ff", "--no-edit", "integration"));
    resolveWith(ctx, "ours", "b.txt");
    const result = ctx.keel(ctx.main, "verify", "demo");
    assert.equal(result.ok, false);
    assert.match(result.text, /\bb\b/);
    assert.notEqual(audit(ctx).status, "complete");
});

test("work dropped in a merge and then restored is finished again", t => {
    const ctx = repo(t);
    const [a, b] = twoFinished(ctx);
    ctx.git(ctx.main, "merge", "-q", "--no-edit", a.branch);
    ctx.git(ctx.main, "merge", "-q", "--no-edit", "-s", "ours", b.branch);
    assert.notEqual(audit(ctx).status, "complete");
    ctx.git(ctx.main, "restore", `--source=${b.branch}`, "b.txt");
    commit(ctx, ctx.main);
    const result = ctx.keel(ctx.main, "verify", "demo");
    assert.ok(result.ok, result.text);
    assert.equal(audit(ctx).status, "complete");
});

test("squashed work stays finished and tested together after cleanup and unrelated commits", t => {
    const ctx = repo(t);
    const works = twoFinished(ctx);
    for (const work of works) { ctx.git(ctx.main, "merge", "-q", "--squash", work.branch); ctx.git(ctx.main, "commit", "-qm", "squash"); }
    const result = ctx.keel(ctx.main, "verify", "demo");
    assert.ok(result.ok, result.text);
    for (const work of works) { ctx.git(ctx.main, "worktree", "remove", work.worktreePath); ctx.git(ctx.main, "branch", "-D", work.branch); }
    ctx.git(ctx.main, "commit", "-q", "--allow-empty", "-m", "unrelated");
    assert.equal(audit(ctx).status, "complete", JSON.stringify(audit(ctx).evidenceGaps));
    assert.ok(!audit(ctx).untestedTogether?.length);
});

test("a squash may leave out a file that a later ticket removed", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { files: ["temp.txt"], verificationCmds: ["node --check check.mjs"] }), slice("b", { files: ["temp.txt", "b.txt"], dependsOn: ["a"] })]);
    const a = ctx.begin();
    writeFileSync(join(a.worktreePath, "temp.txt"), "temporary\n");
    commit(ctx, a.worktreePath);
    assert.ok(ctx.done(a.worktreePath, "node", "--check", "check.mjs").ok);
    const b = ctx.begin();
    rmSync(join(b.worktreePath, "temp.txt"));
    edit(b.worktreePath, "b");
    commit(ctx, b.worktreePath);
    assert.ok(ctx.done(b.worktreePath, "node", "check.mjs", "b.txt").ok);
    ctx.git(ctx.main, "merge", "-q", "--squash", b.branch);
    ctx.git(ctx.main, "commit", "-qm", "squash");
    for (const work of [b, a]) { ctx.git(ctx.main, "worktree", "remove", work.worktreePath); ctx.git(ctx.main, "branch", "-D", work.branch); }
    assert.equal(audit(ctx).status, "complete", JSON.stringify(audit(ctx).evidenceGaps));
});

test("verify checks every ticket, not only the last in a chain", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { verificationCmds: ["node --check check.mjs"] }), slice("b", { dependsOn: ["a"], verificationCmds: ["node --check check.mjs"] })]);
    let work;
    for (const id of ["a", "b"]) {
        work = ctx.begin();
        edit(work.worktreePath, id);
        commit(ctx, work.worktreePath);
        assert.ok(ctx.done(work.worktreePath, "node", "--check", "check.mjs").ok);
    }
    ctx.git(ctx.main, "merge", "-q", "--no-ff", "--no-commit", work.branch);
    ctx.git(ctx.main, "restore", "--source=HEAD", "--staged", "--worktree", "a.txt");
    ctx.git(ctx.main, "commit", "-qm", "resolve");
    const result = ctx.keel(ctx.main, "verify", "demo");
    assert.equal(result.ok, false);
    assert.match(result.text, /\ba\b/);
});

test("ordinary ways of combining and moving on keep finished work complete", t => {
    for (const combine of ["integration branch", "squashed", "squashed and cleaned up", "squashed, cleaned up and later work", "later work on the same file"]) {
        const ctx = repo(t);
        ctx.plan([slice("a"), slice("b", { files: ["a.txt", "b.txt"], dependsOn: ["a"], verificationCmds: ["node check.mjs a.txt b.txt"] })]);
        const a = ctx.begin();
        edit(a.worktreePath, "a");
        commit(ctx, a.worktreePath);
        assert.ok(ctx.done(a.worktreePath, "node", "check.mjs", "a.txt").ok);
        const b = ctx.begin();
        edit(b.worktreePath, "a", "new and improved\n");
        edit(b.worktreePath, "b");
        commit(ctx, b.worktreePath);
        assert.ok(ctx.done(b.worktreePath, "node", "check.mjs", "a.txt", "b.txt").ok);
        if (combine.startsWith("squashed")) {
            ctx.git(ctx.main, "merge", "-q", "--squash", b.branch);
            ctx.git(ctx.main, "commit", "-qm", "squashed");
            if (combine !== "squashed") for (const work of [b, a]) { ctx.git(ctx.main, "worktree", "remove", work.worktreePath); ctx.git(ctx.main, "branch", "-D", work.branch); }
        } else {
            ctx.git(ctx.main, "switch", "-qc", "integration");
            ctx.git(ctx.main, "merge", "-q", "--no-ff", "--no-edit", b.branch);
            ctx.git(ctx.main, "switch", "-q", "main");
            ctx.git(ctx.main, "merge", "-q", "--no-ff", "--no-edit", "integration");
        }
        if (combine.includes("later work")) {
            ctx.git(ctx.main, "switch", "-qc", "next-feature");
            edit(ctx.main, "a", "new again, months later\n");
            commit(ctx, ctx.main);
            ctx.git(ctx.main, "switch", "-q", "main");
            ctx.git(ctx.main, "merge", "-q", "--no-ff", "--no-edit", "next-feature");
        }
        assert.equal(audit(ctx).status, "complete", `${combine}: ${JSON.stringify(audit(ctx).evidenceGaps)}`);
        const together = ctx.keel(ctx.main, "verify", "demo");
        assert.ok(together.ok, `${combine}: ${together.text}`);
    }
});

// Older versions saved only a digest of the checkout, so nothing else identifies the finished files.
function finishedByOlderKeel(ctx, work, id) {
    const path = join(ctx.main, ".git", "keel", "workstreams", "demo", "slices", `${id}.json`);
    const record = JSON.parse(readFileSync(path, "utf8"));
    const { attemptId, baseSha, digest, noPush, outcome, review, checks, evidencePath, evidenceDigest } = record.localCompletion;
    record.localCompletion = { status: "stale", attemptId, baseSha, digest, noPush, outcome, review, checks, evidencePath, evidenceDigest };
    delete record.runs;
    writeFileSync(path, JSON.stringify(record));
    ctx.git(ctx.main, "worktree", "remove", "--force", work.worktreePath);
    ctx.git(ctx.main, "branch", "-D", work.branch);
}

test("verify renews work an older Keel finished once its checkout is gone, and only when it is on the base branch", t => {
    const ctx = repo(t);
    const [a, b] = twoFinished(ctx);
    finishedByOlderKeel(ctx, a, "a");
    finishedByOlderKeel(ctx, b, "b");
    const verify = (...args) => ctx.keel(ctx.main, "verify", "demo", ...args);
    assert.match(audit(ctx).nextSteps.map(item => item.next).join(), /checkout is gone.*verify demo --review/);
    assert.match(verify().text, /run verify again with --review/);

    edit(ctx.main, "a");
    commit(ctx, ctx.main);
    assert.match(verify("--review", "Looked").text, /These fail on main: node check\.mjs b\.txt/);
    assert.notEqual(audit(ctx).status, "complete");

    ctx.git(ctx.main, "switch", "-qc", "elsewhere", "HEAD~1");
    assert.match(verify("--review", "Looked").text, /latest commit of main/);
    ctx.git(ctx.main, "switch", "-q", "main");

    edit(ctx.main, "b");
    commit(ctx, ctx.main);
    const result = verify("--review", "Both files say new");
    assert.ok(result.ok, result.text);
    assert.match(result.text, /Rechecked on main: a, b/);
    ctx.git(ctx.main, "commit", "-q", "--allow-empty", "-m", "later");
    assert.equal(audit(ctx).status, "complete", JSON.stringify(audit(ctx).evidenceGaps));
    assert.deepEqual(audit(ctx).recheckedLater.map(item => [item.sliceId, item.saw]), [["a", "Both files say new"], ["b", "Both files say new"]]);
});

const renewed = (ctx, extra) => {
    ctx.plan([slice("a", extra)]);
    const a = ctx.begin();
    edit(a.worktreePath, "a");
    commit(ctx, a.worktreePath);
    assert.ok(ctx.done(a.worktreePath, "node", "check.mjs", "a.txt").ok);
    ctx.git(ctx.main, "merge", "-q", a.branch);
    finishedByOlderKeel(ctx, a, "a");
    const result = ctx.keel(ctx.main, "verify", "demo", "--review", "a is new");
    assert.ok(result.ok, result.text);
};

test("a recheck away from the tip of the base branch is refused and saves nothing", t => {
    const ctx = repo(t);
    ctx.plan([slice("a")]);
    const a = ctx.begin();
    edit(a.worktreePath, "a");
    commit(ctx, a.worktreePath);
    assert.ok(ctx.done(a.worktreePath, "node", "check.mjs", "a.txt").ok);
    finishedByOlderKeel(ctx, a, "a");
    ctx.git(ctx.main, "switch", "-qc", "integration");
    edit(ctx.main, "a");
    commit(ctx, ctx.main);
    assert.match(ctx.keel(ctx.main, "verify", "demo", "--review", "a is new").text, /latest commit of main/);
    ctx.git(ctx.main, "switch", "-q", "main");
    ctx.git(ctx.main, "merge", "-q", "--no-ff", "-s", "ours", "--no-edit", "integration");
    assert.notEqual(audit(ctx).status, "complete");
});

test("a renewed ticket follows a changed plan, and can be checked again", t => {
    const ctx = repo(t);
    renewed(ctx, { verificationCmds: [] });
    const replan = (...verificationCmds) => ctx.keel(ctx.main, "workitem", "set_strategy", "demo", "--json", JSON.stringify({ reason: "More checks", slices: [slice("a", { verificationCmds })] }));
    assert.equal(audit(ctx).status, "complete");
    replan("node check.mjs b.txt");
    assert.notEqual(audit(ctx).status, "complete");
    assert.match(ctx.keel(ctx.main, "verify", "demo", "--review", "a is new").text, /These fail on main/);
    replan("node check.mjs a.txt", "node --check check.mjs");
    const result = ctx.keel(ctx.main, "verify", "demo", "--review", "a is still new");
    assert.ok(result.ok, result.text);
    assert.equal(audit(ctx).status, "complete");
});

test("reviewing a renewed ticket does not vouch for another ticket's agent test", t => {
    const ctx = repo(t);
    ctx.plan([slice("a"), slice("b", { verificationCmds: [], prove: [item()] })]);
    const a = ctx.begin(), b = ctx.begin();
    for (const [work, id] of [[a, "a"], [b, "b"]]) { edit(work.worktreePath, id); commit(ctx, work.worktreePath); }
    assert.ok(ctx.done(a.worktreePath, "node", "check.mjs", "a.txt").ok);
    ctx.keel(b.worktreePath, "test", "reads-well");
    assert.ok(report(ctx, b.worktreePath).ok);
    assert.ok(ctx.done(b.worktreePath).ok);
    for (const work of [a, b]) ctx.git(ctx.main, "merge", "-q", "--no-edit", work.branch);
    finishedByOlderKeel(ctx, a, "a");
    const result = ctx.keel(ctx.main, "verify", "demo", "--review", "Checked a.txt only");
    assert.ok(result.ok, result.text);
    assert.match(result.text, /not repeated on the combined work: b: reads-well/);
    assert.deepEqual(audit(ctx).notRepeatedTogether, ["b: reads-well"]);
    assert.ok(ctx.keel(ctx.main, "verify", "demo", "--review", "Read b again").ok);
    assert.equal(audit(ctx).repeatedTogether, "Read b again");
});

test("a check that passes anyway cannot renew older work that never reached the base branch", t => {
    const ctx = repo(t);
    ctx.plan([slice("a", { verificationCmds: ["node --check check.mjs"] })]);
    const a = ctx.begin();
    edit(a.worktreePath, "a");
    commit(ctx, a.worktreePath);
    assert.ok(ctx.done(a.worktreePath, "node", "--check", "check.mjs").ok);
    finishedByOlderKeel(ctx, a, "a");
    const result = ctx.keel(ctx.main, "verify", "demo", "--review", "Looked");
    assert.equal(result.ok, false);
    assert.match(result.text, /a: none of its files changed/);
    assert.notEqual(audit(ctx).status, "complete");
});
