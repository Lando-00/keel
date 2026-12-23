import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { canonicalComparePath, isValidSlug, runCommand } from "./command.mjs";
import { isPlanned, missingChecks, plannedChecks, runCheck, showCommand } from "./checks.mjs";
import { auditCarve } from "./carve.mjs";
import { changedObjects, fingerprintLocal, untestedInCommit } from "./evidence.mjs";
import { localBase, outsideChanges } from "./local-delivery.mjs";
import {
    amendOwnership, buildHandoffPacket, claimSlice, computeWorkstreamFrontier, getWorkstream, locateWorker, recordCheckRun, recordRecheck, recordTestResult, recordTestStart, recordTogether, recordTogetherFailed, missingFromCommit, planInForce,
    recordWorkerEvidence, releaseSlice, resumeWorkstream, ticketsToRecheck, updateSliceStatus,
} from "./store.mjs";
import { checkReport, describeMissing, missingTests, savedJobs, stillOpen } from "./proof.mjs";
import { keelCommand, renderTestBrief } from "./ticket.mjs";
import { redact } from "./request.mjs";
import { resolveRepoTopology, resolveSiblingWorktreePath } from "./topology.mjs";
import { failedToLoad, isTestFile, passesWithoutChange, UNLOADED, unloadedNote, weakNote } from "./weak-check.mjs";
import { ensureWorktree } from "./worktree.mjs";

async function git(cwd, ...args) {
    const result = await runCommand("git", ["--no-optional-locks", ...args], { cwd });
    return result.ok ? result.stdout.trim() : null;
}

const WAITING = {
    dependency: "waits for another ticket",
    capacity: "waits for a free worker slot",
    resource: "shares files or a resource with a running ticket",
    stale: "needs its target branch refreshed",
    parked: "is parked",
    planning_only: "belongs to a planning-only workstream",
    manual_continuation: "has an open PR that needs manual work",
    unknown: "has an unclear record or no file list",
};

function explain(item, plan) {
    const reason = `${item.sliceId} ${WAITING[item.reason] ?? item.reason}`;
    if (!item.waitingOn?.length) return `${reason}.`;
    const slices = new Map(plan.slices.map(s => [s.sliceId, s]));
    const local = item.waitingOn.filter(id => slices.get(id)?.noPush);
    if (local.length === item.waitingOn.length && item.waitingOn.length > 1) {
        return `${item.sliceId} needs ${local.join(" and ")} together. Ask the user to merge those finished local branches into the base branch, then begin again.`;
    }
    return `${reason}: ${item.waitingOn.join(", ")}.`;
}

// Workstream and ticket names can join into the same folder name, so never adopt an existing checkout.
async function freeName(topology, wanted) {
    const taken = async name => existsSync(resolveSiblingWorktreePath(topology, name)) ||
        await git(topology.mainRepoRoot, "rev-parse", "--verify", "--quiet", `refs/heads/keel/${name}`) !== null;
    const base = isValidSlug(wanted) ? wanted : wanted.slice(0, 50);
    return isValidSlug(wanted) && !await taken(wanted) ? wanted : `${base.slice(0, 50)}-${randomBytes(3).toString("hex")}`;
}

const LOST_RACE = /stale expectedRevision|is not ready to claim|Can only claim planned work|worker checkout already reserved|already exists on branch|Stale revision/;

/**
 * Reserves the next ready ticket, prepares its checkout and returns the worker's instructions.
 * `checkout: "host"` leaves the checkout to the App and has the worker run `start` there.
 */
export async function beginSlice(request = {}) {
    for (let tries = 1; ; tries++) {
        try {
            return await beginOnce(request);
        } catch (error) {
            // Another agent took this ticket first. Look again rather than report bookkeeping.
            if (tries === 6 || !LOST_RACE.test(error.message)) throw error;
        }
    }
}

