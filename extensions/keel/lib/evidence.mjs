import { createHash } from "node:crypto";
import { createReadStream, lstatSync } from "node:fs";
import { readdir, readlink } from "node:fs/promises";
import { join } from "node:path";
import { gitFixed, isValidGitOid, runCommand } from "./command.mjs";
import { pathsOutsideFence } from "./fencing.mjs";

const hash = value => createHash("sha256").update(value).digest("hex");
const text = value => typeof value === "string" && value.trim() !== "";

async function gitPaths(cwd, ...args) {
    const fixedTree = args[0] === "ls-tree" && isValidGitOid(args.at(-1));
    const { ok, stdout, stderr, error, stdoutTruncated, stderrTruncated } = await (fixedTree ? gitFixed(cwd, args) : runCommand("git", args, { cwd }));
    if (!ok) throw new Error(`git ${args[0]} failed: ${error || stderr}`);
    if (stdoutTruncated || stderrTruncated || stdout.includes("\uFFFD") || (stdout && !stdout.endsWith("\0"))) {
        throw new Error(`Incomplete git ${args[0]} path list.`);
    }
    return stdout ? stdout.slice(0, -1).split("\0") : [];
}

function relativePath(path) {
    if (!text(path)) throw new Error("Expected a repository-relative path.");
    const parts = path.replaceAll("\\", "/").split("/").filter(part => part !== ".");
    if (!parts.length || parts.some(part => !part || part === ".." || /^\.git$/i.test(part) || /[:\0]/.test(part))) {
        throw new Error(`Invalid repository-relative path '${path}'.`);
    }
    return parts.join("/");
}

async function snapshot(cwd, path) {
    let file = cwd;
    let stat;
    for (const part of path.split("/")) {
        if (stat && !stat.isDirectory()) throw new Error(`Cannot traverse non-directory in '${path}'.`);
        file = join(file, part);
        stat = lstatSync(file, { throwIfNoEntry: false });
        if (!stat) return { path, missing: true };
    }
    if (stat.isSymbolicLink()) return { path, link: hash(await readlink(file, { encoding: "buffer" })) };
    if (!stat.isFile()) throw new Error(`Expected a regular file at '${path}'.`);
    const content = createHash("sha256");
    for await (const chunk of createReadStream(file)) content.update(chunk);
    return { path, mode: stat.mode & 0o777, hash: content.digest("hex"), size: stat.size };
}

async function collectFiles(cwd, globs, paths, ignored, prefix = "") {
    if (!globs.length) return;
    const entries = await readdir(join(cwd, prefix), { withFileTypes: true });
    for (const entry of entries) {
        if (entry.name.toLowerCase() === ".git") continue;
        const path = prefix + entry.name;
        if (ignored.has(path) || ignored.has(`${path}/`)) continue;
        if (!entry.isDirectory() || entry.isSymbolicLink()) {
            paths.add(path);
            continue;
        }
        const nested = [];
        for (const glob of globs) {
            const [segment, ...rest] = glob;
            if (segment === "**") nested.push(glob);
            else if (rest.length && !pathsOutsideFence({ ownedGlobs: [segment] }, [entry.name]).length) nested.push(rest);
        }
        await collectFiles(cwd, nested, paths, ignored, `${path}/`);
    }
}

// Staging or committing the tested content is not drift. A staged entry that matches
// neither the base nor the working file would commit something nobody tested.
async function addStagedDrift(cwd, manifest, base, index) {
    const suspects = [];
    for (const entry of manifest) {
        const before = base.get(entry.path);
        const staged = index.get(entry.path);
        if (!staged) {
            if (before && !entry.missing) entry.staged = "deleted";
        } else if (staged.mode !== before?.mode || staged.oid !== before?.oid) {
            entry.staged = `${staged.mode}:${staged.oid}`;
            const plainMode = staged.mode === (before?.mode ?? "100644");
            if (entry.hash && plainMode && !entry.path.includes("\n")) suspects.push([entry, staged.oid]);
        }
    }
    if (!suspects.length) return;
    const result = await runCommand("git", ["hash-object", "--stdin-paths"],
        { cwd, input: suspects.map(([entry]) => `${entry.path}\n`).join("") });
    const oids = result.stdout.trim().split(/\r?\n/);
    if (!result.ok || oids.length !== suspects.length) throw new Error("Cannot compare staged files with the checkout.");
    suspects.forEach(([entry, oid], i) => { if (oids[i] === oid) delete entry.staged; });
}

