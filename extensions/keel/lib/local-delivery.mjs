import { existsSync } from "node:fs";
import { join } from "node:path";
import { canonicalComparePath, gitFixed, isValidGitOid, runCommand } from "./command.mjs";
import { pathsOutsideFence } from "./fencing.mjs";
import { missingChecks, showCommand } from "./checks.mjs";
import { describeMissing, missingTests, unproven } from "./proof.mjs";
import { changedObjects, commitHas, fingerprintLocal, formatHandoff, keptReceipt, localEvidence, localEvidenceStatus, ownedDigest, ownedDigestAt, reusableEvidence, retryDecision, treeFiles, untestedInCommit } from "./evidence.mjs";
import { normalizeRecord, transition } from "./state-machine.mjs";
import { keelCommand } from "./ticket.mjs";

export function recordRetry(slice, record, request) {
    const { expectedRevision, attemptId, hypothesis, evidenceDigest } = request;
    const next = transition(record, { type: "update", expectedRevision, attemptId });
    if (evidenceDigest !== undefined && !/^[a-f0-9]{64}$/i.test(evidenceDigest)) {
        throw new Error("Supply a SHA-256 evidence digest or a changed hypothesis.");
    }
    const history = record.retries ?? [];
    const decision = retryDecision({ history, hypothesis, evidenceDigest, maxFixRounds: slice.maxFixRounds });
    if (!decision.allowed) throw new Error(decision.reason);
    return { ...next, retries: [...history, { attemptId, hypothesis, evidenceDigest }] };
}

async function descends(cwd, ancestor, sha) {
    if (!ancestor || !sha) return false;
    if (ancestor === sha) return true;
    if (isValidGitOid(ancestor) && isValidGitOid(sha)) return (await gitFixed(cwd, ["merge-base", "--is-ancestor", ancestor, sha])).ok;
    return (await runCommand("git", ["--no-optional-locks", "merge-base", "--is-ancestor", ancestor, sha], { cwd })).ok;
}

async function rev(cwd, name) {
    const result = await runCommand("git", ["--no-optional-locks", "rev-parse", "--verify", "--quiet", name], { cwd });
    return result.ok ? result.stdout.trim() : null;
}

async function mergeBase(cwd, a, b) {
    const result = await runCommand("git", ["--no-optional-locks", "merge-base", a, b], { cwd });
    return result.ok ? result.stdout.trim() : null;
}

async function sameTree(cwd, a, b) {
    const tree = a && b && await rev(cwd, `${a}^{tree}`);
    return Boolean(tree) && tree === await rev(cwd, `${b}^{tree}`);
}

/** The commit a local ticket's changes are measured from. It follows a rebase or merge onto newer work. */
export async function localBase({ cwd, record, baseBranch }) {
    const pinned = record.attempt.baseSha;
    const parent = record.attempt.baseBranch;
    const stacked = parent !== baseBranch;
    const [head, tip, target] = await Promise.all([rev(cwd, "HEAD^{commit}"),
        rev(cwd, `refs/heads/${parent}^{commit}`), rev(cwd, `refs/heads/${baseBranch}^{commit}`)]);
    const moved = () => new Error(`${parent} changed after this ticket started from it. Rebase onto ${parent} (git rebase --onto ${parent} ${pinned.slice(0, 7)}), then run done again.`);
    let base = await descends(cwd, pinned, head) ? pinned : null;
    if (tip && tip !== pinned) {
        const shared = await mergeBase(cwd, tip, head);
        if (shared === tip && tip !== head) base = tip;
        // A reworded parent commit has the same files, so the work is still built on what was finished.
        else if (stacked && shared !== tip && !await sameTree(cwd, tip, base)) throw moved();
        else if (!stacked && shared !== head && await descends(cwd, base ?? shared, shared)) base = shared;
    }
    if (stacked && target) {
        const shared = await mergeBase(cwd, target, head);
        if (shared !== head && await descends(cwd, base ?? shared, shared)) base = shared;
    }
    if (!base) throw new Error(`This branch is no longer built on ${parent} at ${pinned.slice(0, 7)}. Rebase it onto ${parent}, then run done again.`);
    // Once the branch itself is merged, keep measuring from where the finished work began.
    return record.localCompletion && tip && await descends(cwd, head, tip) ? record.localCompletion.baseSha : base;
}

