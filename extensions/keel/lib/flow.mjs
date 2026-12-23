import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { canonicalComparePath, isValidSlug, runCommand } from "./command.mjs";
import { isPlanned, missingChecks, plannedChecks, runCheck, showCommand } from "./checks.mjs";
import { auditCarve } from "./carve.mjs";
import { fingerprintLocal, untestedInCommit } from "./evidence.mjs";
import { localBase, outsideChanges } from "./local-delivery.mjs";
import {
    amendOwnership, buildHandoffPacket, claimSlice, computeWorkstreamFrontier, getWorkstream, locateWorker, recordCheckRun, recordTestResult, recordTestStart,
    recordWorkerEvidence, releaseSlice, resumeWorkstream, updateSliceStatus,
} from "./store.mjs";
import { checkReport, describeMissing, missingTests } from "./proof.mjs";
import { keelCommand, renderTestBrief } from "./ticket.mjs";
import { redact } from "./request.mjs";
import { resolveRepoTopology, resolveSiblingWorktreePath } from "./topology.mjs";
import { passesWithoutChange, weakNote } from "./weak-check.mjs";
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
    const open = record.testing?.[testId]?.digest === digest ? record.testing[testId] : null;
    if (run && !open) throw new Error(`Start with: test ${testId}. Then start the job and save it with --run.`);
    if (item.deployed && (headSha === baseSha || (await untestedInCommit({ cwd: checkout, slice, manifest })).length)) {
        throw new Error("Commit your changes first. A deployed build is matched to its commit.");
    }
    const saved = redact(run ?? open?.run ?? "") || undefined;
    await recordTestStart({ ...target, testId, digest, headSha: open?.headSha ?? headSha, run: saved });
    if (run) return `Saved. After a restart, Keel shows this job so its result can be collected: ${saved}`;
    const evidenceDir = join(storeDir, "evidence", slice.sliceId);
    mkdirSync(evidenceDir, { recursive: true });
    return renderTestBrief({ ws, slice, item, checkout, headSha: open?.headSha ?? headSha, evidenceDir, run: saved,
        guide: existsSync(join(checkout, TESTING_GUIDE)) ? TESTING_GUIDE : null });
}

/** Records what a test found. Only a pass with evidence, on unchanged code, counts. */
export async function proveWork({ cwd = process.cwd(), testId, ...report } = {}) {
    const { item, digest, record, target } = await testTarget(cwd, testId);
    const { entry, files } = checkReport({ item, digest, report, cwd, started: record.testing?.[testId] });
    await recordTestResult({ ...target, entry, files });
    return { ...entry, message: entry.result === "pass" ? `Recorded: ${testId} passed.`
        : `Recorded: ${testId} ${entry.result === "fail" ? "failed" : "is unclear"}. The ticket cannot finish until a new test of it passes.` };
}

/** Runs one check in the ticket's checkout and records what happened. */
export async function checkWork({ cwd = process.cwd(), argv, timeoutMs, echo } = {}) {
    if (!argv?.length) throw new Error("Pass the check after --, for example: check -- node --test");
    const { ws, slice, record, checkout, baseSha } = await readyToTest(cwd);
    const source = () => fingerprintLocal({ cwd: checkout, slice, baseSha });
    const { digest: before } = await source();
    const result = await runCheck(argv, { cwd: checkout, timeoutMs, echo });
    const after = await source();
    const changed = after.digest !== before;
    const run = { argv, exitCode: result.exitCode, digest: changed ? null : before, durationMs: result.durationMs, planned: isPlanned(slice, argv) };
    if (run.planned && result.exitCode === 0 && !changed) {
        // A failure earlier in this ticket already shows the check can tell the difference.
        const earlier = (record.runs ?? []).filter(item => showCommand(item.argv) === showCommand(argv));
        const known = earlier.some(item => item.exitCode) ? false : earlier.find(item => item.digest === before && item.weak !== undefined)?.weak;
        run.weak = known ?? await passesWithoutChange({ argv, checkout, slice, manifest: after.manifest, baseSha, durationMs: result.durationMs });
    }
    const log = [`Command: ${showCommand(argv)}`, `Exit code: ${result.exitCode ?? "timed out"}`, `Source: ${before}`, "", result.output].join("\n");
    await recordCheckRun({ cwd, slug: ws.slug, sliceId: slice.sliceId, attemptId: record.attempt.id, run, log });
    return { ...run, passed: result.exitCode === 0 && !changed, changedSource: changed, timedOut: result.timedOut };
}

export function describeCheck({ argv, exitCode, timedOut, changedSource, planned, durationMs, weak }) {
    const name = showCommand(argv);
    if (timedOut) return `Timed out: ${name}`;
    if (exitCode !== 0) return `Failed (exit ${exitCode}): ${name}`;
    if (changedSource) return `${name} passed but changed your ticket's files, so the result describes older code. Run it again.`;
    return `Passed in ${(durationMs / 1000).toFixed(1)}s: ${name}${planned ? "" : " (extra check, not in the plan)"}${weak ? `\n${weakNote(argv)}` : ""}`;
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
    }
    const found = await locateWorker({ cwd });
    await requireReady(found);
    const { ws, slice, record, checkout, storeDir } = found;
    const baseSha = await testedBase(found);
    const { digest } = await fingerprintLocal({ cwd: checkout, slice, baseSha });
    const waiting = missingChecks(slice, record.runs, digest);
    const untested = missingTests(slice, record, digest, storeDir);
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
        const { status } = await resumeWorkstream({ cwd, slug: ws.slug, action: "audit" });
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
