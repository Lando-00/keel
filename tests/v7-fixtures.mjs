import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "keel-cli.mjs");
const CHECK = "node check.mjs";

export function repo(t) {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "keel v7 ")));
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
    const main = join(root, "app");
    mkdirSync(main);
    const env = { ...process.env, COPILOT_HOME: join(root, "home"), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "gitconfig") };
    delete env.NODE_TEST_CONTEXT; // Otherwise a nested `node --test` skips its files and reports success.
    const run = (cwd, command, args) => spawnSync(command, args, { cwd, env, encoding: "utf8" });
    const git = (cwd, ...args) => {
        const result = run(cwd, "git", args);
        assert.equal(result.status, 0, result.stderr);
        return result.stdout.trim();
    };
    const keel = (cwd, ...args) => {
        const result = run(cwd, process.execPath, [cli, ...args]);
        return { ok: result.status === 0, text: (result.stdout + (result.status ? result.stderr : "")).trim(), out: result.stdout.trim() };
    };
    git(root, "init", "-q", "-b", "main", main);
    git(main, "config", "user.name", "Test");
    git(main, "config", "user.email", "test@example.invalid");
    for (const name of ["a", "b", "c"]) writeFileSync(join(main, `${name}.txt`), "old\n");
    // Passes only when every file named in the ticket was changed to "new".
    writeFileSync(join(main, "check.mjs"), 'import { readFileSync } from "node:fs";\nif (!process.argv.slice(2).every(f => readFileSync(f, "utf8").startsWith("new"))) process.exit(1);\n');
    git(main, "add", ".");
    git(main, "commit", "-qm", "start");
    const plan = (slices, extra = {}) => {
        const result = keel(main, "workitem", "open", "demo", "--json", JSON.stringify({ title: "Demo", baseBranch: "main", slices, ...extra }));
        assert.ok(result.ok, result.text);
    };
    const begin = (...args) => JSON.parse(keel(main, "begin", "demo", ...args).out);
    const done = (cwd, ...command) => keel(cwd, "done", "--summary", "Changed it", "--review", "Read the diff", ...(command.length ? ["--", ...command] : []));
    const audit = () => JSON.parse(keel(main, "workitem", "audit", "demo").out).status;
    return { root, main, git, keel, plan, begin, done, audit };
}

export const slice = (id, extra = {}) => ({ sliceId: id, title: `Change ${id}`, files: [`${id}.txt`], verificationCmds: [`${CHECK} ${id}.txt`], noPush: true, ...extra });
export const edit = (dir, id, text = "new\n") => writeFileSync(join(dir, `${id}.txt`), text);
