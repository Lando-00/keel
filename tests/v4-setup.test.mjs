import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { discoverCompanions } from "../extensions/keel/lib/discovery.mjs";
import { formatSetup } from "../extensions/keel/lib/setup.mjs";

const pstack = { name: "pstack", marketplace: "pstack-claude", source: "installed", enabled: true, version: "1.2.3" };
const matt = { ...pstack, name: "mattpocock-skills", marketplace: "mattpocock" };

function fixture(t) {
    const home = mkdtempSync(join(tmpdir(), "keel-inventory-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    function skill(plugin, dir, flag = "") {
        const path = join(home, "installed-plugins", plugin.marketplace, plugin.name, "skills", ...dir.split("/"));
        mkdirSync(path, { recursive: true });
        const name = dir.split("/").at(-1);
        writeFileSync(join(path, "SKILL.md"), `---\r\nname: ${name}\r\n${flag}\r\n---\r\ndisable-model-invocation: true`);
        return { name, source: "plugin", path, enabled: true };
    }
    function discover(plugins, skills) {
        return discoverCompanions(home, async (binary, args, options) => {
            assert.equal(binary, "copilot");
            assert.deepEqual(args.slice(1), ["list", "--json"]);
            assert.ok(options.timeoutMs > 0 && options.timeoutMs <= 10000);
            const rows = { plugin: plugins, skill: skills }[args[0]];
            return Array.isArray(rows) ? { ok: true, stdout: JSON.stringify(rows) } : rows;
        }, home);
    }
    return { home, skill, discover };
}

test("qualifies nested plugin skills and distinguishes user-only frontmatter from body text", async (t) => {
    const { skill, discover, home } = fixture(t);
    const inventory = await discover([pstack, matt], [
        { ...skill(pstack, "tdd"), name: "pstack:tdd" },
        skill(matt, "productivity/grilling"),
        skill(matt, "productivity/to-spec", "disable-model-invocation: true # interactive"),
    ]);
    assert.deepEqual(inventory.skills, [
        { id: "pstack:tdd", enabled: true, userOnly: false },
        { id: "mattpocock-skills:grilling", enabled: true, userOnly: false },
        { id: "mattpocock-skills:to-spec", enabled: true, userOnly: true },
    ]);
    assert.equal(JSON.stringify(inventory).includes(home), false);
    assert.match(formatSetup(inventory), /copilot plugin marketplace add Lando-00\/porthole\ncopilot plugin install porthole@porthole-marketplace/);
});

test("rejects lookalikes and fails closed for disabled, ambiguous or unreadable skills", async (t) => {
    const { skill, discover, home } = fixture(t);
    const real = skill(pstack, "tdd");
    const inventory = await discover([pstack, { ...matt, enabled: false }], [
        { ...real, source: "project", name: "pstack:tdd" },
        { ...real, path: join(home, "project", "installed-plugins", "pstack-claude", "pstack", "skills", "tdd") },
        { ...real, name: "mattpocock-skills:tdd" },
        { ...skill(pstack, "why"), enabled: false },
        skill(matt, "grilling"),
        skill(pstack, "how", "disable-model-invocation: maybe"),
        { ...real, name: "missing", path: join(real.path, "..", "missing") },
    ]);
    assert.ok(!inventory.skills.some((s) => s.enabled && !s.userOnly));
    assert.ok(!inventory.skills.some((s) => s.id.endsWith(":tdd")));
    assert.match(formatSetup(inventory), /mattpocock-skills.*disabled/i);
    assert.doesNotMatch(formatSetup(inventory), /install mattpocock/);
});

test("failed probes are unknown, not missing, and never echo diagnostics or suggest installs", async (t) => {
    const { discover } = fixture(t);
    const inventory = await discover({ ok: true, stdout: "SECRET" }, { ok: false, timedOut: true, stderr: "SECRET" });
    assert.ok(inventory.warnings.length);
    assert.deepEqual(inventory.skills, []);
    const report = formatSetup(inventory);
    assert.match(report, /unknown/i);
    assert.match(report, /Keel-only/);
    assert.doesNotMatch(JSON.stringify(inventory) + report, /SECRET|plugin install/);
});

test("does not authorize malformed metadata or a plugin from another marketplace", async (t) => {
    const { discover, skill } = fixture(t);
    const malformed = skill(pstack, "how");
    writeFileSync(join(malformed.path, "SKILL.md"), "---\nnot a mapping\n---\n");
    const inventory = await discover([pstack, { ...matt, marketplace: "other" }], [
        malformed, skill(matt, "grilling"),
    ]);
    assert.deepEqual(inventory.skills.filter((s) => s.enabled).map((s) => s.id), []);
    assert.match(formatSetup(inventory), /mattpocock-skills: unknown/);
});