// Local work may be committed on its own branch. It is never pushed.
function sameCheckout(record, observation) {
    return Boolean(observation?.worktreePath && record.worktreePath && record.branch &&
        canonicalComparePath(observation.worktreePath) === canonicalComparePath(record.worktreePath) &&
        observation.branch === record.branch && !observation.problems?.some(problem => problem !== "missing_target_branch"));
}

/** Says how this exact source was proven: checks Keel saw, tests an agent ran with evidence, or only a report. */
export function checkSource(strategy, slice, record, digest, { storeDir, headSha } = {}) {
    const missing = missingChecks(slice, record.runs, digest);
    const seen = record.runs?.some(run => run.exitCode === 0 && run.digest === digest) === true;
    const untested = missingTests(slice, record, digest, { storeDir, headSha });
    const tested = Boolean(slice.prove?.length) && !untested.length;
    if (!missing.length && !untested.length && (seen || tested)) return seen ? "observed" : "agent";
    if (record.attempt?.preflight?.launchMode === "remote" || (strategy?.proof !== "observed" && !untested.length)) return "reported";
    const commands = [...(strategy?.proof === "observed" ? missing : []).map(argv => `  check -- ${showCommand(argv)}`), ...untested.map(item => `  test ${item.id}   ${describeMissing(item)}`)];
    throw new Error(`Keel has not seen these pass on the current files. Run each with the Keel CLI from the ticket checkout, then finish again:\n${commands.join("\n")}`);
}

// Git skips files marked skip-worktree or assume-unchanged, so compare those directly.
async function hiddenEdits(cwd) {
    const listed = await runCommand("git", ["--no-optional-locks", "ls-files", "-v", "-z"], { cwd });
    if (!listed.ok || listed.stdoutTruncated) throw new Error("Cannot read the Git index. Inspect the checkout.");
    const flagged = listed.stdout.split("\0").filter(line => /^[a-zS] /.test(line)).map(line => line.slice(2))
        .filter(path => existsSync(join(cwd, path)));
    if (!flagged.length) return [];
    const input = flagged.map(path => `${path}\n`).join("");
    const [actual, staged] = await Promise.all([
        runCommand("git", ["hash-object", "--stdin-paths"], { cwd, input }),
        runCommand("git", ["--no-optional-locks", "ls-files", "--stage", "-z"], { cwd }),
    ]);
    const index = new Map(staged.stdout.split("\0").filter(Boolean).map(line => {
        const tab = line.indexOf("\t");
        return [line.slice(tab + 1), line.slice(0, tab).split(" ")[1]];
    }));
    const oids = actual.stdout.trim().split(/\r?\n/);
    if (!actual.ok || oids.length !== flagged.length) return flagged;
    return flagged.filter((path, i) => index.get(path) !== oids[i]);
}

export async function outsideChanges(cwd, slice, baseSha) {
    const paths = [];
    const [hidden, ...listings] = await Promise.all([hiddenEdits(cwd), ...[
        ["diff", "--no-renames", "--name-only", "-z", baseSha, "--"],
        ["ls-files", "-z", "--others", "--exclude-standard"],
    ].map(args => runCommand("git", ["--no-optional-locks", ...args], { cwd }))]);
    for (const result of listings) {
        if (!result.ok || result.stdoutTruncated || result.stdout.includes("\uFFFD") ||
            (result.stdout && !result.stdout.endsWith("\0"))) {
            throw new Error("Cannot establish local file ownership. Inspect the checkout.");
        }
        if (result.stdout) paths.push(...result.stdout.slice(0, -1).split("\0"));
    }
    return pathsOutsideFence(slice, [...new Set([...paths, ...hidden])]);
}