async function beginOnce({ cwd = process.cwd(), slug, sliceId, checkout = "keel", adapter, externalObservations } = {}) {
    if (!["keel", "host"].includes(checkout)) throw new Error("Invalid checkout. Use keel or host.");
    const ws = await getWorkstream({ cwd, slug });
    if (!ws?.strategy?.slices?.length) throw new Error("No planned tickets. Use set_strategy first.");
    if (sliceId && !ws.strategy.slices.some(s => s.sliceId === sliceId)) {
        throw new Error(`No ticket '${sliceId}' in '${ws.slug}'. Tickets: ${ws.strategy.slices.map(s => s.sliceId).join(", ")}.`);
    }
    const frontier = await computeWorkstreamFrontier({ cwd, slug: ws.slug, externalObservations, prefer: sliceId });
    const ready = sliceId ? frontier.ready.find(item => item.sliceId === sliceId) : frontier.ready[0];
    if (!ready) {
        const held = frontier.inProgress.filter(item => !sliceId || item.sliceId === sliceId);
        const blocked = frontier.blocked.filter(item => !sliceId || item.sliceId === sliceId);
        return {
            acquired: false, workstream: ws.slug,
            reason: [
                ...held.map(item => `${item.sliceId} is already reserved. Do not start a second worker.`),
                ...blocked.map(item => explain(item, ws.strategy)),
            ].join(" ") || "Nothing is left to start.",
        };
    }
    const id = ready.sliceId;
    const prior = ws.sliceRecords[id];
    const count = (prior?.previousAttempts?.length ?? 0) + (prior?.attempt ? 2 : 1);
    const attemptId = `${id}-${count}-${randomBytes(3).toString("hex")}`;
    const topology = await resolveRepoTopology(cwd);
    const name = await freeName(topology, `${ws.strategy.slices.length > 1 ? `${ws.slug}-${id}` : ws.slug}${count > 1 ? `-${count}` : ""}`);
    const worktreePath = checkout === "keel" ? resolveSiblingWorktreePath(topology, name) : undefined;
    const claim = await claimSlice({
        cwd, slug: ws.slug, sliceId: id, attemptId, expectedRevision: prior?.revision ?? 0,
        launchMode: "local", worktreePath, adapter, externalObservations,
    });
    if (!claim.acquired) {
        return { acquired: false, workstream: ws.slug, sliceId: id, reason: `${claim.preflight.problems.join("; ")}.` };
    }
    let record = claim;
    if (checkout === "keel") {
        try {
            const tree = await ensureWorktree({ cwd, slug: name, branch: `keel/${name}`, baseRef: claim.attempt.baseSha });
            if (tree.status === "reused") throw new Error(`'${tree.path}' already exists on branch '${tree.branch}'.`);
            record = await updateSliceStatus({ cwd, slug: ws.slug, sliceId: id, attemptId, expectedRevision: claim.revision,
                worktreePath: tree.path, branch: tree.branch });
        } catch (error) {
            await releaseSlice({ cwd, slug: ws.slug, sliceId: id, attemptId, expectedRevision: claim.revision, spawnFailed: true });
            throw new Error(`Could not prepare a checkout for '${id}', so its reservation was released. ${error.message}`);
        }
    }
    return {
        acquired: true, workstream: ws.slug, sliceId: id, attemptId, revision: record.revision,
        worktreePath: record.worktreePath ?? null, branch: record.branch ?? null,
        ticket: await buildHandoffPacket({ cwd, slug: ws.slug, target: "ticket", sliceId: id }),
    };
}

/** Links the checkout a host made for a worker. Safe to repeat. */
export async function startWorker({ cwd = process.cwd(), attemptId, sessionId } = {}) {
    if (!attemptId) throw new Error("Pass the attempt ID from your ticket: start <attempt>.");
    const { ws, slice, record, checkout } = await locateWorker({ cwd, attemptId });
    if (!record.attempt.workerReady || (sessionId && !record.childSessionId)) {
        const branch = await git(checkout, "symbolic-ref", "--quiet", "--short", "HEAD");
        if (!branch) throw new Error("This checkout is not on a branch. Create one at the ticket's starting commit, then start again.");
        try {
            await updateSliceStatus({ cwd, slug: ws.slug, sliceId: slice.sliceId, attemptId, expectedRevision: record.revision,
                worktreePath: checkout, branch, childSessionId: sessionId,
                ...(record.attempt.delivery?.status === "confirmed" ? {}
                    : { deliveryKey: record.attempt.delivery?.key, deliveryStatus: "confirmed" }) });
        } catch (error) {
            const hint = /inputs differ/.test(error.message) ? " Run git stash, start again, then git stash pop."
                : /HEAD differs/.test(error.message) ? ` Move this branch to ${record.attempt.baseSha} before editing.` : "";
            throw new Error(`${error.message}${hint}`);
        }
    } else if (canonicalComparePath(record.worktreePath) !== canonicalComparePath(checkout)) {
        throw new Error(`This ticket already belongs to '${record.worktreePath}'.`);
    }
    return buildHandoffPacket({ cwd, slug: ws.slug, target: "ticket", sliceId: slice.sliceId });
}

