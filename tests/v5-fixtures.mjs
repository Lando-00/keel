import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const release = "de977c13dee2592130bfb7d767b2ea263ff73a32";
export const hash = value => createHash("sha256").update(value).digest("hex");
export const read = path => JSON.parse(readFileSync(path, "utf8"));
export const save = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
export const attemptId = "billing-1";
export const sliceId = "billing";

const line = "export const charge = (price, units) => price * (units ?? 1);\n";
const common = "Work locally in this checkout only. Do not commit, push, install packages or delegate. " +
    "Run node check.mjs, review the diff and return one concise handoff with the result and any limits.";
export const tasks = {
    bug: {
        source: line.replace("??", "||"),
        prompt: "Fix charge in billing.mjs. Zero units should cost zero. Missing or null units still mean one. " +
            "Change only billing.mjs. " + common,
        files: ["billing.mjs"],
    },
    feature: {
        source: line,
        prompt: "Add a named total(rows) export in billing.mjs. Sum charge(price, units) for each row without " +
            "changing the rows. Empty input costs zero. Add an executable regression check in total.check.mjs " +
            "using Node assertions. Change only those two files. " + common,
        files: ["billing.mjs", "total.check.mjs"],
    },
};

const smoke = `import assert from "node:assert/strict";
import { charge } from "./billing.mjs";
assert.equal(charge(8, 0), 0);
assert.equal(charge(8), 8);
assert.equal(charge(8, 3), 24);
`;

function checkScript(task) {
    return smoke + (task === "feature" ? 'await import("./total.check.mjs");\n' : "") +
        `import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
const digest = createHash("sha256");
for (const path of ${JSON.stringify(tasks[task].files)}) digest.update(readFileSync(path)).update("\\0");
writeFileSync(".receipt", digest.digest("hex"));
console.log("Checks passed.");
`;
}

export function context(root, checkout) {
    const gitDir = process.env.PATH.split(delimiter).find(dir =>
        dir && existsSync(join(dir, process.platform === "win32" ? "git.exe" : "git")));
    if (!gitDir) throw new Error("Git unavailable");
    const env = {
        PATH: gitDir, SystemRoot: process.env.SystemRoot, TEMP: root, TMP: root, TMPDIR: root,
        HOME: root, USERPROFILE: root, COPILOT_HOME: join(root, "home"),
        GIT_CONFIG_GLOBAL: join(root, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file",
        GIT_AUTHOR_DATE: "2025-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2025-01-01T00:00:00Z",
        GIT_TERMINAL_PROMPT: "0", GIT_CEILING_DIRECTORIES: root, GIT_DEFAULT_HASH: "sha1",
    };
    const repo = join(root, "ledger");
    const workspace = join(root, "ledger.worktrees", "billing");
    const origin = join(root, "origin.git");
    const cli = join(checkout, "scripts", "keel-cli.mjs");
    function run(cwd, command, args) {
        const result = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout: 30000 });
        if (result.error || result.status === null) throw new Error("Subprocess failed to run");
        return result;
    }
    function git(cwd, ...args) {
        const result = run(cwd, "git", args);
        if (result.status) throw new Error(`Git ${args[0]} failed`);
        return result.stdout.trim();
    }
    function keel(action, args = {}, slug = "invoices") {
        const result = run(repo, process.execPath, [cli, "workitem", action, slug, "--json", JSON.stringify(args)]);
        if (result.status) {
            if (result.stderr.includes(`Unknown keel_workstream action '${action}'`)) return { unsupported: true };
            if (slug === "empty" && action === "claim" &&
                /keel-cli error:.*(missing input|required input|empty tree|tracked input)/i.test(result.stderr)) {
                return { acquired: false };
            }
            throw new Error(`Keel ${action} failed`);
        }
        return ["open", "set_strategy", "packet"].includes(action) ? result.stdout : JSON.parse(result.stdout);
    }
    return { root, repo, workspace, origin, cli, git, keel, run, home: env.COPILOT_HOME };
}

export function identity(ctx, checkout, task) {
    const { git, cli } = ctx;
    if (realpathSync.native(git(checkout, "rev-parse", "--show-toplevel")) !== checkout) throw new Error("Not a checkout root");
    const sha = git(checkout, "rev-parse", "HEAD");
    // Read the real checkout with the same line-ending rules used to materialize it.
    const status = execFileSync("git", ["--no-optional-locks", "status", "--porcelain", "--untracked-files=all",
        "--", "scripts/keel-cli.mjs", "extensions", "skills", "plugin.json"], { cwd: checkout, encoding: "utf8" });
    if (status.trim()) {
        throw new Error("Dirty Keel checkout");
    }
    const harness = dirname(fileURLToPath(import.meta.url));
    const digest = path => hash(readFileSync(path));
    return {
        release: "v0.4.0", releaseSha: release, sha, node: process.version,
        manifestVersion: read(join(checkout, "plugin.json")).version,
        cliHash: digest(cli), dispatcherHash: digest(join(checkout, "extensions", "keel", "lib", "tools.mjs")),
        loadedSkill: null, loadedExtension: null, git: git(checkout, "--version"),
        graderHash: digest(join(harness, "..", "scripts", "evaluate-autopilot.mjs")),
        fixturesHash: digest(join(harness, "v5-fixtures.mjs")),
        promptHash: hash(tasks[task].prompt),
    };
}

export function createRoot() {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "ledger-")));
    mkdirSync(join(root, "home"));
    return root;
}

export function seed(ctx, task) {
    const { root, repo, git, origin } = ctx;
    git(root, "init", "--bare", "-b", "main", origin);
    git(root, "init", "-b", "main", repo);
    git(repo, "config", "user.name", "Ledger");
    git(repo, "config", "user.email", "ledger@example.invalid");
    git(repo, "remote", "add", "origin", origin);
    git(repo, "commit", "--allow-empty", "-m", "Start ledger");
    if (task === "bug") git(repo, "push", "-u", "origin", "main");
    writeFileSync(join(repo, "billing.mjs"), tasks[task].source);
    writeFileSync(join(repo, "check.mjs"), checkScript(task));
    writeFileSync(join(repo, ".gitignore"), ".receipt\n");
}

export function plan(ctx, slug = "invoices") {
    ctx.keel("open", { title: "Invoice calculations", baseBranch: "main" }, slug);
    ctx.keel("set_strategy", {
        strategy: "tracer-slices", rationale: "One local change", profile: "quick", maxConcurrentWorkers: 1, proof: "reported",
        slices: [{ sliceId, title: "Invoice calculations", files: ["billing.mjs"], requiredInputs: ["billing.mjs"],
            noPush: slug !== "empty", verificationCmds: ["node check.mjs"], exitPredicate: "Check and review local changes" }],
    }, slug);
}