export async function fingerprintLocal({ cwd, slice, baseSha }) {
    if (!cwd || !isValidGitOid(baseSha) || baseSha !== baseSha.trim()) throw new Error("Missing checkout or invalid base SHA.");
    const { files = [], requiredInputs = [], ownedGlobs = [] } = slice;
    pathsOutsideFence(slice, []);
    const scope = {
        files: files.map(relativePath).sort(),
        requiredInputs: requiredInputs.map(relativePath).sort(),
        ownedGlobs: ownedGlobs.map(relativePath).sort(),
    };
    const [baseLines, staged] = await Promise.all([
        gitPaths(cwd, "ls-tree", "-r", "-z", baseSha),
        gitPaths(cwd, "ls-files", "--stage", "-z"),
    ]);
    const base = new Map();
    for (const line of baseLines) {
        const tab = line.indexOf("\t");
        const [mode, , oid] = line.slice(0, tab).split(" ");
        base.set(line.slice(tab + 1), { mode, oid });
    }
    const index = new Map();
    for (const line of staged) {
        const tab = line.indexOf("\t");
        const [mode, oid, stage] = line.slice(0, tab).split(" ");
        index.set(line.slice(tab + 1), stage === "0" ? { mode, oid } : "conflict");
    }
    // Git for Windows can enumerate untracked files through junctions. Walk glob roots without following links.
    const named = [...scope.files, ...scope.requiredInputs];
    const candidates = new Set([...base.keys(), ...index.keys()]);
    // Windows treats A.txt and a.txt as one file. Use the spelling Git knows.
    const known = process.platform === "win32" ? new Set([...candidates].map(path => path.toLowerCase())) : candidates;
    for (const path of named) if (!known.has(process.platform === "win32" ? path.toLowerCase() : path)) candidates.add(path);
    if (scope.ownedGlobs.length) {
        // Build output that Git ignores is not part of the work unless the ticket names it.
        const ignored = await gitPaths(cwd, "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory");
        await collectFiles(cwd, scope.ownedGlobs.map(glob => glob.split("/")), candidates, new Set(ignored));
    }
    const paths = [...candidates].sort();
    const outside = new Set(pathsOutsideFence({ files: [...scope.files, ...scope.requiredInputs], ownedGlobs }, paths));
    const manifest = [];
    for (const path of paths) {
        if (outside.has(path)) continue;
        if (index.get(path) === "conflict") throw new Error(`Unresolved conflict in '${path}'.`);
        manifest.push(await snapshot(cwd, path));
    }
    await addStagedDrift(cwd, manifest, base, index);
    return { digest: hash(JSON.stringify({ baseSha, scope, manifest })), manifest };
}

export async function treeFiles(cwd, sha) {
    return new Map((await gitPaths(cwd, "ls-tree", "-r", "-z", sha)).map(line => {
        const tab = line.indexOf("\t");
        return [line.slice(tab + 1), line.slice(0, tab).split(" ")[2]];
    }));
}

/** Git's object ID for each tested file as it would be committed. Null means deleted. */
async function gitObjects(cwd, entries) {
    const files = entries.filter(entry => entry.hash && !entry.path.includes("\n"));
    const oids = new Map(entries.filter(entry => entry.missing).map(entry => [entry.path, null]));
    if (!files.length) return oids;
    const result = await runCommand("git", ["hash-object", "--stdin-paths"], { cwd, input: files.map(entry => `${entry.path}\n`).join("") });
    const lines = result.stdout.trim().split(/\r?\n/);
    if (!result.ok || lines.length !== files.length) throw new Error("Cannot compare the commit with the tested files.");
    files.forEach((entry, i) => oids.set(entry.path, lines[i]));
    return oids;
}

/** Lists tested files whose committed version is missing or different. Git status hides ignored and flagged files. */
export async function untestedInCommit({ cwd, slice, manifest, sha = "HEAD" }) {
    const committed = await treeFiles(cwd, sha);
    const inputs = new Set(pathsOutsideFence(slice, manifest.map(entry => entry.path)));
    // Inputs may be untracked local files, but a tracked one must be the version that was tested.
    const relevant = manifest.filter(entry => !inputs.has(entry.path) || committed.has(entry.path));
    return [...await gitObjects(cwd, relevant)].filter(([path, oid]) => (committed.get(path) ?? null) !== oid).map(([path]) => path);
}

