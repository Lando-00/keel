// Validates keel's manifests, dormant extension.json sidecar, skills, markdown
// links, canvas scripts, collision safety, and public-repo privacy invariants.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CLIENT_JS as ATLAS_JS } from "../extensions/keel/lib/atlas-renderer.mjs";
import { bindKeelCanvases } from "../extensions/keel/lib/canvases.mjs";
import { LEARN_JS } from "../extensions/keel/lib/learn-canvas.mjs";
import { createKeelTools } from "../extensions/keel/lib/tools.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const checks = [];
const failures = [];

function check(name, fn) {
    try {
        const detail = fn();
        checks.push(`ok   ${name}${detail ? ` (${detail})` : ""}`);
    } catch (err) {
        checks.push(`FAIL ${name}: ${err.message}`);
        failures.push(name);
    }
}

function readJson(relPath) {
    const full = join(ROOT, relPath);
    if (!existsSync(full)) throw new Error(`${relPath} is missing`);
    return JSON.parse(readFileSync(full, "utf8"));
}

function walkFiles(dir, predicate, acc = []) {
    if (!existsSync(dir)) return acc;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walkFiles(full, predicate, acc);
        else if (predicate(full, entry.name)) acc.push(full);
    }
    return acc;
}

function loadSkills() {
    const skillsDir = join(ROOT, "skills");
    return readdirSync(skillsDir)
        .filter((d) => statSync(join(skillsDir, d)).isDirectory())
        .map((dir) => {
            const file = join(skillsDir, dir, "SKILL.md");
            if (!existsSync(file)) throw new Error(`skills/${dir}/SKILL.md is missing`);
            const text = readFileSync(file, "utf8");
            if (!text.startsWith("---")) throw new Error(`${dir}/SKILL.md has no frontmatter`);
            const end = text.indexOf("\n---", 3);
            if (end === -1) throw new Error(`${dir}/SKILL.md frontmatter is unclosed`);
            return {
                dir,
                file,
                front: text.slice(3, end),
                body: text.slice(end + 4),
            };
        });
}

function containsNullValue(value) {
    if (value === null) return true;
    if (Array.isArray(value)) return value.some(containsNullValue);
    if (value && typeof value === "object") {
        return Object.values(value).some(containsNullValue);
    }
    return false;
}

check("every .mjs file passes node --check and embedded browser scripts parse", () => {
    const files = walkFiles(ROOT, (_full, name) => name.endsWith(".mjs"));
    const broken = [];
    for (const file of files) {
        try {
            execFileSync(process.execPath, ["--check", file], { stdio: "ignore" });
        } catch {
            broken.push(relative(ROOT, file));
        }
    }
    if (broken.length > 0) throw new Error(`Syntax errors in: ${broken.join(", ")}`);
    new Function(ATLAS_JS);
    new Function(LEARN_JS);
    return `${files.length} .mjs files + 2 canvas client scripts`;
});

check("plugin.json and .github/plugin/marketplace.json match", () => {
    const plugin = readJson("plugin.json");
    for (const req of ["name", "version", "description", "license", "skills", "extensions"]) {
        if (!plugin[req]) throw new Error(`plugin.json missing '${req}'`);
    }
    if (!/^\d+\.\d+\.\d+$/.test(plugin.version)) {
        throw new Error(`plugin.json version '${plugin.version}' is not semver`);
    }
    const marketplace = readJson(".github/plugin/marketplace.json");
    const entry = (marketplace.plugins || []).find((p) => p.name === plugin.name);
    if (!entry) throw new Error(`marketplace.json has no entry for '${plugin.name}'`);
    if (entry.version !== plugin.version) {
        throw new Error(`Version drift: plugin.json=${plugin.version}, marketplace=${entry.version}`);
    }
    if (entry.autoUpdate !== true) {
        throw new Error("marketplace.json plugin entry should set autoUpdate: true for work-laptop sync");
    }
    return `${plugin.name}@${marketplace.name} v${plugin.version}`;
});

check("extensions/keel/extension.json satisfies dormant activation contract", () => {
    const rel = "extensions/keel/extension.json";
    const full = join(ROOT, rel);
    const bytes = statSync(full).size;
    if (bytes > 256 * 1024) throw new Error(`extension.json exceeds 256 KiB (${bytes} bytes)`);

    const manifest = readJson(rel);
    const allowedTop = new Set([
        "$schema",
        "schemaVersion",
        "version",
        "initialization",
        "commands",
        "tools",
        "canvases",
    ]);
    for (const key of Object.keys(manifest)) {
        if (!allowedTop.has(key)) throw new Error(`Disallowed top-level key '${key}' in extension.json`);
    }
    if (manifest.schemaVersion !== 1 && manifest.version !== 1) {
        throw new Error("extension.json must declare schemaVersion: 1");
    }
    if (manifest.initialization !== "module") {
        throw new Error("extension.json must declare initialization: 'module'");
    }
    if (containsNullValue(manifest)) {
        throw new Error("extension.json must omit optional fields rather than setting null");
    }
    if (!manifest.tools?.length || !manifest.commands?.length || !manifest.canvases?.length) {
        throw new Error("Expected non-empty commands, tools, and canvases in extension.json");
    }
    return `${manifest.commands.length} cmds, ${manifest.tools.length} tools, ${manifest.canvases.length} canvases (${bytes}B)`;
});