export async function finishLocal(slice, record, observation, request, { strategy, storeDir, baseBranch, needsCommit = [] } = {}) {
    const { attemptId, expectedRevision } = request;
    if (!attemptId || record.attempt?.id !== attemptId || record.revision !== expectedRevision) {
        throw new Error("Another update changed this ticket. Read its current attempt and revision, then finish again.");
    }
    if (record.pr !== "none" || record.verification === "passed") throw new Error("This ticket already has a PR result, so it cannot finish as local work.");
    if (!sameCheckout(record, observation)) {
        const problem = observation?.problems?.length ? ` (${observation.problems.join(", ")})` : "";
        throw new Error(`The ticket's checkout is not on its branch${problem}. Expected ${record.branch ?? "a branch"} in ${record.worktreePath ?? "a linked checkout"}.`);
    }
    const cwd = observation.worktreePath;
    const baseSha = await localBase({ cwd, record, baseBranch });
    const previous = record.localCompletion;
    const proof = await localEvidence({ cwd, storeDir, slice, baseSha, attemptId, proof: request, previous });
    proof.checksSource = checkSource(strategy, slice, record, proof.digest, { storeDir, headSha: observation.headSha });
    // Repeating a finished report is harmless, even beside someone's unrelated edits.
    if (observation.dirty !== false && reusableEvidence(previous, proof)) return record;
    const outside = await outsideChanges(cwd, slice, baseSha);
    if (outside.length) throw new Error(`Local changes outside the file fence: ${outside.join(", ")}`);
    const committed = observation.dirty === false && observation.headSha !== baseSha;
    const { manifest } = await fingerprintLocal({ cwd, slice, baseSha });
    const uncommitted = committed ? await untestedInCommit({ cwd, slice, manifest }) : [];
    proof.files = await changedObjects({ cwd, slice, manifest, baseSha });
    proof.owned = await ownedDigest({ cwd, slice, manifest });
    proof.headSha = committed && !uncommitted.length ? observation.headSha : null;
    if (uncommitted.length) {
        throw new Error(`Git reports nothing to commit, but the commit does not contain the finished version of: ${uncommitted.join(", ")}. Git may be ignoring these files. Commit them (git add -f if needed), or take them out of the ticket.`);
    }
    if (reusableEvidence(previous, proof) && (previous.headSha ?? null) === proof.headSha) return record;
    if (needsCommit.length && !proof.headSha) {
        const files = uncommitted.length ? ` Git is not tracking the finished version of: ${uncommitted.join(", ")}.` : "";
        throw new Error(`${needsCommit.join(", ")} builds on this ticket. Commit the finished files on this branch, then finish again. Do not push.${files}`);
    }
    const next = previous && record.implementation === "done" && record.attempt.releasedAt
        ? { ...record, revision: record.revision + 1 }
        : transition(record, { type: "finish", attemptId, expectedRevision }, { now: new Date().toISOString() });
    const handoff = formatHandoff({
        ...proof, limits: request.limits ?? "Local only, no PR verification", decisions: request.decisions ?? "None reported",
    });
    return normalizeRecord({ ...next, localCompletion: proof, handoff });
}

async function gitLines(cwd, ...args) {
    const result = await runCommand("git", ["--no-optional-locks", ...args], { cwd });
    if (!result.ok || result.stdoutTruncated) throw new Error("Cannot read how this work was merged.");
    return result.stdout.split(args.includes("-z") ? "\0" : "\n").filter(Boolean);
}

/** The merge through which a commit reached a branch, and the merged side that held it. Null when it is on the branch itself. */
async function entry(cwd, sha, branch) {
    const holds = new Set([sha, ...await gitLines(cwd, "rev-list", "--ancestry-path", `${sha}..${branch}`)]);
    const line = (await gitLines(cwd, "rev-list", "--first-parent", "--parents", `${sha}..${branch}`)).findLast(item => holds.has(item.slice(0, item.indexOf(" "))));
    if (!line) return null;
    const [merge, first, ...sides] = line.split(" ");
    return holds.has(first) ? null : { merge, first, side: sides.find(parent => holds.has(parent)) };
}

async function ownedChanges(cwd, slice, from, to) {
    const paths = await gitLines(cwd, "diff", "--no-renames", "--name-only", "-z", from, to, "--");
    const others = new Set(pathsOutsideFence(slice, paths));
    return paths.filter(path => !others.has(path));
}

/**
 * The ticket's files that someone edited by hand in any merge on the way to a branch, or that were back to their old
 * version before they arrived. A merge Git can do alone is not an edit.
 */
