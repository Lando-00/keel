import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { claimSlice, getWorkstream, openWorkstream, recordQuestion, recordWorkerEvidence, setPrStrategy } from "../extensions/keel/lib/store.mjs";
import { runWorkflowCommand } from "../extensions/keel/lib/workflow-commands.mjs";
import { dispatchAdviseTool } from "../extensions/keel/lib/tools.mjs";

const inventory = { plugins: [{ name: "pstack", installed: false }], skills: [], warnings: [] };

function gitInit(cwd) {
    const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
    git("init", "-b", "release");
    git("-c", "user.email=test@example.com", "-c", "user.name=Keel", "commit", "--allow-empty", "-m", "start");
}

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
    return { cwd, messages, logs, run: (name, args) => runWorkflowCommand(session, name, args, cwd, { discover: async () => inventory }) };
}

test("help lists every command and checks setup without a model turn", async t => {
    const { run, logs, messages } = fixture(t);
    await run("help", "--print");
    for (const name of ["", "-resume", "-status", "-grill", "-help"]) {
        assert.match(logs[0], new RegExp(`^/keel${name} .*\\n  Example: /keel${name} `, "m"));
    }
    assert.match(logs[0], /pstack: missing\n.*\ncopilot plugin install pstack/);
    assert.match(logs[0], /profile standard, workers adaptive, teaching off/);
    assert.equal(messages.length, 0);
    await run("help");
    assert.ok(messages[0].includes(logs[0]));
    assert.match(messages[0], /explicit user selection and approval before installing or enabling anything, even in Autopilot/);
    await assert.rejects(run("help", "install pstack"), /Usage: \/keel-help/);
});

test("help still works when the saved defaults are damaged", async t => {
    const { run, logs } = fixture(t);
    const dir = join(process.env.COPILOT_HOME, "keel");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "defaults.json"), "{");
    await run("help", "--print");
    assert.match(logs[0], /\/keel <goal>[\s\S]*could not be read/);
});

test("grill answers what it can by default and interviews only when asked", async t => {
    const { run, messages } = fixture(t);
    const send = async args => { await run("grill", args); return messages.at(-1); };
    const plain = await send("Add saved searches");
    assert.match(plain, /keel:grill-docs.*Use auto mode.*Do not implement\.\nIdea: Add saved searches$/);
    const auto = await send("auto Add saved searches");
    assert.match(auto, /Use auto mode.*\nIdea: auto Add saved searches$/);
    const interview = await send("interview Add saved searches");
    assert.match(interview, /one focused question at a time.*Do not implement\.\nIdea: Add saved searches$/);
    assert.doesNotMatch(interview, /auto mode/);
    assert.match(await send("interviews need a calendar"), /Use auto mode.*\nIdea: interviews need a calendar$/);
    for (const empty of ["", "auto", "interview"]) assert.match(await send(empty), /\nIdea: Take it from this chat/);
});

test("status shows the active goal, finds others by name and lists choices when unsure", async t => {
    const { run, cwd, logs, messages } = fixture(t);
    gitInit(cwd);
    for (const args of ["", "invoices"]) {
        await run("status", args);
        assert.match(logs.at(-1), /^Nothing is saved.*\/keel <goal>/);
    }
    const { slug } = await openWorkstream({ cwd, title: "Invoice export", baseBranch: "release" });
    await setPrStrategy({ cwd, slug, strategy: "tracer-slices", rationale: "small steps", slices: [
        { sliceId: "one", title: "Write file", files: ["one.js"], newProject: true },
        { sliceId: "two", title: "Add button", files: ["two.js"], dependsOn: ["one"], newProject: true },
    ] });
    await recordQuestion({ cwd, slug, kind: "product", question: "CSV or PDF?" });
    await openWorkstream({ cwd, title: "Invoice search", baseBranch: "release" });

    await run("status");
    assert.match(logs.at(-1), /^Invoice search \(invoice-search\)\nStill planning[\s\S]*Nothing is waiting on you/);
    await run("status", "the export feature");
    assert.match(logs.at(-1), /^Invoice export \(invoice-export\)\n0 of 2 tickets done/);
    assert.match(logs.at(-1), /Waiting on you:\n  - CSV or PDF\?\nReady to start:\n  - one: Write file\nNot ready yet:\n  - two: Add button\. Waiting for one\./);
    for (const unsure of ["invoice", "dark mode"]) {
        await run("status", unsure);
        assert.match(logs.at(-1), /No single goal matches/);
        assert.match(logs.at(-1), /\/keel-status invoice-export   Invoice export \(0\/2 tickets done/);
        assert.match(logs.at(-1), /\/keel-status invoice-search   Invoice search/);
    }
    assert.equal((await getWorkstream({ cwd })).slug, "invoice-search");
    assert.equal(messages.length, 0);
});

test("status separates running, parked and finished tickets", async t => {
    const { run, cwd, logs } = fixture(t);
    gitInit(cwd);
    const { slug } = await openWorkstream({ cwd, title: "Billing", baseBranch: "release" });
    await setPrStrategy({ cwd, slug, strategy: "tracer-slices", rationale: "small steps", slices: ["one", "two"].map(id => (
        { sliceId: id, title: `Part ${id}`, files: [`${id}.js`], newProject: true, noPush: true })) });
    const claim = await claimSlice({ cwd, slug, sliceId: "one", attemptId: "try-1", expectedRevision: 0 });
    assert.equal(claim.acquired, true);
    await recordWorkerEvidence({ cwd, slug, action: "park", sliceId: "two", expectedRevision: 0, reason: "No price yet",
        owner: "user", condition: { type: "human", value: "Choose a price" } });
    await run("status");
    assert.match(logs.at(-1), /Running:\n  - one: Part one\nWaiting on you:\n  - two: Part two\. No price yet\. Needs: Choose a price/);
});

test("help saves only valid explicit defaults, for new workstreams only", async t => {
    const { run, cwd, messages, logs } = fixture(t);
    const original = await openWorkstream({ cwd, title: "Existing" });
    for (const args of ["defaults standard 0 on", "defaults wrong 2 off", "defaults learn 1 off"]) {
        await assert.rejects(run("help", args));
    }
    assert.equal(existsSync(join(process.env.COPILOT_HOME, "keel", "defaults.json")), false);
    await run("help", "defaults full 3 on");
    assert.match(logs[0], /^Saved\. Defaults for new work: profile full, workers 3, teaching on/);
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
    const { slug } = await openWorkstream({ cwd, title: "Button label" });
    assert.ok(JSON.parse(await dispatchAdviseTool({ slug }, cwd)).gates.includes("claim"));
});

test("resume reconciles the named workstream without switching selection or claiming work", async t => {
    const { run, cwd, messages } = fixture(t);
    gitInit(cwd);
    await run("resume", "unknown");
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