// A branch rebased onto a newer target is tested against that target.
async function testedBase(found) {
    const { ws, slice, record, checkout } = found;
    const pinned = record.baseSha ?? record.attempt.baseSha;
    if (slice.noPush) return localBase({ cwd: checkout, record, baseBranch: ws.baseBranch });
    const target = record.targetBranch ?? record.attempt.baseBranch;
    const tip = await git(checkout, "rev-parse", "--verify", `refs/heads/${target}^{commit}`);
    if (!tip || tip === pinned) return pinned;
    const rebased = await runCommand("git", ["merge-base", "--is-ancestor", tip, "HEAD"], { cwd: checkout });
    if (rebased.ok) return tip;
    throw new Error(`${target} moved from ${pinned.slice(0, 7)} to ${tip.slice(0, 7)}. Rebase onto ${target}, then run the checks again.`);
}

async function requireReady(found) {
    if (found.record.attempt.workerReady === false) {
        throw new Error(`Link this checkout first: ${keelCommand(`start ${found.record.attempt.id}`)}`);
    }
}

/** Adds files to the ticket that owns this checkout. */
export async function ownFiles({ cwd = process.cwd(), files, reason, ...options } = {}) {
    if (!files?.length || !reason?.trim()) throw new Error('Name the files and why: own src/extra.mjs --reason "The change needs it"');
    const { ws, slice, record } = await locateWorker({ cwd });
    return amendOwnership({ ...options, cwd, slug: ws.slug, sliceId: slice.sliceId, attemptId: record.attempt.releasedAt == null ? record.attempt.id : undefined,
        expectedRevision: record.revision, files, reason });
}

/** Finds the ticket in this checkout, and refuses if the checkout holds changes that are not its own. */
async function readyToTest(cwd) {
    const found = await locateWorker({ cwd });
    await requireReady(found);
    const { slice, checkout } = found;
    const baseSha = await testedBase(found);
    const outside = await outsideChanges(checkout, slice, baseSha);
    if (outside.length) {
        throw new Error(`These changes are outside your ticket: ${outside.join(", ")}. Undo them, or claim a file you need with: ${keelCommand(`own <file> --reason "<why>"`)}`);
    }
    return { ...found, baseSha };
}

// The same words can name another program in another folder, so checks always run from one place.
function requireTop(cwd, checkout) {
    if (canonicalComparePath(cwd) === canonicalComparePath(checkout)) return;
    throw new Error(`Checks run from the top of the checkout: ${checkout}. Run this there. To test one package, name it in the command, for example npm --prefix pkg test.`);
}

const TESTING_GUIDE = "docs/agents/testing.md";

async function testTarget(cwd, testId) {
    const found = await readyToTest(cwd);
    const { slice, record, checkout, baseSha } = found;
    const items = slice.prove ?? [];
    const item = items.find(entry => entry.id === testId);
    if (!item) {
        throw new Error(items.length ? `This ticket has no test '${testId ?? ""}'. Its tests: ${items.map(entry => entry.id).join(", ")}.`
            : "This ticket needs no agent test. Use check for commands.");
    }
    const { digest, manifest } = await fingerprintLocal({ cwd: checkout, slice, baseSha });
    return { ...found, item, digest, manifest, headSha: await git(checkout, "rev-parse", "HEAD"),
        target: { cwd, slug: found.ws.slug, sliceId: slice.sliceId, attemptId: record.attempt.id } };
}