export async function editedInMerge(cwd, slice, head, target) {
    const edited = new Set(), arrival = await entry(cwd, head, target);
    if (arrival) {
        const base = (await gitLines(cwd, "merge-base", arrival.first, head))[0];
        const made = await ownedChanges(cwd, slice, base, head), kept = new Set(await ownedChanges(cwd, slice, base, arrival.side));
        for (const path of made) if (!kept.has(path)) edited.add(path);
    }
    for (let step = arrival; step; step = await entry(cwd, head, step.side)) {
        const paths = await ownedChanges(cwd, slice, step.side, step.merge);
        if (!paths.length) continue;
        const auto = await runCommand("git", ["merge-tree", "--write-tree", step.first, step.side], { cwd });
        if (!auto.ok || auto.stdout.trim() !== await rev(cwd, `${step.merge}^{tree}`)) for (const path of paths) edited.add(path);
    }
    return [...edited];
}

async function unownedCommits(cwd, slice, from, to) {
    const changes = await runCommand("git", ["--no-optional-locks", "diff", "--no-renames", "--name-only", "-z", from, to, "--"], { cwd });
    if (!changes.ok || changes.stdoutTruncated) throw new Error("Cannot read the ticket's commits.");
    return pathsOutsideFence(slice, changes.stdout.split("\0").filter(Boolean));
}

/** Tested versions of files from finished tickets that build on this one. */
function laterVersions(ws, slice) {
    const later = new Set([slice.sliceId]);
    for (const id of later) for (const other of ws.strategy.slices) if (other.dependsOn?.includes(id)) later.add(other.sliceId);
    later.delete(slice.sliceId);
    return [...later].map(id => ws.sliceRecords[id]?.localCompletion).filter(done => done?.status === "current").flatMap(done => done.files ?? []);
}

/**
 * The one rule for local work: at some point the branch must hold the ticket's files exactly as tested, or as a later
 * finished ticket tested them. How they got there does not matter, and what happens to them afterwards is separate work.
 */
async function delivered(cwd, ws, slice, done, sha, target) {
    if (sha && await descends(cwd, sha, target)) {
        const step = await entry(cwd, sha, target);
        const paths = step ? await ownedChanges(cwd, slice, sha, step.merge) : [];
        if (!paths.length) return true;
        const later = laterVersions(ws, slice), arrived = await treeFiles(cwd, step.merge);
        if (paths.every(path => later.some(([name, oid]) => name === path && (arrived.get(path) ?? null) === oid))) return true;
    }
    return Boolean(await findDelivered(cwd, ws, slice, done, target));
}

/** Where to start looking for squashed work. A ticket built on another starts from a commit that a squash leaves behind. */
async function searchFrom(cwd, ws, slice, target) {
    const ids = new Set([slice.sliceId]);
    for (const id of ids) {
        const base = ws.sliceRecords[id]?.localCompletion?.baseSha;
        if (base && await descends(cwd, base, target)) return base;
        for (const parent of ws.strategy.slices.find(item => item.sliceId === id)?.dependsOn ?? []) ids.add(parent);
    }
    return null;
}

/** The first commit on the branch that holds the finished files, for a squash or a later repair. Looks only at commits that touched them. */
async function findDelivered(cwd, ws, slice, done, target) {
    const from = done.files?.length ? await searchFrom(cwd, ws, slice, target) : null;
    if (!from) return null;
    const later = laterVersions(ws, slice), own = new Map(done.files);
    // Git may have cleaned up the starting commit. A wrong guess here only makes the fingerprint differ.
    const before = await treeFiles(cwd, done.baseSha).catch(() => treeFiles(cwd, from));
    const commits = await gitLines(cwd, "rev-list", "--first-parent", "--reverse", `${from}..${target}`, "--", ...new Set([...own.keys(), ...later.map(([path]) => path)]));
    for (const sha of commits) {
        const there = await treeFiles(cwd, sha), instead = new Map();
        for (const [path, oid] of later) if ((there.get(path) ?? null) === oid && !pathsOutsideFence(slice, [path]).length) instead.set(path, own.has(path) ? own.get(path) : before.get(path) ?? null);
        if (done.files.every(([path, oid]) => instead.has(path) || (there.get(path) ?? null) === oid) &&
            (!done.owned || await ownedDigestAt(cwd, slice, sha, instead) === done.owned)) return sha;
    }
    return null;
}

