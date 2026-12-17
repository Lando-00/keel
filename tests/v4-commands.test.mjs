import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { getWorkstream, openWorkstream, setPrStrategy } from "../extensions/keel/lib/store.mjs";
import { runWorkflowCommand } from "../extensions/keel/lib/workflow-commands.mjs";
import { dispatchAdviseTool, runAdviseCommand } from "../extensions/keel/lib/tools.mjs";

function fixture(t) {
    const cwd = mkdtempSync(join(tmpdir(), "keel-commands-"));
    const old = process.env.COPILOT_HOME;
    process.env.COPILOT_HOME = join(cwd, "home");
    t.after(() => {
        if (old === undefined) delete process.env.COPILOT_HOME;
        else process.env.COPILOT_HOME = old;
        rmSync(cwd, { recursive: true, force: true });
    });
    const messages = [];
    const logs = [];
    const session = { send: ({ prompt }) => messages.push(prompt), log: text => logs.push(text) };
    return { cwd, messages, logs, run: (name, args) => runWorkflowCommand(session, name, args, cwd) };
}

test("help is available offline and shortcuts select Keel rather than another plugin", async t => {
    const { run, logs, messages } = fixture(t);
    await run("help", "--print");
    for (const name of ["setup", "advice", "teach", "grill", "resume", "carve", "wt", "workstream"]) {
        assert.ok(logs[0].includes(`/keel-${name}`));
    }
    assert.equal(messages.length, 0);
    await run("grill", "auto Add saved searches");
    await run("carve", "spike/search");
    assert.match(messages[0], /keel:grill-docs.*\nArguments: auto Add saved searches/);
    assert.match(messages[1], /keel:carve.*\nArguments: spike\/search/);
});

test("setup saves only valid explicit defaults, for new workstreams only", async t => {
    const { run, cwd, messages } = fixture(t);
    const original = await openWorkstream({ cwd, title: "Existing" });
    for (const args of ["defaults standard 0 on", "defaults wrong 2 off", "defaults learn 1 off"]) {
        await assert.rejects(run("setup", args));
    }
    assert.equal(existsSync(join(process.env.COPILOT_HOME, "keel", "defaults.json")), false);
    await run("setup", "defaults full 3 on");
    const { strategy } = await openWorkstream({ cwd, title: "Fresh" });
    assert.equal(strategy.profile, "full");
    assert.equal(strategy.maxConcurrentWorkers, 3);
    assert.equal(strategy.learn, true);
    assert.deepEqual((await getWorkstream({ cwd, slug: original.slug })).strategy, original.strategy);
    assert.equal(messages.length, 0);
});

test("standalone typo advice avoids orchestration but an existing ticket keeps its checks", async t => {
    const { cwd } = fixture(t);
    const args = { description: "Fix typo in button label", format: "text" };
    const direct = await dispatchAdviseTool(args, cwd);
    assert.match(direct, /directly/);
    assert.doesNotMatch(direct, /Gates:|PR strategy|claim/);
    const prompts = [];
    await runAdviseCommand({ log() {}, send: ({ prompt }) => prompts.push(prompt) }, args.description, cwd);
    assert.match(prompts[0], /Fix typo in button label/);
    const { slug } = await openWorkstream({ cwd, title: "Button label" });
    assert.match(await dispatchAdviseTool({ ...args, slug }, cwd), /Gates:.*claim/);
});

test("resume reconciles the named workstream without switching selection or claiming work", async t => {
    const { run, cwd, messages } = fixture(t);
    const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
    git("init", "-b", "release");
    git("-c", "user.email=test@example.com", "-c", "user.name=Keel", "commit", "--allow-empty", "-m", "start");
    await assert.rejects(run("resume", "unknown"), /Select a workstream/);
    assert.equal(messages.length, 0);
    const first = await openWorkstream({ cwd, title: "First", baseBranch: "release" });
    const second = await openWorkstream({ cwd, title: "Second", baseBranch: "release" });
    await run("resume", first.slug);
    assert.match(messages[0], /"workstream":"first"/);
    assert.equal((await getWorkstream({ cwd })).slug, second.slug);
    assert.deepEqual(await getWorkstream({ cwd, slug: first.slug }), first);
});

test("explicit ticket recommendations cannot bypass provider eligibility", async t => {
    const { cwd } = fixture(t);
    await openWorkstream({ cwd, title: "Invoice" });
    const inventory = {
        plugins: [{ name: "pstack", installed: true, enabled: true }],
        skills: [
            { id: "pstack:how", enabled: true, userOnly: false },
            { id: "pstack:manual", enabled: true, userOnly: true },
        ],
        warnings: [],
    };
    const plan = recommendedSkills => setPrStrategy({
        cwd, inventory, strategy: "single-surgical", rationale: "one file",
        slices: [{ sliceId: "one", title: "Export", files: ["export.js"], recommendedSkills }],
    });
    await assert.rejects(plan(["pstack:manual"]), /user-only/);
    await assert.rejects(plan(["pstack:missing"]), /missing/);
    const ws = await plan(["how", "pstack:how"]);
    assert.deepEqual(ws.strategy.slices[0].recommendedSkills, ["pstack:how"]);
});
