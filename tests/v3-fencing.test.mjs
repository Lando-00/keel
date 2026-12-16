import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { auditFence, pathsOutsideFence, validateParallelFileFencing } from "../extensions/keel/lib/fencing.mjs";

function parallel(left, right) {
    validateParallelFileFencing([
        { sliceId: "A", ownedGlobs: [left] },
        { sliceId: "B", ownedGlobs: [right] },
    ]);
}

test("parallel fences intersect even without existing files", () => {
    for (const [a, b] of [
        ["src/**", "src/*.js"],
        ["src/**/x*", "src/x.js"],
        ["**/a*/z", "x/*b/**"],
        ["a/**/b/**", "**/x/b/y"],
        ["*", "**"],
    ]) {
        assert.throws(() => parallel(a, b), /Parallel slices 'A' and 'B' both claim/);
    }
    parallel("src/a/**", "src/ab/**");
    parallel("src/**/*.js", "src/**/*.ts");
    parallel("src/*/x", "src/x");
});

test("only transitive code dependencies permit shared tests", () => {
    const a = { sliceId: "A", files: ["tests/unit.js"], ownedGlobs: ["src/**"] };
    const b = { sliceId: "B", files: ["README.md"], dependsOn: ["A"] };
    const c = { sliceId: "C", ownedGlobs: ["tests/*"], dependsOn: ["B"] };
    validateParallelFileFencing([c, b, a]);
    assert.throws(() => validateParallelFileFencing([a, b, { ...c, dependsOn: [] }]), /both claim/);
});

test("normalize declarations and match whole paths, including dotfiles, literally", () => {
    const slice = { files: ["tests/[a]*.js"], ownedGlobs: [".\\src\\.\\**\\x*", ".*"] };
    const paths = ["src/x", "src/.dir/x.js", ".env", "tests/[a]*.js", "tests/a.js", "src/*", "other/src/x"];
    assert.deepEqual(pathsOutsideFence(slice, paths), paths.slice(4));
    assert.throws(() => parallel("./src\\a", "src/./a"), /both claim/);
    if (process.platform === "win32") assert.throws(() => parallel("SRC\\A", "src/a"), /both claim/);
    else assert.deepEqual(pathsOutsideFence(slice, ["src\\x"]), ["src\\x"]);
});

test("reject invalid declarations and empty fences even without competitors or changes", () => {
    for (const pattern of ["", " ", ".", "/src", "\\root", "./C:src", "../x", "a\\..\\x", "a**", "{a,b}", "[ab]", "?(a)", "@(a)", "!x", "a\0b"]) {
        assert.throws(() => validateParallelFileFencing([{ sliceId: "A", ownedGlobs: [pattern] }]), /fence|pattern|path/i);
    }
    assert.throws(() => pathsOutsideFence({}, []), /fence/i);
    assert.throws(() => pathsOutsideFence({ files: ["../x"] }, ["x"]), /path/i);
});

test("audit counts both rename paths, deletion and undeclared test from the merge base", async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "keel-fence-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    function commit(message) {
        git("add", "-A");
        git("-c", "user.name=Keel", "-c", "user.email=test@example.invalid", "commit", "-qm", message);
        return git("rev-parse", "HEAD");
    }
    git("init", "-q");
    writeFileSync(join(cwd, "owned.js"), "owned");
    writeFileSync(join(cwd, "deleted"), "unowned");
    const fork = commit("initial");
    writeFileSync(join(cwd, "base-only"), "base");
    const baseSha = commit("base advances");
    git("checkout", "-q", "--detach", fork);
    renameSync(join(cwd, "owned.js"), join(cwd, "escaped [1].js"));
    rmSync(join(cwd, "deleted"));
    writeFileSync(join(cwd, "owned.test.js"), "test");
    const headSha = commit("worker changes");
    const input = { cwd, slice: { files: ["owned.js"] }, baseSha, headSha };
    assert.deepEqual(await auditFence(input), {
        paths: ["deleted", "escaped [1].js", "owned.js", "owned.test.js"],
        outside: ["deleted", "escaped [1].js", "owned.test.js"],
    });
    await assert.rejects(auditFence({ ...input, headSha: "HEAD" }), /invalid/i);
    await assert.rejects(auditFence({ ...input, baseSha: "0".repeat(40) }), /diff/i);
    writeFileSync(join(cwd, "untracked"), "dirty");
    await assert.rejects(auditFence(input), /clean|dirty/i);
    git("add", "untracked");
    await assert.rejects(auditFence(input), /clean|dirty/i);
});