/**
 * Work finished before Keel saved which files it held, whose checkout is gone. Nothing recorded can show that it reached
 * the base branch, so someone has to look, and its checks have to pass there. A renewed ticket goes the same way if its plan changes.
 */
export const needsRecheck = (record, observed) => record?.implementation === "done" && record.pr === "none" && !record.parked &&
    Boolean(record.localCompletion) && (!record.localCompletion.files || record.localCompletion.rechecked) && observed?.localStatus === "stale" && !sameCheckout(record, observed);

/** The result of a recheck on the base branch, or null when none of the ticket's files changed since it started. */
export async function recheckLocal({ cwd, slice, record, headSha, review, receipt }) {
    const { attemptId, baseSha, outcome, checks } = record.localCompletion;
    const { digest, manifest } = await fingerprintLocal({ cwd, slice, baseSha });
    const files = await changedObjects({ cwd, slice, manifest, baseSha });
    if (!files.length) return null;
    return { status: "current", attemptId, baseSha, digest, noPush: true, outcome, review, checks, files, headSha, rechecked: true,
        owned: await ownedDigest({ cwd, slice, manifest }), checksSource: missingChecks(slice, [], digest).length ? "observed" : "reported",
        evidenceRoot: "keel", ...receipt };
}

/** What to do about finished work that no longer counts. */
function nextStep(ws, record, observed) {
    if (record.implementation !== "done" || observed.localStatus !== "stale" || observed.evidenceProblem) return null;
    if (sameCheckout(record, observed)) return `Run done again in ${observed.worktreePath}.`;
    if (needsRecheck(record, observed)) return `Its checkout is gone. On an up-to-date ${ws.baseBranch}, check that its work is there, then run: ${keelCommand(`verify ${ws.slug} --review "<what you saw>"`)}`;
    return `${ws.baseBranch} does not have its finished version. Merge it, or restore it there from the ticket's branch or history.`;
}

async function observeCompletion({ ws, slice, record, observed, storeDir, repo, target }) {
    const done = record.localCompletion;
    const stale = { localStatus: "stale" };
    // The checkout and branches may be gone once the work is in the base branch.
    const landed = { localStatus: "current", localLanded: true, localReady: true, problems: [] };
    const land = async sha => await delivered(repo, ws, slice, done, sha, target) ? landed : stale;
    if (done.status !== "current") return stale;
    if (unproven({ storeDir, slice, record, digest: done.digest, headSha: observed.headSha ?? done.headSha, commands: done.rechecked || ["observed", "agent"].includes(done.checksSource) }).length) return stale;
    if (!await keptReceipt(storeDir, done)) return stale;
    // It was checked on the base branch itself, so its old branch no longer matters.
    if (done.rechecked && repo && await descends(repo, done.headSha, target)) return landed;
    const head = observed.headSha;
    // The merged branch must hold exactly what was tested. Later commits on it were not.
    if (done.headSha && repo) {
        const merged = await descends(repo, done.headSha, target);
        if (!head && merged) return land(done.headSha);
        if (head && await sameTree(repo, done.headSha, head) && (merged || await descends(repo, head, target))) return land(merged ? done.headSha : head);
    }
    if (!sameCheckout(record, observed)) {
        // Without a checkout, look for the exact finished files on the branch, or in the base branch once that is gone.
        if (!repo || !target) return stale;
        if (head && (head === done.baseSha || !await commitHas(repo, head, done.files) || (done.owned && await ownedDigestAt(repo, slice, head) !== done.owned) ||
            (await unownedCommits(repo, slice, done.baseSha, head)).length)) return stale;
        return land(head);
    }
    const cwd = observed.worktreePath;
    const status = await localEvidenceStatus({ cwd, storeDir, slice, baseSha: done.baseSha, attemptId: record.attempt.id, localCompletion: done });
    if (status !== "current") return { localStatus: status };
    const unowned = await unownedCommits(cwd, slice, done.baseSha, "HEAD");
    const started = head !== done.baseSha;
    const absent = started ? await untestedInCommit({ cwd, slice, manifest: (await fingerprintLocal({ cwd, slice, baseSha: done.baseSha })).manifest }) : [];
    const merged = started && await descends(cwd, head, target);
    if (absent.length && (merged || observed.dirty === false)) {
        return { ...stale, evidenceProblem: `${merged ? "The merged branch" : "The commit"} does not contain the finished version of: ${absent.join(", ")}. Commit it${merged ? " and merge again" : ""}.` };
    }
    const clean = observed.dirty === false && started && !unowned.length && !absent.length;
    if (clean && target && await delivered(cwd, ws, slice, done, head, target)) return landed;
    if (clean && merged) return stale;
    if (unowned.length || await localBase({ cwd, record, baseBranch: ws.baseBranch }) !== done.baseSha) return stale;
    return { localStatus: "current", localReady: clean, problems: [],
        ...(observed.dirty ? { unrelatedPaths: await outsideChanges(cwd, slice, done.baseSha) } : {}) };
}

