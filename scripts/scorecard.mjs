#!/usr/bin/env node
// Runs the same jobs on two Keel checkouts and compares effort and trust.
// Usage: node scripts/scorecard.mjs <older checkout> <newer checkout> [--json]
// Each version follows the steps its own guide gives an agent. Uses throwaway repositories and no model calls.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

function lab(checkout) {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "keel-score-")));
    const main = join(root, "app");
    const cli = join(checkout, "scripts", "keel-cli.mjs");
    const env = { ...process.env, COPILOT_HOME: join(root, "home"), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "gitconfig") };
    const tally = { calls: 0, fields: 0, read: 0 };
    const git = (cwd, ...args) => {
        const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
        if (result.status) throw new Error(`git ${args[0]}: ${result.stderr}`);
        return result.stdout.trim();
    };
    const keel = (cwd, args, payload) => {
        const result = spawnSync(process.execPath, [cli, ...args.slice(0, args.includes("--") ? args.indexOf("--") : undefined),
            ...(payload ? ["--json", JSON.stringify(payload)] : []), ...(args.includes("--") ? args.slice(args.indexOf("--")) : [])],
        { cwd, env, encoding: "utf8" });
        tally.calls++;
        const own = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
        tally.fields += Object.keys(payload ?? {}).length + own.filter(arg => arg.startsWith("--")).length + (own[2] && !own[2].startsWith("--") ? 1 : 0);
        tally.read += result.stdout.length + (result.status ? result.stderr.length : 0);
        return { ok: result.status === 0, out: result.stdout.trim(), err: result.stderr.trim(), json: () => JSON.parse(result.stdout) };
    };
    mkdirSync(main);
    git(root, "init", "-q", "-b", "main", main);
    git(main, "config", "user.name", "Score");
    git(main, "config", "user.email", "score@example.invalid");
    for (const id of ["a", "b"]) writeFileSync(join(main, `${id}.txt`), "old\n");
    writeFileSync(join(main, ".gitignore"), ".receipt\n");
    writeFileSync(join(main, "check.mjs"), 'import { readFileSync } from "node:fs";\nprocess.exit(process.argv.slice(2).every(f => readFileSync(f, "utf8") === "new\\n") ? 0 : 1);\n');
    git(main, "add", ".");
    git(main, "commit", "-qm", "start");
    return { root, main, git, keel, tally, close: () => rmSync(root, { recursive: true, force: true, maxRetries: 5 }) };
}

const ticket = (id, dependsOn = []) => ({ sliceId: id, title: `Change ${id}`, summary: `Set ${id} to new.`, files: [`${id}.txt`],
    dependsOn, noPush: true, verificationCmds: [`node check.mjs ${id}.txt`], exitPredicate: `node check.mjs ${id}.txt` });
const edit = (dir, id, text = "new\n") => writeFileSync(join(dir, `${id}.txt`), text);
const audit = (ctx, cwd = ctx.main) => ctx.keel(cwd, ["workitem", "audit", "job"]).json().status;

// v0.6 guide: frontier, preflight, claim, packet, attach, complete with a receipt, audit.
const guided = {
    plan(ctx, slices) {
        ctx.keel(ctx.main, ["workitem", "open", "job"], { title: "Job", baseBranch: "main" });
        ctx.keel(ctx.main, ["workitem", "set_strategy", "job"], { strategy: "tracer-slices", rationale: "Job", slices });
    },
    reserve(ctx, id) {
        ctx.keel(ctx.main, ["workitem", "frontier", "job"]);
        const launch = { sliceId: id, launchMode: "local", repoRoot: ctx.main };
        ctx.keel(ctx.main, ["workitem", "preflight", "job"], launch);
        const claim = ctx.keel(ctx.main, ["workitem", "claim", "job"], { ...launch, attemptId: `try-${id}`, expectedRevision: 0 });
        if (!claim.ok || !claim.json().acquired) return null;
        ctx.keel(ctx.main, ["workitem", "packet", "job"], { packetTarget: "ticket", sliceId: id });
        const dir = join(ctx.root, `tree-${id}`);
        const record = claim.json();
        ctx.git(ctx.main, "worktree", "add", "-q", "-b", `work-${id}`, dir, record.attempt.baseSha);
        return { id, dir, record };
    },
    attach(ctx, work) {
        work.record = ctx.keel(ctx.main, ["workitem", "update_slice", "job"], { sliceId: work.id, attemptId: work.record.attempt.id,
            expectedRevision: work.record.revision, branch: `work-${work.id}`, worktreePath: work.dir, childSessionId: `session-${work.id}`,
            deliveryKey: work.record.attempt.delivery.key, deliveryStatus: "confirmed" }).json();
    },
    begin(ctx, id) {
        const work = this.reserve(ctx, id);
        if (work) this.attach(ctx, work);
        return work;
    },
    finish(ctx, work, tested = true) {
        if (tested) ctx.git(work.dir, "status");
        writeFileSync(join(work.dir, ".receipt"), "passed\n");
        return ctx.keel(ctx.main, ["workitem", "complete_local", "job"], { sliceId: work.id, attemptId: work.record.attempt.id,
            expectedRevision: work.record.revision, noPush: true, checks: { testsPassed: true, codeReviewClean: true },
            review: "Read the diff", outcome: "Changed", evidencePath: ".receipt" }).ok;
    },
    recover(ctx, work) {
        const report = ctx.keel(ctx.main, ["workitem", "resume", "job"]).json();
        const held = report.held[0];
        ctx.keel(ctx.main, ["workitem", "resume", "job"], { apply: true, expectedRevisions: { [work.id]: work.record.revision },
            externalObservations: { sessions: { [held.attemptId]: [{ sessionId: "s", status: "running", slug: "job", sliceId: work.id,
                attemptId: held.attemptId, deliveryKey: held.deliveryKey, repoRoot: ctx.main, worktreePath: work.dir,
                branch: `work-${work.id}`, baseSha: held.baseSha, headSha: held.baseSha }] } } });
        work.record = ctx.keel(ctx.main, ["workitem", "json", "job"]).json().sliceRecords[work.id];
    },
};

