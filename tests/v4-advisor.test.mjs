import assert from "node:assert/strict";
import test from "node:test";
import { adviseSkills } from "../extensions/keel/lib/advisor.mjs";
import { formatAdvisorReport, formatDoctorReport } from "../extensions/keel/lib/format.mjs";

function inventory(...ids) {
    return {
        plugins: ["pstack", "mattpocock-skills"].map(name => ({ name, installed: true, enabled: true, version: "1" })),
        skills: ids.map(id => ({ id, enabled: true, userOnly: false })),
        warnings: [],
    };
}

const regression = "pstack:tdd";
const feature = "mattpocock-skills:tdd";

test("doctor distinguishes unavailable discovery from known missing and disabled plugins", () => {
    const text = formatDoctorReport({
        copilotHome: "$COPILOT_HOME",
        ghAvailable: true,
        plugins: [
            { name: "pstack", installed: null, enabled: null },
            { name: "mattpocock-skills", installed: true, enabled: null },
            { name: "absent", installed: false, enabled: false },
            { name: "off", installed: true, enabled: false, version: "1" },
        ],
        warnings: ["Discovery unavailable"],
        pstackSheet: { exists: null, sessionHook: null, advice: "Check discovery." },
    });
    assert.match(text, /pstack +unknown/);
    assert.match(text, /mattpocock-skills +unknown/);
    assert.match(text, /absent +NOT INSTALLED/);
    assert.match(text, /off +disabled \(v1\)/);
    assert.match(text, /Discovery unavailable/);
    assert.match(text, /model sheet: unknown/);
});

test("one TDD method per ticket, selected by intent rather than inventory order", () => {
    for (const [description, preferred, fallback] of [
        ["Fix regression", regression, feature],
        ["Add invoice exports", feature, regression],
    ]) {
        const options = { description, stage: "ticket" };
        const both = adviseSkills({ ...options, inventory: inventory(fallback, preferred, preferred) });
        assert.deepEqual(both.ticketPhase.map(item => item.skill), [preferred]);
        const only = adviseSkills({ ...options, inventory: inventory(fallback) });
        assert.deepEqual(only.ticketPhase.map(item => item.skill), [fallback]);
        assert.match(formatAdvisorReport(only), /fallback/i);
    }
});

test("skill and plugin eligibility apply to every phase and heavy gate", () => {
    const input = inventory(regression, feature, "pstack:how", "pstack:thermos", "pstack:interrogate");
    input.skills[1].userOnly = true;
    input.skills[2].enabled = false;
    input.skills[3].userOnly = true;
    input.skills[4].enabled = false;
    input.warnings.push("Incomplete inventory");
    const options = { description: "Add retry queue", inventory: input };
    const report = adviseSkills(options);
    assert.deepEqual(report.specPhase, []);
    assert.deepEqual(report.ticketPhase.map(item => item.skill), [regression]);
    assert.deepEqual(report.optInHeavyGates, []);
    const text = formatAdvisorReport(report);
    assert.match(text, /user-only/i);
    assert.match(text, /disabled/i);
    assert.match(text, /Incomplete inventory/);
    for (const plugin of [{ installed: false }, { enabled: false }, null]) {
        const snapshot = inventory(regression);
        if (plugin) Object.assign(snapshot.plugins[0], plugin);
        else snapshot.plugins.shift();
        assert.deepEqual(adviseSkills({ ...options, inventory: snapshot }).ticketPhase, []);
    }
});

test("Keel guidance and required gates survive missing or overridden companions", () => {
    const options = { signals: ["ambiguous-product", "concurrency"], profile: "full" };
    for (const report of [
        adviseSkills({ ...options, inventory: { plugins: [], skills: [], warnings: [] } }),
        adviseSkills({ ...options, inventory: inventory(feature, "pstack:thermos"), capabilities: { companionSkills: false } }),
    ]) {
        assert.deepEqual(report.gates, adviseSkills(options).gates);
        assert.deepEqual([...report.specPhase, ...report.ticketPhase, ...report.optInHeavyGates], []);
        assert.match(formatAdvisorReport(report), /\/keel-grill auto/);
    }
});

test("a typo stays direct even when it mentions a UI or bug keyword", () => {
    const report = adviseSkills({ description: "Fix typo in button label", inventory: inventory(regression, "pstack:how") });
    assert.equal(report.suggestedStrategy, "single-surgical");
    assert.deepEqual([...report.specPhase, ...report.ticketPhase, ...report.optInHeavyGates], []);
    assert.match(formatAdvisorReport(report), /direct/i);
});

test("a one-line crash fix still needs a regression test when only cleanup is installed", () => {
    const report = adviseSkills({
        description: "Fix crash on button click with a one-line change",
        inventory: inventory("pstack:deslop"),
    });
    assert.equal(report.direct, false);
    assert.match(formatAdvisorReport(report), /add a regression test/i);
});

test("optional reviews show costs without entering the worker skill list", () => {
    const options = { description: "Fix retry race", inventory: inventory("pstack:thermos", regression) };
    const report = adviseSkills(options);
    assert.deepEqual(report.ticketPhase.map(item => item.skill), [regression]);
    assert.deepEqual(report.optInHeavyGates.map(item => item.skill), ["pstack:thermos"]);
    assert.match(formatAdvisorReport(report), /cost:.*review/i);
    assert.deepEqual(adviseSkills({ ...options, stage: "spec" }).optInHeavyGates, []);
    assert.deepEqual(adviseSkills({ ...options, profile: "explore" }).ticketPhase, []);
});