/** Pins the current code and returns a brief that works for this agent or a fresh one. `run` saves a job to collect later. */
export async function startTest({ cwd = process.cwd(), testId, run } = {}) {
    const { ws, slice, record, item, digest, manifest, headSha, checkout, storeDir, baseSha, target } = await testTarget(cwd, testId);
    const open = stillOpen(record.testing?.[testId], item, { digest, headSha }) ? record.testing[testId] : null;
    if (run && !open) throw new Error(`Start with: test ${testId}. Then start the job and save it with --run.`);
    if (item.deployed && (headSha === baseSha || (await untestedInCommit({ cwd: checkout, slice, manifest })).length)) {
        throw new Error("Commit your changes first. A deployed build is matched to its commit.");
    }
    const saved = run ? redact(run) : undefined;
    const { testing } = await recordTestStart({ ...target, testId, what: item.what, by: item.by, deployed: item.deployed, digest, headSha: open?.headSha ?? headSha, run: saved });
    if (run) return `Saved. After a restart, Keel shows this job so its result can be collected: ${saved}`;
    const evidenceDir = join(storeDir, "evidence", slice.sliceId);
    mkdirSync(evidenceDir, { recursive: true });
    return renderTestBrief({ ws, slice, item, checkout, headSha: open?.headSha ?? headSha, evidenceDir, jobs: savedJobs(testing[testId]),
        guide: existsSync(join(checkout, TESTING_GUIDE)) ? TESTING_GUIDE : null });
}

/** Records what a test found. Only a pass with evidence, on unchanged code, counts. */
export async function proveWork({ cwd = process.cwd(), testId, ...report } = {}) {
    const { item, digest, headSha, record, target } = await testTarget(cwd, testId);
    const { entry, files } = checkReport({ item, digest, headSha, report, cwd, started: record.testing?.[testId] });
    await recordTestResult({ ...target, entry, files, started: record.testing?.[testId] });
    return { ...entry, message: entry.result === "pass" ? `Recorded: ${testId} passed.`
        : `Recorded: ${testId} ${entry.result === "fail" ? "failed" : "is unclear"}. The ticket cannot finish until a new test of it passes.` };
}

/** Files named in the command that existed before this ticket and that it changed. */
async function editedSince({ named, ...source }) {
    const before = await runCommand("git", ["ls-tree", "-r", "--name-only", "-z", source.baseSha], { cwd: source.cwd });
    const existed = new Set(before.stdout.split("\0"));
    return (await changedObjects(source)).map(([path]) => path).filter(path => named.has(path) && existed.has(path));
}

const testsDigest = manifest => createHash("sha256").update(JSON.stringify(manifest.filter(({ path }) => isTestFile(path)).map(({ path, hash }) => [path, hash]))).digest("hex").slice(0, 16);