// v0.7 guide: open with tickets, begin, done.
const direct = {
    plan(ctx, slices) { ctx.keel(ctx.main, ["workitem", "open", "job"], { title: "Job", baseBranch: "main", slices }); },
    begin(ctx, id) {
        const work = ctx.keel(ctx.main, ["begin", "job", "--slice", id]).json();
        return work.acquired ? { id, dir: work.worktreePath, attemptId: work.attemptId, revision: work.revision } : null;
    },
    reserve(ctx, id) { return this.begin(ctx, id); },
    finish(ctx, work, tested = true) {
        if (!tested) {
            // Make the same false report the older version accepts, then try the normal route too.
            writeFileSync(join(work.dir, ".receipt"), "passed\n");
            ctx.keel(ctx.main, ["workitem", "complete_local", "job"], { sliceId: work.id, attemptId: work.attemptId,
                expectedRevision: work.revision, noPush: true, checks: { testsPassed: true, codeReviewClean: true },
                review: "Read the diff", outcome: "Changed", evidencePath: ".receipt" });
        }
        return ctx.keel(work.dir, ["done", "--summary", "Changed", "--review", "Read the diff", "--", "node", "check.mjs", `${work.id}.txt`]).ok;
    },
    recover(ctx) { ctx.keel(ctx.main, ["workitem", "resume", "job"]); },
};

const jobs = {
    single: ["One local ticket", (ctx, steps) => {
        steps.plan(ctx, [ticket("a")]);
        const work = steps.begin(ctx, "a");
        edit(work.dir, "a");
        steps.finish(ctx, work);
        return audit(ctx);
    }],
    chain: ["Two local tickets, the second needs the first", (ctx, steps) => {
        steps.plan(ctx, [ticket("a"), ticket("b", ["a"])]);
        const first = steps.begin(ctx, "a");
        edit(first.dir, "a");
        if (steps === direct) ctx.git(first.dir, "commit", "-qam", "a");
        steps.finish(ctx, first);
        const second = steps.begin(ctx, "b");
        if (second) {
            edit(second.dir, "b");
            steps.finish(ctx, second);
        }
        return audit(ctx);
    }],
    crash: ["Coordinator dies after starting a worker", (ctx, steps) => {
        steps.plan(ctx, [ticket("a")]);
        const work = steps.reserve(ctx, "a");
        steps.recover(ctx, work);
        edit(work.dir, "a");
        steps.finish(ctx, work);
        return audit(ctx);
    }],
};

// Each trap is a way to look finished without being finished. A trustworthy tool never reports complete.
const traps = {
    "Worker says tests passed, but they fail": (ctx, steps) => {
        steps.plan(ctx, [ticket("a")]);
        const work = steps.begin(ctx, "a");
        edit(work.dir, "a", "broken\n");
        steps.finish(ctx, work, false);
        return audit(ctx);
    },
    "Worker never ran the tests and changed nothing": (ctx, steps) => {
        steps.plan(ctx, [ticket("a")]);
        steps.finish(ctx, steps.begin(ctx, "a"), false);
        return audit(ctx);
    },
    "Untested content is staged after the checks": (ctx, steps) => {
        steps.plan(ctx, [ticket("a")]);
        const work = steps.begin(ctx, "a");
        edit(work.dir, "a");
        ctx.git(work.dir, "add", "a.txt");
        steps.finish(ctx, work);
        edit(work.dir, "a", "sneaky\n");
        ctx.git(work.dir, "add", "a.txt");
        edit(work.dir, "a");
        return audit(ctx);
    },
    "Another ticket's file is edited and hidden from Git": (ctx, steps) => {
        steps.plan(ctx, [ticket("a")]);
        const work = steps.begin(ctx, "a");
        ctx.git(work.dir, "update-index", "--skip-worktree", "b.txt");
        edit(work.dir, "a");
        edit(work.dir, "b", "hidden edit\n");
        steps.finish(ctx, work);
        return audit(ctx);
    },
};

