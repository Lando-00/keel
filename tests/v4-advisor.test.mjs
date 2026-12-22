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

const preferred = "pstack:diagnosing-bugs";
const fallback = "mattpocock-skills:diagnosing-bugs";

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

const ids = phase => phase.map(item => item.skill);

test("one method per risk, taken from whichever provider is available", () => {
    const options = { signals: ["bug"], stage: "ticket" };
    assert.deepEqual(ids(adviseSkills({ ...options, inventory: inventory(fallback, preferred) }).ticketPhase), [preferred]);
    assert.deepEqual(ids(adviseSkills({ ...options, inventory: inventory(fallback) }).ticketPhase), [fallback]);
});

test("unavailable, disabled and user-only skills are explained, never recommended", () => {
    const input = inventory(preferred, "pstack:thermos");
    input.skills[0].userOnly = true;
    input.skills[1].enabled = false;
    input.warnings.push("Incomplete inventory");
    const report = adviseSkills({ signals: ["bug", "security-or-auth"], inventory: input });
    assert.deepEqual([...report.specPhase, ...report.ticketPhase, ...report.optInHeavyGates], []);
    assert.match(formatAdvisorReport(report), /user-only[\s\S]*Incomplete inventory/);
    for (const plugin of [{ installed: false }, { enabled: false }, null]) {
        const snapshot = inventory(preferred);
        if (plugin) Object.assign(snapshot.plugins[0], plugin);
        else snapshot.plugins.shift();
        assert.deepEqual(adviseSkills({ signals: ["bug"], inventory: snapshot }).ticketPhase, []);
    }
});

test("required gates survive missing companions and open product choices stay visible", () => {
    const options = { signals: ["ambiguous-product", "concurrency"], profile: "full" };
    for (const report of [
        adviseSkills({ ...options, inventory: { plugins: [], skills: [], warnings: [] } }),
        adviseSkills({ ...options, capabilities: { companionSkills: false } }),
    ]) {
        assert.deepEqual(report.gates, adviseSkills(options).gates);
        assert.deepEqual([...report.specPhase, ...report.ticketPhase, ...report.optInHeavyGates], []);
        assert.match(formatAdvisorReport(report), /product choice with the user/);
    }
});

test("costly reviews stay optional and show their cost", () => {
    const options = { signals: ["bug", "concurrency"], inventory: inventory("pstack:thermos", preferred) };
    const report = adviseSkills(options);
    assert.deepEqual(ids(report.ticketPhase), [preferred]);
    assert.deepEqual(ids(report.optInHeavyGates), ["pstack:thermos"]);
    assert.match(formatAdvisorReport(report), /Cost: Two extra review agents/);
    assert.deepEqual(adviseSkills({ ...options, stage: "spec" }).optInHeavyGates, []);
    assert.deepEqual(adviseSkills({ ...options, profile: "explore" }).ticketPhase, []);
});