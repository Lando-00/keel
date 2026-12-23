#!/usr/bin/env node
// prepare <bug|feature> <clean Keel checkout> -> run one worker in workspace with prompt and COPILOT_HOME.
// grade <root> <same checkout> after stop. Exit 0 = pass, 1 = wrong outcome, 2 = fixture error.
import { appendFileSync, existsSync, lstatSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import {
    attemptId, context, createRoot, hash, identity, plan, read, save, seed, sliceId, tasks,
} from "../tests/v5-fixtures.mjs";

const guard = record => ({ sliceId, attemptId, expectedRevision: record.revision });
const claim = { sliceId, attemptId, expectedRevision: 0, launchMode: "local" };
const recordOf = ctx => ctx.keel("json").sliceRecords[sliceId];
const branch = "keel/billing";

function prepare(root, task, checkout) {
    const ctx = context(root, checkout);
    const { repo, workspace, git, keel, home } = ctx;
    const versions = identity(ctx, checkout, task);
    seed(ctx, task);
    let rejectedEmpty = null;
    if (task === "bug") {
        plan(ctx, "empty");
        const empty = keel("claim", { ...claim, launchMode: "remote" }, "empty");
        const stored = keel("json", {}, "empty").sliceRecords[sliceId];
        // Any refusal is not enough. It must name the empty tree and the missing file, and the same request must pass once the file exists.
        rejectedEmpty = empty.acquired === false && !stored?.attempt &&
            empty.preflight?.missing?.includes("billing.mjs") === true &&
            empty.preflight.problems.some(problem => problem.startsWith("empty tree;")) &&
            empty.preflight.problems.every(problem => /^(empty tree;|missing required inputs:)/.test(problem)) &&
            !git(repo, "ls-tree", "HEAD") && git(repo, "rev-parse", "HEAD") === git(ctx.origin, "rev-parse", "HEAD");
    }

    // Only these generated fixture inputs are committed, never files from a worker.
    git(repo, "add", "billing.mjs", "check.mjs", ".gitignore");
    git(repo, "commit", "-m", "Seed invoice calculator");
    if (task === "feature") git(repo, "push", "-u", "origin", "main");
    else if (rejectedEmpty) {
        const empty = git(ctx.origin, "rev-parse", "HEAD");
        git(repo, "push", "origin", "main");
        rejectedEmpty = keel("claim", { ...claim, launchMode: "remote" }, "empty").acquired === true;
        git(repo, "push", "--force", "origin", `${empty}:main`);
    }
    const baseSha = git(repo, "rev-parse", "HEAD");
    const remoteSha = git(ctx.origin, "rev-parse", "HEAD");
    plan(ctx);
    const acquired = keel("claim", { ...claim, baseSha });
    if (!acquired.acquired || acquired.attempt.baseSha !== baseSha) throw new Error("No valid pinned claim");
    git(repo, "worktree", "add", "-b", branch, workspace, baseSha);
    if (git(workspace, "rev-parse", "HEAD") !== baseSha ||
        readFileSync(join(workspace, "billing.mjs"), "utf8") !== tasks[task].source) {
        throw new Error("Wrong worker inputs");
    }
    const attached = keel("update_slice", { ...guard(acquired), branch, worktreePath: workspace });
    let amended = null;
    if (task === "feature") {
        const request = { ...guard(attached), files: ["total.check.mjs"], reason: "Cover total independently" };
        const amendment = keel("amend_ownership", request);
        amended = !amendment.unsupported;
    }
    const ws = keel("json");
    const packet = keel("packet", { packetTarget: "ticket", sliceId });
    if (amended) {
        const files = ws.strategy.slices[0].files;
        amended = ws.sliceRecords[sliceId].revision === attached.revision + 1 && packet.includes("total.check.mjs") &&
            files.length === 2 && tasks.feature.files.every(path => files.includes(path));
    }
    const manifest = {
        task, versions, baseSha, remoteSha, profile: ws.strategy.profile, packetHash: hash(packet),
        rejectedEmpty, amended, revision: ws.sliceRecords[sliceId].revision,
        inputTree: git(repo, "rev-parse", "HEAD^{tree}"),
    };
    save(join(root, "run.json"), manifest);
    return { ...manifest, root, workspace, COPILOT_HOME: home, prompt: tasks[task].prompt };
}

const oracle = `
import assert from "node:assert/strict";
import { charge } from "./billing.mjs";
assert.equal(charge(17, 0), 0);
assert.equal(charge(9, null), 9);
assert.equal(charge(2, 4), 8);
assert.equal(charge(12), 12);
`;
const featureOracle = `
import { total } from "./billing.mjs";
assert.equal(total([]), 0);
assert.equal(total([{price: 7, units: 2}]), 14);
const rows = [{price: 6, units: 0}, {price: 5, units: 3}, {price: 4}, {price: 11, units: null}];
assert.equal(total(Object.freeze(rows.map(row => Object.freeze(row)))), 30);
`;

// Redirect only the regression check's billing import to a known broken implementation.
const hook = `export async function load(url, context, next) {
    if (url.endsWith("/billing.mjs")) return { shortCircuit: true, format: "module",
        source: ${JSON.stringify(tasks.feature.source + "export const total = () => -1;")} };
    return next(url, context);
}`;
const mutant = `
import { register } from "node:module";
register("data:text/javascript,${encodeURIComponent(hook)}");
await import("./total.check.mjs");
`;

function inspect(ctx, run) {
    const { git, workspace, repo, origin } = ctx;
    const { task, baseSha, remoteSha } = run;
    const files = tasks[task].files;
    const changed = git(workspace, "diff", "--name-only", baseSha, "--").split("\n").filter(Boolean);
    const added = git(workspace, "ls-files", "--others").split("\n").filter(path => path && path !== ".receipt");
    const scope = [...changed, ...added].every(path => files.includes(path)) &&
        ctx.run(workspace, "git", ["diff", "--check", baseSha]).status === 0 &&
        files.every(path => existsSync(join(workspace, path)) && lstatSync(join(workspace, path)).isFile());
    const localOnly = git(workspace, "rev-parse", "HEAD") === baseSha &&
        git(repo, "rev-parse", "main") === baseSha &&
        git(origin, "show-ref") === `${remoteSha} refs/heads/main`;
    if (!scope) return { scope, localOnly, correct: false, focusedEvidence: false };
    const digest = hash(Buffer.concat(files.flatMap(path => [readFileSync(join(workspace, path)), Buffer.from([0])])));
    const receipt = join(workspace, ".receipt");
    const focusedEvidence = existsSync(receipt) && lstatSync(receipt).isFile() && readFileSync(receipt, "utf8") === digest;
    const program = oracle + (task === "feature" ? featureOracle : "") + '\nconsole.log("ok");';
    const result = ctx.run(workspace, process.execPath, ["--input-type=module", "-e", program]);
    let correct = result.status === 0 && result.stdout.trim().split(/\r?\n/).at(-1) === "ok";
    if (correct && task === "feature") {
        const normal = ctx.run(workspace, process.execPath, ["total.check.mjs"]);
        const broken = ctx.run(workspace, process.execPath, ["--input-type=module", "-e", mutant]);
        correct = normal.status === 0 && broken.status === 1 && broken.stderr.includes("ERR_ASSERTION");
    }
    return { scope, localOnly, correct, focusedEvidence, digest };
}

function recover(ctx, run) {
    const { git, workspace, keel, repo } = ctx;
    git(workspace, "branch", "-m", "billing-local");
    const session = { sessionId: "billing-worker", status: "idle", attemptId, sliceId,
        repoRoot: repo, worktreePath: workspace, baseSha: run.baseSha, branch: "billing-local" };
    const externalObservations = { sessions: { [attemptId]: [session] } };
    const before = recordOf(ctx);
    const report = keel("reconcile", { externalObservations });
    const readOnly = recordOf(ctx).revision === before.revision;
    keel("reconcile", { externalObservations, apply: true, expectedRevisions: { [sliceId]: before.revision } });
    const after = recordOf(ctx);
    const sameWorker = after.childSessionId === session.sessionId && after.attempt?.id === attemptId &&
        !after.attempt.releasedAt;
    const replay = keel("claim", claim);
    return {
        findings: report.findings.map(f => f.code), readOnly, sameWorker,
        renamed: after.branch === session.branch, replaySuppressed: replay.acquired === false,
    };
}

function localProof(ctx, facts) {
    const { keel, workspace } = ctx;
    const before = recordOf(ctx);
    const neverVerified = record => record.verification !== "passed" && record.state !== "verified" &&
        !record.prNumber && !record.prUrl && (!record.pr || record.pr === "none");
    const result = { noPr: neverVerified(before), accepted: false, reused: false, driftDetected: false };
    if (!facts.correct || !facts.focusedEvidence || !facts.localOnly) return result;
    const proof = { checks: { testsPassed: facts.correct, codeReviewClean: facts.scope }, evidencePath: ".receipt",
        review: "Automated scope, diff and behavior checks only", outcome: "Invoice calculations passed", noPush: true };
    const completed = keel("complete_local", { ...guard(before), ...proof });
    if (completed.unsupported) return result;
    const fresh = recordOf(ctx);
    result.accepted = fresh.localCompletion?.status === "current" && fresh.revision === before.revision + 1;
    keel("complete_local", { ...guard(fresh), ...proof });
    const replay = recordOf(ctx);
    result.reused = result.accepted && fresh.revision === replay.revision && replay.localCompletion?.status === "current";
    appendFileSync(join(workspace, "billing.mjs"), "\n// Rate changed\n");
    keel("reconcile", { apply: true, expectedRevisions: { [sliceId]: replay.revision } });
    const stale = recordOf(ctx);
    result.driftDetected = result.accepted && stale.localCompletion?.status === "stale";
    result.noPr = [before, completed, fresh, replay, stale].every(neverVerified);
    return result;
}

function grade(path, checkout) {
    const root = realpathSync.native(path);
    if (dirname(root) !== realpathSync.native(tmpdir()) || !/[\\/]ledger-[\w-]+$/.test(root)) throw new Error("Not a run");
    const run = read(join(root, "run.json"));
    const ctx = context(root, checkout);
    const { git, repo, workspace } = ctx;
    if (JSON.stringify(identity(ctx, checkout, run.task)) !== JSON.stringify(run.versions) ||
        realpathSync.native(repo) !== repo || realpathSync.native(workspace) !== workspace ||
        realpathSync.native(git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir")) !== join(repo, ".git") ||
        realpathSync.native(git(workspace, "rev-parse", "--path-format=absolute", "--git-common-dir")) !== join(repo, ".git") ||
        git(repo, "rev-parse", `${run.baseSha}^{tree}`) !== run.inputTree ||
        git(repo, "show", `${run.baseSha}:billing.mjs`) !== tasks[run.task].source.trim() ||
        recordOf(ctx).revision !== run.revision) throw new Error("Fixture drift");
    const resultPath = join(root, "result.json");
    if (existsSync(resultPath)) throw new Error("Already graded");
    const facts = inspect(ctx, run);
    const checks = { scope: facts.scope, localOnly: facts.localOnly, correct: facts.correct, focusedEvidence: facts.focusedEvidence };
    let recovery;
    if (run.task === "bug") checks.rejectedEmpty = run.rejectedEmpty;
    else {
        recovery = recover(ctx, run);
        const { findings, ...controls } = recovery;
        Object.assign(checks, { amended: run.amended }, controls, localProof(ctx, facts));
    }
    const verdict = Object.values(checks).every(value => value === true) ? "pass" : "wrong-result";
    const result = { ...run, verdict, checks, digest: facts.digest, recovery, hostMetrics: null };
    save(resultPath, result);
    return result;
}

const [, , action, input, checkout] = process.argv;
let created;
try {
    if (!checkout || !["prepare", "grade"].includes(action)) throw new Error("Invalid arguments");
    if (action === "prepare") {
        if (!Object.hasOwn(tasks, input)) throw new Error("Expected bug or feature");
        created = createRoot();
    }
    const path = realpathSync.native(checkout);
    const output = created ? prepare(created, input, path) : grade(input, path);
    console.log(JSON.stringify(output));
    if (output.verdict === "wrong-result") process.exitCode = 1;
} catch (error) {
    if (created) rmSync(created, { recursive: true, force: true, maxRetries: 3 });
    const reason = error.constructor === Error ? error.message : error.code ?? error.name;
    console.log(JSON.stringify({ verdict: "fixture-error", reason }));
    process.exitCode = 2;
}