/** The files a ticket changed, by Git object, so its work can be recognised after its checkout is gone. */
export async function changedObjects({ cwd, slice, manifest, baseSha }) {
    const before = await treeFiles(cwd, baseSha);
    const inputs = new Set(pathsOutsideFence(slice, manifest.map(entry => entry.path)));
    return [...await gitObjects(cwd, manifest.filter(entry => !inputs.has(entry.path)))]
        .filter(([path, oid]) => (before.get(path) ?? null) !== oid);
}

const regular = files => hash(JSON.stringify(files.sort(([a], [b]) => a < b ? -1 : 1)));

/** Fingerprints every file the ticket owns, changed or not, as Git would commit it. */
export async function ownedDigest({ cwd, slice, manifest }) {
    const inputs = new Set(pathsOutsideFence(slice, manifest.map(entry => entry.path)));
    return regular([...await gitObjects(cwd, manifest.filter(entry => entry.hash && !inputs.has(entry.path)))]);
}

/** The same fingerprint for a commit. `instead` gives the version to assume for files that later work changed. */
export async function ownedDigestAt(cwd, slice, sha, instead = new Map()) {
    const files = (await gitPaths(cwd, "ls-tree", "-r", "-z", sha)).filter(line => line.startsWith("100")).map(line => {
        const tab = line.indexOf("\t");
        return [line.slice(tab + 1), line.slice(0, tab).split(" ")[2]];
    });
    const others = new Set(pathsOutsideFence(slice, files.map(([path]) => path)));
    const kept = new Map(files.filter(([path]) => !others.has(path)));
    for (const [path, oid] of instead) if (oid === null) kept.delete(path); else kept.set(path, oid);
    return regular([...kept]);
}

export async function commitHas(cwd, sha, files) {
    if (!files?.length) return false;
    const committed = await treeFiles(cwd, sha);
    return files.every(([path, oid]) => (committed.get(path) ?? null) === oid);
}
const receiptRoot = (cwd, storeDir, evidenceRoot) => evidenceRoot === "keel" ? storeDir : cwd;

export async function localEvidence({ cwd, storeDir, slice, baseSha, attemptId, proof, previous }) {
    const { noPush, checks, review, outcome, evidencePath } = proof;
    if (slice.noPush !== true || noPush !== true || !text(attemptId) || !text(review) || !text(outcome) ||
        checks?.testsPassed !== true || checks.codeReviewClean !== true || checks.fenceClean === false ||
        checks.staleAfterRebase || checks.carveAuditClean === false || (slice.carveRequired && checks.carveAuditClean !== true)) {
        throw new Error("Local completion requires a no-push slice, attempt, outcome, passing checks and review.");
    }
    const evidenceRoot = proof.evidenceRoot === "keel" && storeDir ? "keel" : "checkout";
    const receipt = await snapshot(receiptRoot(cwd, storeDir, evidenceRoot), relativePath(evidencePath));
    if (!receipt.size) throw new Error("Expected a nonempty regular evidence file.");
    const { digest } = await fingerprintLocal({ cwd, slice, baseSha });
    if (proof.digest !== undefined && proof.digest !== digest) throw new Error("Stale local source digest.");
    if (previous?.digest !== digest && previous?.evidenceDigest === receipt.hash && proof.digest === undefined) {
        throw new Error("Source changed. Supply a fresh receipt or the newly tested digest.");
    }
    return {
        status: "current", attemptId, baseSha, digest, noPush, outcome, review,
        checks: { testsPassed: true, codeReviewClean: true, carveAuditClean: checks.carveAuditClean === true ? true : null },
        evidencePath: receipt.path, evidenceDigest: receipt.hash,
        ...(evidenceRoot === "keel" ? { evidenceRoot } : {}),
    };
}

/** Keel's own receipt must survive. One kept in a checkout goes away with that checkout. */
export async function keptReceipt(storeDir, done) {
    if (done.evidenceRoot !== "keel") return true;
    return (await snapshot(storeDir, relativePath(done.evidencePath))).hash === done.evidenceDigest;
}

const proofFields = ["attemptId", "baseSha", "digest", "evidencePath", "evidenceDigest", "outcome", "review"];

function currentProof(record) {
    return record?.status === "current" && record.noPush === true && proofFields.every(key => text(record[key])) &&
        record.checks?.testsPassed === true && record.checks.codeReviewClean === true &&
        !record.checks.staleAfterRebase && record.checks.fenceClean !== false && record.checks.carveAuditClean !== false;
}

