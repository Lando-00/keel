import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { assertValidSlug, canonicalComparePath, toToolPath } from "../extensions/keel/lib/command.mjs";
import {
    resolveRepoTopology,
    resolveSiblingWorktreePath,
} from "../extensions/keel/lib/topology.mjs";
import {
    auditWorktrees,
    ensureWorktree,
    listWorktrees,
    removeWorktree,
} from "../extensions/keel/lib/worktree.mjs";

function git(cwd, args) {
    return execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
    }).trim();
}

function initRepo(dir, extraInitArgs = []) {
    mkdirSync(dir, { recursive: true });
    git(dir, ["init", "-b", "main", ...extraInitArgs]);
    git(dir, ["config", "user.email", "test@example.com"]);
    git(dir, ["config", "user.name", "Keel Test"]);
    writeFileSync(join(dir, "README.md"), "# Test Repo\n", "utf8");
    git(dir, ["add", "README.md"]);
    git(dir, ["commit", "-m", "chore: initial commit"]);
}

test("slug validation rejects Windows reserved names, traversal, and bad chars", () => {
    assert.equal(assertValidSlug("142-auth-spike"), "142-auth-spike");
    for (const bad of ["", "..", "../escape", "CON", "nul", "com1.foo", "bad/slash", "trailing."]) {
        assert.throws(() => assertValidSlug(bad), `Expected '${bad}' to be rejected`);
    }
});

test("toToolPath strips short Windows extended-length prefixes safely", () => {
    const converted = toToolPath("\\\\?\\C:\\Projects\\SampleApp");
    assert.equal(converted.startsWith("\\\\?\\"), false);
    assert.match(converted, /^C:\\Projects\\SampleApp$/i);
});

test("canonicalComparePath resolves junctions and symlinks even for non-existent child segments", (t) => {
    const sandbox = mkdtempSync(join(tmpdir(), "keel-canon-"));
    t.after(() => rmSync(sandbox, { recursive: true, force: true }));

    const realDir = join(sandbox, "real-root");
    const linkDir = join(sandbox, "linked-root");
    mkdirSync(realDir, { recursive: true });
    symlinkSync(realDir, linkDir, process.platform === "win32" ? "junction" : "dir");

    assert.equal(canonicalComparePath(linkDir), canonicalComparePath(realDir));
    assert.equal(
        canonicalComparePath(join(linkDir, "future-child")),
        canonicalComparePath(join(realDir, "future-child")),
    );
    assert.equal(
        canonicalComparePath(join(linkDir, "nested", "future-child")),
        canonicalComparePath(join(realDir, "nested", "future-child")),
    );
    assert.equal(canonicalComparePath(""), "");
});

test("sibling worktree creation anchors to main repo even when called from inside a linked worktree", async (t) => {
    const sandbox = mkdtempSync(join(tmpdir(), "keel-wt-"));
    t.after(() => rmSync(sandbox, { recursive: true, force: true }));

    const repoDir = join(sandbox, "SampleApp");
    initRepo(repoDir);

    // Call from a Windows \\?\ path when on win32 to verify Git compatibility.
    const prefixedCwd = process.platform === "win32" ? `\\\\?\\${repoDir}` : repoDir;
    const wt1 = await ensureWorktree({
        cwd: prefixedCwd,
        slug: "first-slice",
        branch: "feat/first-slice",
    });

    assert.equal(wt1.status, "created");
    const expectedWorktreesRoot = join(sandbox, "SampleApp.worktrees");
    assert.equal(
        canonicalComparePath(wt1.path),
        canonicalComparePath(join(expectedWorktreesRoot, "first-slice")),
    );

    // Idempotent reuse check
    const wt1Again = await ensureWorktree({
        cwd: repoDir,
        slug: "first-slice",
        branch: "feat/first-slice",
    });
    assert.equal(wt1Again.status, "reused");

    // Calling ensureWorktree FROM INSIDE first-slice must NOT nest first-slice.worktrees!
    const wt2 = await ensureWorktree({
        cwd: wt1.path,
        slug: "second-slice",
        branch: "feat/second-slice",
    });
    assert.equal(
        canonicalComparePath(wt2.path),
        canonicalComparePath(join(expectedWorktreesRoot, "second-slice")),
    );

    const audit = await auditWorktrees({ cwd: wt2.path });
    assert.equal(audit.worktrees.length, 3);
    assert.equal(
        audit.findings.filter((f) => f.severity === "warn").length,
        0,
    );

    // Dirty / unpushed protection check
    writeFileSync(join(wt2.path, "dirty.txt"), "unsaved\n", "utf8");
    await assert.rejects(
        () => removeWorktree({ cwd: repoDir, slug: "second-slice", force: false }),
        /Refusing to remove/,
    );

    const forced = await removeWorktree({ cwd: repoDir, slug: "second-slice", force: true });
    assert.equal(forced.status, "removed");
    assert.equal(existsSync(wt2.path), false);

    // Clean worktree at same commit as main removes cleanly without force
    const removedClean = await removeWorktree({ cwd: repoDir, slug: "first-slice", force: false });
    assert.equal(removedClean.status, "removed");

    const remaining = await listWorktrees({ cwd: repoDir });
    assert.equal(remaining.worktrees.length, 1);
});

test("resolveRepoTopology handles --separate-git-dir and refuses bare repositories cleanly", async (t) => {
    const sandbox = mkdtempSync(join(tmpdir(), "keel-sep-"));
    t.after(() => rmSync(sandbox, { recursive: true, force: true }));

    const checkoutDir = join(sandbox, "CheckoutApp");
    const externalGitDir = join(sandbox, "external-git-storage", "checkout.git");
    mkdirSync( join(sandbox, "external-git-storage"), { recursive: true });
    initRepo(checkoutDir, [`--separate-git-dir=${externalGitDir}`]);

    const topo = await resolveRepoTopology(checkoutDir);
    assert.equal(topo.isGitRepo, true);
    assert.equal(topo.isBare, false);
    assert.equal(
        canonicalComparePath(topo.mainRepoRoot),
        canonicalComparePath(checkoutDir),
    );
    assert.equal(
        canonicalComparePath(topo.worktreesDir),
        canonicalComparePath(join(sandbox, "CheckoutApp.worktrees")),
    );

    const bareDir = join(sandbox, "BareRepo.git");
    mkdirSync(bareDir, { recursive: true });
    git(bareDir, ["init", "--bare"]);

    const bareTopo = await resolveRepoTopology(bareDir);
    assert.equal(bareTopo.isBare, true);
    assert.throws(
        () => resolveSiblingWorktreePath(bareTopo, "my-slice"),
        /Bare repositories/,
    );
});