/** Runs one check in the ticket's checkout and records what happened. */
export async function checkWork({ cwd = process.cwd(), argv, timeoutMs, echo } = {}) {
    if (!argv?.length) throw new Error("Pass the check after --, for example: check -- node --test");
    const { ws, slice, record, checkout, baseSha } = await readyToTest(cwd);
    requireTop(cwd, checkout);
    const source = () => fingerprintLocal({ cwd: checkout, slice, baseSha });
    const times = manifest => JSON.stringify(manifest.map(({ path }) => lstatSync(join(checkout, path), { throwIfNoEntry: false })?.mtimeMs ?? null));
    const { digest: before, manifest: first } = await source();
    const written = times(first);
    const result = await runCheck(argv, { cwd: checkout, timeoutMs, echo });
    const after = await source();
    const same = (record.runs ?? []).filter(item => showCommand(item.argv) === showCommand(argv));
    const changed = after.digest !== before;
    // Someone may have edited a file and put it back, so the check saw something else. If it happens every time, the check does it.
    const rewrote = !changed && times(after.manifest) !== written;
    const unsettled = rewrote && !same.at(-1)?.rewrote;
    const run = { argv, exitCode: result.exitCode, digest: changed || unsettled ? null : before, durationMs: result.durationMs, planned: isPlanned(slice, argv),
        ...(rewrote ? { rewrote } : {}) };
    // Which version of the tests this was. A failure says nothing about tests written afterwards.
    run.tests = testsDigest(first);
    if (result.exitCode && failedToLoad(result.output)) run.unloaded = true;
    if (run.planned && result.exitCode === 0 && run.digest) {
        // The program or script itself. Later arguments are its data.
        const named = new Set([argv[0], argv.slice(1).find(arg => !arg.startsWith("-")) ?? ""].map(arg => arg.replaceAll("\\", "/").replace(/^\.\//, "")));
        const edited = first.some(({ path }) => named.has(path)) ? await editedSince({ cwd: checkout, slice, manifest: after.manifest, baseSha, named }) : [];
        if (edited.length) run.edited = edited;
        // A failure earlier in this ticket already shows the check can tell the difference, unless the tests changed since.
        const known = !edited.length && same.some(item => item.exitCode && !item.unloaded && item.tests === run.tests) ? false : same.find(item => item.digest === before && item.weak !== undefined)?.weak;
        const compared = known ?? await passesWithoutChange({ argv, checkout, slice, manifest: after.manifest, baseSha, durationMs: result.durationMs });
        if (compared === UNLOADED) run.unloaded = true;
        run.weak = compared === UNLOADED ? null : compared;
    }
    const log = [`Command: ${showCommand(argv)}`, `Exit code: ${result.exitCode ?? "timed out"}`, `Source: ${before}`, "", result.output].join("\n");
    await recordCheckRun({ cwd, slug: ws.slug, sliceId: slice.sliceId, attemptId: record.attempt.id, run, log });
    return { ...run, passed: result.exitCode === 0 && Boolean(run.digest), changedSource: changed, unsettled, timedOut: result.timedOut };
}

export function describeCheck({ argv, exitCode, timedOut, changedSource, planned, durationMs, weak, unloaded, unsettled }) {
    const name = showCommand(argv);
    if (timedOut) return `Timed out: ${name}`;
    if (exitCode !== 0) return `Failed (exit ${exitCode}): ${name}`;
    if (unsettled) return `${name} passed, but some of your ticket's files were written while it ran. Run it again to be sure it tested the final version.`;
    if (changedSource) return `${name} passed but changed your ticket's files, so the result describes older code. Run it again.`;
    return `Passed in ${(durationMs / 1000).toFixed(1)}s: ${name}${planned ? "" : " (extra check, not in the plan)"}${weak ? `\n${weakNote(argv)}` : unloaded ? `\n${unloadedNote}` : ""}`;
}

/** Finishes the ticket using checks Keel saw pass on the current files. */
export async function finishWork({ cwd = process.cwd(), summary, review, limits, argv, timeoutMs, echo } = {}) {
    const missing = [["--summary", summary], ["--review", review]].filter(([, value]) => !value?.trim()).map(([flag]) => flag);
    if (missing.length) throw new Error(`Add ${missing.join(" and ")}. Example: done --summary "Added the toggle" --review "Read the full diff; no unrelated edits"`);
    let note = "";
    if (argv?.length) {
        const check = await checkWork({ cwd, argv, timeoutMs, echo });
        if (!check.passed) return { finished: false, message: describeCheck(check) };
        if (check.weak) note = `\n${weakNote(argv)}`;
        else if (check.unloaded) note = `\n${unloadedNote}`;
    }
    const found = await locateWorker({ cwd });
    await requireReady(found);
    const { ws, slice, record, checkout, storeDir } = found;
    const baseSha = await testedBase(found);
    const { digest } = await fingerprintLocal({ cwd: checkout, slice, baseSha });
    const waiting = missingChecks(slice, record.runs, digest);
    const untested = missingTests(slice, record, digest, { storeDir, headSha: await git(checkout, "rev-parse", "HEAD") });
    const run = record.runs?.findLast(item => item.exitCode === 0 && item.digest === digest);
    const test = record.tests?.findLast(item => item.result === "pass" && item.digest === digest);
    if (waiting.length || untested.length || !(run || (slice.prove?.length && test))) {
        const list = waiting.length || untested.length ? waiting : plannedChecks(slice).length ? plannedChecks(slice) : [["<your check>"]];
        const steps = [...list.map(item => keelCommand(`check -- ${showCommand(item)}`)),
            ...untested.map(item => `${keelCommand(`test ${item.id}`)}\n  ${describeMissing(item)}`)];
        return { finished: false, message: `Not finished. These have not passed on the current files:\n${steps.join("\n")}` };
    }
    const guard = { cwd, slug: ws.slug, sliceId: slice.sliceId, expectedRevision: record.revision };
    const carved = slice.carveRequired || record.carveRequired || ws.carveSummary?.plannedSlices.includes(slice.sliceId);
    let carveChecks = {};
    if (carved) {
        if (await git(checkout, "status", "--porcelain")) return { finished: false, message: "Commit your changes so the prototype split can be checked, then run done again." };
        const audit = await auditCarve({ cwd: checkout, slug: ws.slug, mode: "slice", sliceId: slice.sliceId, baseRef: baseSha });
        if (!audit.ok) {
            const problems = [
                ...audit.missingAssignedFiles.map(item => `missing ${item}`),
                ...audit.partialOrModifiedHunks.filter(item => !item.splitAcrossSlices).map(item => `changed ${item.hunkId} (${item.path})`),
                ...audit.unexpectedOverlapFiles.map(item => `belongs to another ticket: ${item}`),
            ];
            return { finished: false, message: `This ticket does not match its share of the prototype:\n${problems.join("\n")}` };
        }
        carveChecks = { carveAuditClean: true };
    }
    if (slice.noPush) {
        const done = await recordWorkerEvidence({ ...guard, action: "complete_local", attemptId: record.attempt.id, noPush: true,
            checks: { testsPassed: true, codeReviewClean: true, ...carveChecks },
            review, outcome: summary, limits, evidenceRoot: "keel", evidencePath: run?.receipt ?? test.receipt.path });
        const { status, untestedTogether } = await resumeWorkstream({ cwd, slug: ws.slug, action: "audit" });
        if (untestedTogether) note += `\nThe tickets passed separately, not together. Once their work is on one branch, run this there: ${keelCommand(`verify ${ws.slug}`)}`;
        const empty = await git(checkout, "rev-parse", "HEAD") === done.localCompletion.baseSha && !await git(checkout, "status", "--porcelain");
        const saved = done.localCompletion.headSha ? "committed" : "not committed";
        return { finished: true, record: done, message: `Finished ${slice.sliceId}. Workstream: ${status}. The work is ${saved} on ${record.branch} in ${checkout}. Nothing was pushed, and ${ws.baseBranch} is unchanged.${empty ? " Note: this ticket changed no files." : ""}${note}` };
    }
    const dirty = await git(checkout, "status", "--porcelain");
    if (dirty) return { finished: false, message: `Commit your changes on this branch, then run done again. The passing checks still count.\n${dirty}` };
    const headSha = await git(checkout, "rev-parse", "HEAD");
    if (headSha === baseSha) return { finished: false, message: "This branch has no commits yet. Commit your changes, then run done again." };
    const active = record.attempt.releasedAt == null;
    const done = await updateSliceStatus({ ...guard, attemptId: active ? record.attempt.id : undefined, coordinator: !active,
        targetBranch: record.targetBranch ?? record.attempt.baseBranch, baseSha, headSha, state: "verified", workerFinished: active || undefined,
        checks: { testsPassed: true, codeReviewClean: true, ...carveChecks }, notes: `${summary} Reviewed: ${review}` });
    return { finished: true, record: done, message: `Finished ${slice.sliceId} at ${headSha.slice(0, 7)}. Ready for a PR from ${record.branch} into ${done.targetBranch}.${note}` };
}

/** Runs every ticket's checks on one checkout that holds all their work, and records that they pass together. */
export async function verifyTogether({ cwd = process.cwd(), slug, review, timeoutMs, echo } = {}) {
    let ws = await getWorkstream({ cwd, slug });
    if (!ws?.strategy?.slices?.length) throw new Error("No planned tickets to verify.");
    const { currentCheckoutRoot: checkout } = await resolveRepoTopology(cwd);
    requireTop(cwd, checkout);
    const { slices } = ws.strategy, inForce = planInForce(ws);
    const state = async () => [await git(checkout, "rev-parse", "HEAD"), await git(checkout, "status", "--porcelain")];
    const [headSha, dirty] = await state();
    const clean = () => { if (dirty) throw new Error(`Commit or set aside these changes first, so the result belongs to one commit:\n${dirty}`); };
    const runs = new Map();
    const runOnce = async argv => {
        const name = showCommand(argv);
        if (!runs.has(name)) runs.set(name, { argv, ...await runCheck(argv, { cwd: checkout, timeoutMs, echo }) });
        return runs.get(name).exitCode === 0;
    };
    let rechecked = "";
    const old = await ticketsToRecheck({ cwd, ws, headSha });
    if (old.slices.length) {
        clean();
        const names = old.slices.map(slice => slice.sliceId).join(", ");
        const stop = message => ({ passed: false, message });
        if (!old.atTip) return stop(`The checkouts of ${names} are gone, so their work has to be on ${ws.baseBranch}. Run verify at the latest commit of ${ws.baseBranch}.`);
        const asked = old.slices.filter(slice => slice.prove?.length || slice.carveRequired).map(slice => slice.sliceId);
        if (asked.length) return stop(`${asked.join(", ")} also needs an agent's test or a prototype check, which verify cannot repeat. Recreate its checkout at the recorded path and branch, then run done there.`);
        if (!review?.trim()) return stop(`An older Keel finished ${names} without saving which files it tested, and the checkouts are gone. Check that this work is in ${ws.baseBranch}, then run verify again with --review "<what you saw>".`);
        const failed = [];
        for (const argv of new Map(old.slices.flatMap(plannedChecks).map(argv => [showCommand(argv), argv])).values()) if (!await runOnce(argv)) failed.push(showCommand(argv));
        if (failed.length) return stop(`These fail on ${ws.baseBranch}: ${failed.join("; ")}. ${names} stays open.`);
        const [now, left] = await state();
        if (now !== headSha || left) return stop("The checkout changed while the checks ran. Clean it up and run verify again.");
        const open = await recordRecheck({ cwd, checkout, slug: ws.slug, sliceIds: old.slices.map(slice => slice.sliceId), headSha, inForce, review: review.trim(), runs });
        const renewed = old.slices.map(slice => slice.sliceId).filter(id => !open.includes(id));
        rechecked = renewed.length ? `Rechecked on ${ws.baseBranch}: ${renewed.join(", ")}.\n` : "";
        if (open.length) return stop(`${rechecked}${open.join(", ")}: none of its files changed since it started, so its work does not appear to be here. Merge that work first. If it was never meant to change files, recreate its checkout at the recorded path and branch, then run done there.`);
        ws = await getWorkstream({ cwd, slug });
    }
    const unfinished = slices.filter(slice => ws.sliceRecords[slice.sliceId]?.implementation !== "done").map(slice => slice.sliceId);
    if (unfinished.length) return { passed: false, message: `${rechecked}These tickets are not finished: ${unfinished.join(", ")}. Finish them, combine the work, then run verify again.` };
    clean();
    const absent = await missingFromCommit({ cwd, ws, headSha });
    if (absent.length) return { passed: false, message: `This commit does not contain: ${absent.join(", ")}. Commit and merge that work here, then run verify again.` };
    const { evidenceGaps } = await resumeWorkstream({ cwd, slug: ws.slug, action: "audit" });
    const reopened = evidenceGaps.filter(gap => gap.sliceId && ["local_drift", "checks_outdated", "evidence_unreadable", "stale"].includes(gap.reason));
    if (reopened.length) return { passed: false, message: `These tickets need another look first: ${[...new Set(reopened.map(gap => gap.sliceId))].join(", ")}. Their finished version changed, was left out of a merge, or needs a new test.` };
    const agentTests = slices.flatMap(slice => (slice.prove ?? []).map(item => `${slice.sliceId}: ${item.id}`));
    const checks = [...new Map(slices.flatMap(plannedChecks).map(argv => [showCommand(argv), argv])).values()];
    if (!checks.length && !review?.trim()) throw new Error('These tickets have no commands to run together. Test the combined result yourself, then run verify again with --review "<what you saw>".');
    const failed = [];
    for (const argv of checks) if (!await runOnce(argv)) failed.push(showCommand(argv));
    if (failed.length) {
        await recordTogetherFailed({ cwd, slug: ws.slug, headSha, inForce, checks: failed });
        return { passed: false, message: `These fail on the combined work: ${failed.join("; ")}. The workstream stays open until verify passes.` };
    }
    const [now, left] = await state();
    if (now !== headSha || left) return { passed: false, message: "The checkout changed while the checks ran. Clean it up and run verify again." };
    const { together } = await recordTogether({ cwd, slug: ws.slug, headSha, inForce, agentTests,
        // That review was about the renewed tickets. It says nothing about another ticket's test.
        review: rechecked && agentTests.length ? undefined : review?.trim() });
    const passed = rechecked + (checks.length ? `All ${checks.length} checks pass together at ${headSha.slice(0, 7)}.` : `Recorded for ${headSha.slice(0, 7)}.`);
    return { passed: true, message: agentTests.length && !together.review ? `${passed}\nAgent tests were not repeated on the combined work: ${agentTests.join(", ")}. If other tickets could affect them, test again here and run verify with --review "<what you saw>".` : passed };
}