export async function localEvidenceStatus({ cwd, storeDir, slice, baseSha, attemptId, localCompletion }) {
    if (!localCompletion) return "pending";
    if (!currentProof(localCompletion) || localCompletion.attemptId !== attemptId ||
        localCompletion.baseSha !== baseSha || slice.noPush !== true ||
        (slice.carveRequired && !localCompletion.checks.carveAuditClean)) return "stale";
    const receipt = await snapshot(receiptRoot(cwd, storeDir, localCompletion.evidenceRoot), relativePath(localCompletion.evidencePath));
    if (!receipt.size || receipt.hash !== localCompletion.evidenceDigest) return "stale";
    const { digest } = await fingerprintLocal({ cwd, slice, baseSha });
    return digest === localCompletion.digest ? "current" : "stale";
}

export function reusableEvidence(previous, current, { contradictory = false, independent = false } = {}) {
    return !contradictory && !independent && currentProof(previous) && currentProof(current) &&
        proofFields.every(key => previous[key] === current[key]) &&
        previous.checks.carveAuditClean === current.checks.carveAuditClean;
}

export function hasPairedMeasurements({ signal, measuredSignal, warmedUp, pairs, spread, exclusiveOwner }) {
    return text(exclusiveOwner) && text(signal) && signal === measuredSignal && warmedUp === true &&
        Number.isFinite(spread) && spread >= 0 && Array.isArray(pairs) && pairs.length >= 2 &&
        pairs.every(pair => Number.isFinite(pair?.before) && Number.isFinite(pair?.after));
}

const normalize = value => text(value) ? value.trim().toLowerCase().replace(/\s+/g, " ") : "";

export function retryDecision({ history = [], hypothesis, evidenceDigest, maxFixRounds = null }) {
    if (!Array.isArray(history) || history.some(entry => !text(entry?.hypothesis) && !text(entry?.evidenceDigest))) {
        return { allowed: false, reason: "Invalid retry history. Escalate to the coordinator." };
    }
    if (maxFixRounds !== null && (!Number.isSafeInteger(maxFixRounds) || maxFixRounds < 0)) {
        return { allowed: false, reason: "Invalid retry limit." };
    }
    if (maxFixRounds !== null && history.length >= maxFixRounds) {
        return { allowed: false, reason: "Retry limit reached. Escalate to the coordinator." };
    }
    const cause = normalize(hypothesis);
    const evidence = normalize(evidenceDigest);
    if (evidence && !history.some(entry => normalize(entry.evidenceDigest) === evidence)) {
        return { allowed: true, reason: "New evidence." };
    }
    if (cause && !history.some(entry => normalize(entry.hypothesis) === cause)) {
        return { allowed: true, reason: "Different hypothesis." };
    }
    return { allowed: false, reason: "No new evidence or hypothesis. Escalate to the coordinator." };
}

export function shouldNotify({ event, source, alreadyReported = false }) {
    return source !== "host" && !alreadyReported && ["blocker", "decision", "invalidation", "completion"].includes(event);
}

export function formatHandoff({ attemptId, headSha, digest, outcome, evidencePath, limits, decisions }) {
    const revision = digest ?? headSha;
    if (![attemptId, revision, outcome, evidencePath, limits, decisions].every(text)) {
        throw new Error("Incomplete handoff. State limits and decisions explicitly, even if none.");
    }
    return `${attemptId} @ ${revision}: ${outcome} | Evidence: ${evidencePath} | Limits: ${limits} | Decisions: ${decisions}`;
}

export function localStatus({ localCompletion, unrelatedPaths = [] }) {
    const status = localCompletion?.status ?? "pending";
    const dirty = unrelatedPaths.length ? ` | Unrelated changes: ${unrelatedPaths.join(", ")}` : "";
    return `Local: ${status} (no PR verdict)${dirty}`;
}

export function evidencePacket({ outcome, invariants, scope, evidenceOwner, exitChecks, stopCondition }) {
    const fields = { Outcome: outcome, Invariants: invariants, Scope: scope, "Evidence owner": evidenceOwner,
        "Exit checks": exitChecks, Stop: stopCondition };
    return [...Object.entries(fields).map(([label, value]) => {
        const field = Array.isArray(value) ? value.join(", ") : value;
        if (!text(field)) throw new Error(`Missing ${label}.`);
        return `${label}: ${field}`;
    }), "Choose the method. Report blockers, decisions, invalidation or one completion handoff."].join("\n");
}
