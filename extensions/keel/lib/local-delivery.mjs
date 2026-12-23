import { existsSync } from "node:fs";
import { join } from "node:path";
import { canonicalComparePath, gitFixed, isValidGitOid, runCommand } from "./command.mjs";
import { pathsOutsideFence } from "./fencing.mjs";
import { missingChecks, showCommand } from "./checks.mjs";
import { describeMissing, missingTests, unproven } from "./proof.mjs";
import { changedObjects, commitHas, fingerprintLocal, formatHandoff, keptReceipt, localEvidence, localEvidenceStatus, ownedDigest, ownedDigestAt, reusableEvidence, retryDecision, untestedInCommit } from "./evidence.mjs";
import { normalizeRecord, transition } from "./state-machine.mjs";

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

/** The merge that brought a commit into the base branch, and the ticket's files it changed from the tested version. */
export async function mergeChanges(cwd, slice, head, target) {
    const list = await runCommand("git", ["--no-optional-locks", "rev-list", "--merges", "--topo-order", "--reverse", "--ancestry-path", "--parents", `${head}..${target}`], { cwd });
    if (!list.ok || list.stdoutTruncated) throw new Error("Cannot read how this work was merged.");
    for (const line of list.stdout.split("\n").filter(Boolean)) {
        const [merge, first] = line.trim().split(" ");
        if (await descends(cwd, head, first)) continue;
        const diff = await runCommand("git", ["--no-optional-locks", "diff", "--no-renames", "--name-only", "-z", head, merge, "--"], { cwd });
        if (!diff.ok || diff.stdoutTruncated) throw new Error("Cannot read how this work was merged.");
        const paths = diff.stdout.split("\0").filter(Boolean);
        const others = new Set(pathsOutsideFence(slice, paths));
        return { merge, paths: paths.filter(path => !others.has(path)) };
    }
    return { merge: null, paths: [] };
}

const changedByMerge = async (...args) => (await mergeChanges(...args)).paths;

/** The ticket's files that someone edited while merging. A merge Git can do alone is not an edit. */
export async function editedInMerge(cwd, slice, head, target) {
    const { merge, paths } = await mergeChanges(cwd, slice, head, target);
    if (!paths.length) return [];
    const auto = await runCommand("git", ["merge-tree", "--write-tree", `${merge}^1`, `${merge}^2`], { cwd });
    return auto.ok && auto.stdout.trim() === await rev(cwd, `${merge}^{tree}`) ? [] : paths;
}

async function unownedCommits(cwd, slice, from, to) {
    const changes = await runCommand("git", ["--no-optional-locks", "diff", "--no-renames", "--name-only", "-z", from, to, "--"], { cwd });
    if (!changes.ok || changes.stdoutTruncated) throw new Error("Cannot read the ticket's commits.");
    return pathsOutsideFence(slice, changes.stdout.split("\0").filter(Boolean));
}

/** Changes that a finished later ticket made to this ticket's files, and tested. */
async function withoutLaterWork(ws, slice, repo, { merge, paths }) {
    const later = new Set([slice.sliceId]);
    for (const id of later) for (const other of ws.strategy.slices) if (other.dependsOn?.includes(id)) later.add(other.sliceId);
    later.delete(slice.sliceId);
    const tested = [...later].map(id => ws.sliceRecords[id]?.localCompletion).filter(done => done?.status === "current").flatMap(done => done.files ?? []);
    const left = [];
    for (const path of paths) {
        const versions = tested.filter(([name]) => name === path);
        const matches = await Promise.all(versions.map(version => commitHas(repo, merge, [version])));
        if (!matches.some(Boolean)) left.push(path);
    }
    return left;
}

async function observeCompletion({ ws, slice, record, observed, storeDir, repo, target }) {
    const done = record.localCompletion;
    const stale = { localStatus: "stale" };
    // The checkout and branches may be gone once the work is in the base branch.
    const landed = { localStatus: "current", localLanded: true, localReady: true, problems: [] };
    const land = async sha => (await withoutLaterWork(ws, slice, repo, await mergeChanges(repo, slice, sha, target))).length ? stale : landed;
    if (done.status !== "current") return stale;
    if (unproven({ storeDir, slice, record, digest: done.digest, headSha: observed.headSha ?? done.headSha, commands: ["observed", "agent"].includes(done.checksSource) }).length) return stale;
    if (!await keptReceipt(storeDir, done)) return stale;
    const head = observed.headSha;
    // The merged branch must hold exactly what was tested. Later commits on it were not.
    if (done.headSha && repo) {
        const merged = await descends(repo, done.headSha, target);
        if (!head && merged) return land(done.headSha);
        if (head && await sameTree(repo, done.headSha, head) && (merged || await descends(repo, head, target))) return land(merged ? done.headSha : head);
    }
    if (!sameCheckout(record, observed)) {
        // Without a checkout, look for the exact finished files on the branch, or in the base branch once that is gone.
        const at = head ?? target;
        if (!repo || !at || at === done.baseSha || !await commitHas(repo, at, done.files) || (done.owned && await ownedDigestAt(repo, slice, at) !== done.owned) || !await descends(repo, at, target) ||
            (head && (await unownedCommits(repo, slice, done.baseSha, head)).length)) return stale;
        return land(at);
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
    if (clean && merged) return land(head);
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
    const checked = await Promise.all(lastTickets(ws).map(async slice => {
        const { sliceId } = slice;
        const record = ws.sliceRecords[sliceId];
        const observed = observations.slices[sliceId] ?? {};
        const repo = record.attempt?.preflight?.repoRoot ?? observed.worktreePath;
        if (observed.localLanded && tested === observations.baseSha) return null;
        const sha = record.landedSha ?? record.localCompletion?.headSha ?? record.checks?.verifiedHeadSha ?? (observed.localReady ? observed.headSha : null);
        // A merge can include a commit and still drop or change what it did.
        const included = Boolean(repo) && await descends(repo, sha, tested) && !(await changedByMerge(repo, slice, sha, tested)).length;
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
    }
    observations.untestedTogether = await untestedTogether(ws, observations);
    return observations;
}