check("every skill has valid frontmatter, matching directory name, and <= 32-word pointer", () => {
    const all = loadSkills();
    const counts = [];
    const errors = [];
    for (const s of all) {
        const declared = /^name:\s*(\S+)\s*$/m.exec(s.front)?.[1];
        if (declared !== s.dir) {
            errors.push(`skills/${s.dir}/SKILL.md declares name '${declared}'`);
            continue;
        }
        const descMatch = /^description:\s*("(?:[^"\\]|\\.)*")\s*$/m.exec(s.front);
        if (!descMatch) {
            errors.push(
                `skills/${s.dir}/SKILL.md description must be a valid double-quoted string`,
            );
            continue;
        }
        const parsedDesc = JSON.parse(descMatch[1]).trim();
        if (parsedDesc.length < 15) {
            errors.push(`skills/${s.dir}/SKILL.md has missing or too-short description`);
            continue;
        }
        const wordCount = parsedDesc.split(/\s+/).length;
        if (wordCount > 32) {
            errors.push(
                `skills/${s.dir}/SKILL.md description is ${wordCount} words (keep <= 32 for tight context pointers)`,
            );
            continue;
        }
        counts.push(`${s.dir}:${wordCount}w`);
    }
    if (errors.length > 0) throw new Error(errors.join("; "));
    return counts.join(", ");
});