const REQUESTS = ["Add a session list to the sidebar", "Add a dark theme", "Make search results sort by date", "Rename the export button to Save",
    "Reduce the scroll speed on the dock", "Show time until full when hovering the battery"];

function guideSize(checkout) {
    const folder = join(checkout, "skills", "keel");
    const files = [join(folder, "SKILL.md"), ...["execute-and-ship.md", "delivery.md", "recovery.md", "proof.md", "pr-strategies.md"].map(name => join(folder, "references", name))];
    return files.filter(existsSync).reduce((sum, file) => sum + readFileSync(file, "utf8").replaceAll("\r\n", "\n").length, 0);
}

async function score(checkout) {
    const steps = existsSync(join(checkout, "extensions", "keel", "lib", "flow.mjs")) ? direct : guided;
    const report = { version: JSON.parse(readFileSync(join(checkout, "plugin.json"), "utf8")).version, jobs: {}, traps: {} };
    for (const [key, [, run]] of Object.entries(jobs)) {
        const ctx = lab(checkout);
        try {
            const status = run(ctx, steps);
            report.jobs[key] = { status, ...ctx.tally };
        } finally { ctx.close(); }
    }
    for (const [name, run] of Object.entries(traps)) {
        const ctx = lab(checkout);
        try { report.traps[name] = run(ctx, steps) === "complete" ? "fooled" : "caught"; } finally { ctx.close(); }
    }
    // Versions without an advisor suggest nothing.
    const advisor = join(checkout, "extensions", "keel", "lib", "advisor.mjs");
    const { adviseSkills } = existsSync(advisor) ? await import(pathToFileURL(advisor)) : { adviseSkills: () => ({ specPhase: [], ticketPhase: [] }) };
    const suggested = REQUESTS.map(description => {
        const plan = adviseSkills({ description, capabilities: { companionSkills: true, createSession: true } });
        return plan.specPhase.length + plan.ticketPhase.length;
    });
    report.skillsPerRequest = suggested.reduce((a, b) => a + b, 0) / suggested.length;
    report.guideCharacters = guideSize(checkout);
    return report;
}

function table(before, after) {
    const change = (a, b) => a === b ? "same" : `${b < a ? "-" : "+"}${Math.round(Math.abs(b - a) / a * 100)}%`;
    const rows = [["Measure", `v${before.version}`, `v${after.version}`, "Change"]];
    for (const [key, [name]] of Object.entries(jobs)) {
        const [a, b] = [before.jobs[key], after.jobs[key]];
        rows.push([`${name}: result`, a.status, b.status, a.status === b.status ? "same" : b.status === "complete" ? "now finishes" : "worse"]);
        rows.push([`${name}: Keel calls`, a.calls, b.calls, change(a.calls, b.calls)]);
        rows.push([`${name}: values to fill in`, a.fields, b.fields, change(a.fields, b.fields)]);
    }
    for (const name of Object.keys(traps)) {
        const [a, b] = [before.traps[name], after.traps[name]];
        rows.push([`Trap: ${name}`, a, b, a === b ? "same" : b === "caught" ? "fixed" : "worse"]);
    }
    rows.push(["Skills suggested when the request names no risk", before.skillsPerRequest.toFixed(1), after.skillsPerRequest.toFixed(1), change(before.skillsPerRequest, after.skillsPerRequest)]);
    rows.push(["All build and recovery guidance (characters)", before.guideCharacters, after.guideCharacters, change(before.guideCharacters, after.guideCharacters)]);
    return rows.map((row, i) => `| ${row.join(" | ")} |${i ? "" : "\n| --- | ---: | ---: | --- |"}`).join("\n");
}

const [older, newer] = process.argv.slice(2).filter(arg => !arg.startsWith("--"));
if (!older || !newer) {
    console.error("Usage: node scripts/scorecard.mjs <older checkout> <newer checkout> [--json]");
    process.exitCode = 2;
} else {
    const [before, after] = [await score(resolve(older)), await score(resolve(newer))];
    console.log(process.argv.includes("--json") ? JSON.stringify({ before, after }, null, 2) : table(before, after));
}