/** What a combined run covers. If the plan changes, the run no longer answers it. */
export const combinedPlan = ws => JSON.stringify((ws.strategy?.slices ?? []).map(({ sliceId, verificationCmds, prove }) => [sliceId, verificationCmds ?? [], prove ?? []]));

/** Tickets that no other ticket builds on. Together they hold all the work. */
function lastTickets(ws) {
    const slices = ws.strategy?.slices ?? [];
    const parents = new Set(slices.flatMap(slice => slice.dependsOn ?? []));
    return slices.filter(slice => !parents.has(slice.sliceId));
}

/** Finished tickets whose work a commit does not contain. */
export async function missingFrom(ws, observations, tested) {
    const checked = await Promise.all((ws.strategy?.slices ?? []).map(async slice => {
        const { sliceId } = slice;
        const record = ws.sliceRecords[sliceId];
        const observed = observations.slices[sliceId] ?? {};
        const repo = record.attempt?.preflight?.repoRoot ?? observed.worktreePath;
        if (observed.localLanded && tested === observations.baseSha) return null;
        const sha = record.landedSha ?? record.localCompletion?.headSha ?? record.checks?.verifiedHeadSha ?? (observed.localReady ? observed.headSha : null);
        // A merge can include a commit and still drop or change what it did.
        const included = Boolean(repo) && (record.localCompletion ? await delivered(repo, ws, slice, record.localCompletion, sha, tested) :
            await descends(repo, sha, tested) && !(await editedInMerge(repo, slice, sha, tested)).length);
        return included ? null : sliceId;
    }));
    return checked.filter(Boolean);
}

/** Finished tickets that no check has covered together. Each can pass alone and still break the others. */
async function untestedTogether(ws, observations) {
    const ends = lastTickets(ws).filter(slice => ws.sliceRecords[slice.sliceId]?.implementation === "done").map(slice => slice.sliceId);
    if (ends.length < 2) return [];
    const { headSha: tested, plan } = ws.together ?? {};
    return tested && plan === combinedPlan(ws) && !(await missingFrom(ws, observations, tested)).length ? [] : ends;
}

export async function observeLocal(ws, observations, storeDir) {
    for (const slice of ws.strategy?.slices ?? []) {
        const record = ws.sliceRecords[slice.sliceId];
        const observed = observations.slices[slice.sliceId];
        if (!observed) continue;
        const { source, sourceDigest } = record?.checks ?? {};
        if (record?.verification === "passed" && record.pr !== "merged" && sourceDigest) {
            const missing = unproven({ storeDir, slice, record, digest: sourceDigest, headSha: observed.headSha ?? record.checks.verifiedHeadSha, commands: ["observed", "agent"].includes(source) });
            if (missing.length) observed.checksOutdated = missing;
        }
        if (!record?.localCompletion) continue;
        try {
            Object.assign(observed, await observeCompletion({ ws, slice, record, observed, storeDir,
                repo: record.attempt?.preflight?.repoRoot ?? observed.worktreePath, target: observations.baseSha }));
        } catch (error) {
            Object.assign(observed, { localStatus: "stale", evidenceProblem: error.message });
        }
        const step = nextStep(ws, record, observed);
        if (step) observed.nextStep = step;
    }
    observations.untestedTogether = await untestedTogether(ws, observations);
    return observations;
}