check("procedural skill stages/steps end with explicit 'Done when:' criteria", () => {
    const procedural = ["keel", "grill-docs", "carve"];
    const all = loadSkills().filter((s) => procedural.includes(s.dir));
    let totalGates = 0;
    for (const s of all) {
        const sections = s.body.split(/^##\s+(?:Stage|Step)\s+\d+/m).slice(1);
        if (sections.length === 0) {
            throw new Error(`skills/${s.dir}/SKILL.md has no Stage/Step sections`);
        }
        for (let i = 0; i < sections.length; i++) {
            if (!/\*\*Done when:\*\*/.test(sections[i])) {
                throw new Error(
                    `skills/${s.dir}/SKILL.md section ${i + 1} is missing an explicit '**Done when:**' completion criterion`,
                );
            }
            totalGates++;
        }
    }
    return `${totalGates} stage/step gates verified`;
});

check("skills do not cache internal extension.json parameter names in prose", () => {
    const ownedSchemaKeys = [
        "diagramNodes",
        "diagramEdges",
        "correctIndex",
        "ownedGlobs",
        "spikeCandidate",
        "maxFixRounds",
        "estimatedPrs",
        "questionKind",
        "packetTarget",
        "staleAfterRebase",
    ];
    const mdFiles = walkFiles(join(ROOT, "skills"), (_full, name) => name.endsWith(".md"));
    const offenders = [];
    for (const file of mdFiles) {
        const text = readFileSync(file, "utf8");
        const hit = ownedSchemaKeys.filter((k) => new RegExp(`\\b${k}\\b`).test(text));
        if (hit.length > 0) {
            offenders.push(`${relative(ROOT, file)}: ${hit.join(", ")}`);
        }
    }
    if (offenders.length > 0) {
        throw new Error(`Schema parameters restated in skill prose -> ${offenders.join("; ")}`);
    }
    return `${ownedSchemaKeys.length} schema keys guarded`;
});

check("every relative markdown link resolves on disk", () => {
    const mdFiles = walkFiles(ROOT, (_full, name) => name.endsWith(".md"));
    const missing = [];
    for (const md of mdFiles) {
        const text = readFileSync(md, "utf8");
        for (const match of text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
            const rawTarget = match[1].trim().split("#")[0];
            if (!rawTarget || /^(https?:|mailto:|vscode:)/i.test(rawTarget)) continue;
            const resolved = resolve(dirname(md), rawTarget);
            if (!existsSync(resolved)) {
                missing.push(`${relative(ROOT, md)} -> ${rawTarget}`);
            }
        }
    }
    if (missing.length > 0) throw new Error(`Broken links: ${missing.join("; ")}`);
    return `${mdFiles.length} markdown files`;
});

check("extension command names do not collide with skills, built-ins, or porthole", () => {
    const manifest = readJson("extensions/keel/extension.json");
    const cmdNames = (manifest.commands || []).map((c) => c.name);
    if (cmdNames.length === 0) throw new Error("Found no registered TUI commands in extension.json");

    const reserved = new Set([
        ...loadSkills().map((s) => s.dir),
        "help",
        "clear",
        "compact",
        "diff",
        "review",
        "fleet",
        "plugin",
        "mcp",
        "model",
        "agent",
        "subagents",
        "cops",
        "open-session",
        "vsdiff",
        "goto",
        "annotate",
        "annotate-clear",
        "porthole",
        "problems",
        "tour-exit",
        "reviews",
        "walkthrough",
        "diagram",
        "vsreview",
        "scratch",
    ]);

    const clashes = cmdNames.filter((name) => reserved.has(name));
    if (clashes.length > 0) {
        throw new Error(`Command collision(s): ${clashes.join(", ")}`);
    }
    const expected = ["keel-grill", "keel-help", "keel-resume", "keel-status"];
    if (JSON.stringify([...cmdNames].sort()) !== JSON.stringify(expected)) {
        throw new Error(`extension.json must declare exactly ${expected.join(", ")}. Found ${cmdNames.join(", ")}`);
    }
    const extSource = readFileSync(join(ROOT, "extensions/keel/extension.mjs"), "utf8");
    const handlersBlock = /const\s+commandHandlers\s*=\s*\{([\s\S]*?)\};/.exec(extSource)?.[1] || "";
    const handlerKeys = new Set(
        [...handlersBlock.matchAll(/^\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*:/gm)].map(
            (m) => m[1] || m[2] || m[3],
        ),
    );
    const unboundCmds = cmdNames.filter((name) => !handlerKeys.has(name));
    if (unboundCmds.length > 0) {
        throw new Error(
            `Commands in extension.json missing from commandHandlers in extension.mjs: ${unboundCmds.join(", ")}`,
        );
    }
    const undeclared = [...handlerKeys].filter((name) => !cmdNames.includes(name));
    if (undeclared.length > 0) throw new Error(`Handlers without a command: ${undeclared.join(", ")}`);
    return `commands: ${cmdNames.join(", ")}`;
});

check("extension and skill text only names slash commands that exist", () => {
    const names = new Set(readJson("extensions/keel/extension.json").commands.map((c) => c.name));
    const files = ["extensions", "skills"].flatMap((dir) => walkFiles(join(ROOT, dir), (_full, name) => /\.(mjs|md|json)$/.test(name)));
    const stale = [];
    for (const file of files) {
        for (const [, name] of readFileSync(file, "utf8").matchAll(/(?<![\w./>\\-])\/(keel-[a-z-]+|workitem|wt|advise|advice|carve-status)\b(?!\/)/g)) {
            if (!names.has(name)) stale.push(`${relative(ROOT, file)}: /${name}`);
        }
    }
    if (stale.length > 0) throw new Error(`Unknown commands: ${stale.join("; ")}`);
    return `${files.length} files`;
});

check("skills never model-invoke user-only upstream skills or pass openIfClosed: true", () => {
    const userOnlyUpstream = [
        "grill-with-docs",
        "grill-me",
        "to-spec",
        "to-tickets",
        "implement",
        "implement-spec",
        "wayfinder",
        "triage",
        "retro",
        "handoff",
        "ask-matt",
        "improve-codebase-architecture",
        "setup-matt-pocock-skills",
        "walkthrough",
    ];
    const mdFiles = walkFiles(join(ROOT, "skills"), (_full, name) => name.endsWith(".md"));
    const violations = [];

    for (const file of mdFiles) {
        const text = readFileSync(file, "utf8");
        const rel = relative(ROOT, file);
        for (const forbidden of userOnlyUpstream) {
            const modelCallPattern = new RegExp(
                `(?:load|invoke|call)\\s+(?:the\\s+)?\`?(?:mattpocock-skills:)?${forbidden}\`?(?:\\s+skill)?`,
                "i",
            );
            if (modelCallPattern.test(text)) {
                violations.push(`${rel} instructs model-invocation of user-only '${forbidden}'`);
            }
        }
        if (/openIfClosed\s*:\s*true/.test(text)) {
            violations.push(`${rel} passes openIfClosed: true (violates Porthole opt-in rule)`);
        }
    }
    if (violations.length > 0) throw new Error(violations.join("; "));
    return `${userOnlyUpstream.length} user-only skills guarded`;
});

check("tools and canvases match extension.json 1:1 with bound handlers", () => {
    const manifest = readJson("extensions/keel/extension.json");
    const tools = createKeelTools();
    if (tools.length !== manifest.tools.length) {
        throw new Error(`Tool count mismatch: ${tools.length} vs ${manifest.tools.length}`);
    }
    for (const tool of tools) {
        if (!tool.name.startsWith("keel_")) {
            throw new Error(`Tool '${tool.name}' must use the 'keel_' prefix`);
        }
        if (typeof tool.handler !== "function") {
            throw new Error(`Tool '${tool.name}' has no handler`);
        }
    }

    const boundCanvases = bindKeelCanvases(manifest.canvases, {
        createCanvas: (opts) => opts,
        CanvasError: class extends Error {},
    });
    for (const c of boundCanvases) {
        if (typeof c.open !== "function" || typeof c.onClose !== "function") {
            throw new Error(`Canvas '${c.id}' missing open/onClose handler`);
        }
        for (const a of c.actions || []) {
            if (a.name.startsWith("canvas.")) {
                throw new Error(`Canvas '${c.id}' uses reserved action '${a.name}'`);
            }
            if (typeof a.handler !== "function") {
                throw new Error(`Canvas '${c.id}' action '${a.name}' has no handler`);
            }
        }
    }
    return `${tools.map((t) => t.name).join(", ")} + canvases: ${boundCanvases.map((c) => c.id).join(", ")}`;
});

check("extensions/keel never writes to stdout via console.log", () => {
    const extFiles = walkFiles(join(ROOT, "extensions"), (_full, name) => name.endsWith(".mjs"));
    const offenders = extFiles
        .filter((f) => /\bconsole\.log\s*\(/.test(readFileSync(f, "utf8")))
        .map((f) => relative(ROOT, f));
    if (offenders.length > 0) {
        throw new Error(`stdout is reserved for JSON-RPC; remove console.log in: ${offenders.join(", ")}`);
    }
    return `${extFiles.length} extension files clean`;
});

check("no machine-specific personal paths leak into repository files", () => {
    const allFiles = walkFiles(ROOT, () => true);
    const forbiddenPatterns = [
        /[\\/]Users[\\/]lovan/i,
        /C:\\Dev\\active/i,
        /lovantog@/i,
    ];
    const leaks = [];
    for (const f of allFiles) {
        if (relative(ROOT, f) === "tests\\validate.mjs" || relative(ROOT, f) === "tests/validate.mjs") {
            continue;
        }
        const text = readFileSync(f, "utf8");
        for (const pat of forbiddenPatterns) {
            if (pat.test(text)) {
                leaks.push(`${relative(ROOT, f)} matched ${pat}`);
            }
        }
    }
    if (leaks.length > 0) throw new Error(`Personal path leak(s): ${leaks.join("; ")}`);
    return `${allFiles.length} files clean for public GitHub repo`;
});

check("CI and release workflows gate validation and tests", () => {
    const ciRel = ".github/workflows/ci.yml";
    const releaseRel = ".github/workflows/release.yml";
    const ciPath = join(ROOT, ciRel);
    const releasePath = join(ROOT, releaseRel);
    if (!existsSync(ciPath)) throw new Error(`${ciRel} is missing`);
    if (!existsSync(releasePath)) throw new Error(`${releaseRel} is missing`);

    const ciText = readFileSync(ciPath, "utf8");
    for (const token of [
        "windows-latest",
        "ubuntu-latest",
        "node tests/validate.mjs",
        "node --test tests/*.test.mjs",
    ]) {
        if (!ciText.includes(token)) {
            throw new Error(`${ciRel} missing '${token}'`);
        }
    }

    const releaseText = readFileSync(releasePath, "utf8");
    const valIdx = releaseText.indexOf("node tests/validate.mjs");
    const testIdx = releaseText.indexOf("node --test tests/*.test.mjs");
    const publishIdx = releaseText.indexOf("softprops/action-gh-release");
    if (valIdx === -1) throw new Error(`${releaseRel} missing 'node tests/validate.mjs'`);
    if (testIdx === -1) throw new Error(`${releaseRel} missing 'node --test tests/*.test.mjs'`);
    if (publishIdx === -1) throw new Error(`${releaseRel} missing 'softprops/action-gh-release'`);
    if (valIdx >= publishIdx || testIdx >= publishIdx) {
        throw new Error(
            `${releaseRel} must run validate.mjs and unit tests before softprops/action-gh-release`,
        );
    }

    return "ci.yml (windows + ubuntu) + release.yml gated";
});

for (const line of checks) console.log(line);
if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed.`);
    process.exit(1);
}
console.log(`\nAll ${checks.length} validation checks passed.`);
