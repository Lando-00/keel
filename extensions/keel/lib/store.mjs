import { createHash, randomBytes } from "node:crypto";
import {
    existsSync,
    linkSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    readlinkSync,
    renameSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { eligibleRecommendations } from "./discovery.mjs";
import { assertCheckOnly, plannedChecks, showCommand, trimRuns } from "./checks.mjs";
import { assertValidGitRef, assertValidSlug, canonicalComparePath, isValidGitOid, isValidSlug, runCommand } from "./command.mjs";
import { auditFence, ownershipDelta, validateDispatchPolicy, validateParallelFileFencing } from "./fencing.mjs";
import { assertScopedFiles, checkWorker, inspectLaunch, observeRemoteTip, reservedCheckout } from "./preflight.mjs";
import { provenance } from "./provenance.mjs";
import { detectForge, initTrackerAndDomainDocs, resolveExternalWorkItem } from "./forge.mjs";
import { computeFrontier, resolveSliceBase, validateSliceGraph } from "./frontier.mjs";
import { resolveRunPolicy } from "./run-policy.mjs";
import { planResume, renderResume } from "./recovery-plan.mjs";
import { auditCompletion } from "./completion.mjs";
import { checkSource, combinedPlan, editedInMerge, finishLocal, localBase, missingFrom, needsRecheck, observeLocal, recheckLocal, recordRetry } from "./local-delivery.mjs";
import { untestedInCommit, fingerprintLocal } from "./evidence.mjs";
import { hashEvidence, normalizeTests, relaxations, savedJobs, stillOpen, unproven, withJobs } from "./proof.mjs";
import { mergeRequest, redact } from "./request.mjs";
import { renderTicket } from "./ticket.mjs";
import { observeGit, reconcile } from "./reconcile.mjs";
import { holdsReservation, normalizeRecord, recordDelivery, transition } from "./state-machine.mjs";
import { resolveRepoIdentity, resolveRepoTopology } from "./topology.mjs";

export const PR_STRATEGIES = [
    "single-surgical",
    "spike-then-carve",
    "prefactor-then-feature",
    "tracer-slices",
    "expand-migrate-contract",
    "parallel-integration",
];

export const WORKFLOW_PROFILES = [
    "quick",
    "standard",
    "full",
    "explore",
    "learn",
];

function copilotHome() {
    return process.env.COPILOT_HOME || join(homedir(), ".copilot");
}

function validatedDefaults({ profile, maxConcurrentWorkers = null, learn }) {
    if (!WORKFLOW_PROFILES.includes(profile)) throw new Error(`Unknown workflow profile '${profile}'.`);
    if (maxConcurrentWorkers !== null && (!Number.isSafeInteger(maxConcurrentWorkers) || maxConcurrentWorkers < 1)) {
        throw new Error("Worker cap must be a positive integer.");
    }
    if (typeof learn !== "boolean" || (profile === "learn" && !learn)) {
        throw new Error("Use on or off for Learn. The learn profile requires on.");
    }
    return { policyVersion: 1, profile, maxConcurrentWorkers, learn };
}

export function readDefaults() {
    const path = join(copilotHome(), "keel", "defaults.json");
    if (!existsSync(path)) return validatedDefaults({ profile: "standard", learn: false });
    const saved = JSON.parse(readFileSync(path, "utf8"));
    return validatedDefaults({ ...saved, ...resolveRunPolicy(saved) });
}

export function saveDefaults(options) {
    const defaults = validatedDefaults(options);
    atomicWriteJson(join(copilotHome(), "keel", "defaults.json"), defaults);
    return defaults;
}

export async function resolveStoreRoot(cwd = process.cwd(), { create = true } = {}) {
    const topology = await resolveRepoIdentity(cwd);
    if (topology.isGitRepo && topology.commonGitDir) {
        const root = join(topology.commonGitDir, "keel");
        if (create) mkdirSync(join(root, "workstreams"), { recursive: true });
        return { root, topology };
    }
    const fallback = join(copilotHome(), "keel", "standalone");
    if (create) mkdirSync(join(fallback, "workstreams"), { recursive: true });
    return { root: fallback, topology };
}

function atomicWriteJson(filePath, value) {
    atomicWriteText(filePath, JSON.stringify(value, null, 2) + "\n");
}

function atomicWriteText(filePath, content) {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
        writeFileSync(tmp, content, "utf8");
        renameSync(tmp, filePath);
    } catch (err) {
        if (existsSync(tmp)) unlinkSync(tmp);
        throw err;
    }
}

function readJsonOrNull(filePath) {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, "utf8"));
}

function readLockMeta(lockPath) {
    try {
        const raw = readFileSync(lockPath, "utf8");
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? parsed : null;
    } catch (err) {
        if (err.code !== "ENOENT" && !(err instanceof SyntaxError)) throw err;
        return null;
    }
}

// WSL, containers and Windows can share a host name but cannot see each other's processes.
let ownSpace;
function processSpace() {
    if (ownSpace === undefined) {
        ownSpace = process.platform;
        if (process.platform === "linux") {
            try { ownSpace = readlinkSync("/proc/self/ns/pid"); } catch { ownSpace = null; }
        }
    }
    return ownSpace;
}

function processGone(pid) {
    try {
        process.kill(pid, 0);
        return false;
    } catch (error) {
        return error.code === "ESRCH";
    }
}

/** Creates a lock that is complete from the first moment, so a crash cannot leave one that names nobody. */
function createLock(path, holder) {
    const content = JSON.stringify(holder), ready = `${path}.${holder.token}.tmp`;
    try {
        writeFileSync(ready, content, "utf8");
        linkSync(ready, path);
        return true;
    } catch (error) {
        if (error.code === "EEXIST") return false;
        // Some drives have no hard links.
        try { writeFileSync(path, content, { flag: "wx" }); return true; } catch (failed) {
            if (failed.code === "EEXIST") return false;
            throw failed;
        }
    } finally {
        try { unlinkSync(ready); } catch {}
    }
}

const lockHolder = token => ({ token, pid: process.pid, host: hostname(), space: processSpace(), createdAt: new Date().toISOString() });

// A crash leaves its lock behind. Remove it only when its process is gone from this machine.
// Only the holder of its clean-up lock may remove it, so nobody can delete a live replacement. A clean-up lock left by
// another crash is removed the same way. A lock that names nobody may still be in use by an older Keel, so it stays.
function clearDeadLock(path) {
    const dead = () => {
        const holder = readLockMeta(path);
        return Boolean(holder?.token) && holder.host === hostname() && Boolean(holder.space) && holder.space === processSpace() && Number.isSafeInteger(holder.pid) && processGone(holder.pid);
    };
    if (!dead()) return false;
    const guard = `${path}.cleanup`;
    if (!createLock(guard, lockHolder(randomBytes(16).toString("hex")))) return clearDeadLock(guard);
    try {
        if (!dead()) return false;
        unlinkSync(path);
        return true;
    } finally {
        unlinkSync(guard);
    }
}

/** The lock files that name nobody, which only a person can judge. */
function unnamedLocks(path) {
    const found = [];
    for (let file = path; existsSync(file); file += ".cleanup") if (!readLockMeta(file)?.token) found.push(file);
    return found;
}

async function withFileLock(lockPath, fn, { timeoutMs } = {}) {
    mkdirSync(dirname(lockPath), { recursive: true });
    const effectiveTimeoutMs =
        Number.isFinite(timeoutMs) && timeoutMs >= 0
            ? timeoutMs
            : 5_000;
    const deadline = Date.now() + effectiveTimeoutMs;
    const token = randomBytes(16).toString("hex");
    while (!createLock(lockPath, lockHolder(token))) {
        if (clearDeadLock(lockPath)) continue;
        if (Date.now() >= deadline) {
            const holder = readLockMeta(lockPath), unnamed = unnamedLocks(lockPath);
            if (unnamed.length) throw new Error(`Timed out acquiring lock '${lockPath}'. An older Keel left it unfinished, or is still using it. Close the other Copilot sessions and Keel commands for this repository, then delete: ${unnamed.join(", ")}`);
            const detail = holder
                ? ` held by pid=${holder.pid ?? "unknown"} token=${holder.token ?? "unknown"} createdAt=${holder.createdAt ?? "unknown"}`
                : "";
            throw new Error(
                `Timed out acquiring lock '${lockPath}'${detail}. Stop all writers before removing an abandoned lock.`,
            );
        }
        await new Promise((r) => setTimeout(r, 20));
    }

    try {
        return await fn();
    } finally {
        const current = readLockMeta(lockPath);
        if (current?.token === token && current.pid === process.pid) {
            unlinkSync(lockPath);
        }
    }
}

function slugify(text, fallback = "workitem") {
    const slug = String(text || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48)
        .replace(/-+$/g, "");
    if (isValidSlug(slug)) return slug;
    // A title with no Latin letters still needs its own name.
    return /[\p{L}\p{N}]/u.test(text ?? "") ? `${fallback}-${createHash("sha256").update(text).digest("hex").slice(0, 8)}` : fallback;
}

function readActiveSlug(storeRoot) {
    const active = readJsonOrNull(join(storeRoot, "active.json"));
    return active?.slug || null;
}

function setActiveSlug(storeRoot, slug) {
    atomicWriteJson(join(storeRoot, "active.json"), {
        slug,
        updatedAt: new Date().toISOString(),
    });
}

function workstreamDir(storeRoot, slug) {
    return join(storeRoot, "workstreams", assertValidSlug(slug, "workstream slug"));
}

function resolveTargetSlug(storeRoot, slug) {
    const targetSlug = slug ? assertValidSlug(slug, "workstream slug") : readActiveSlug(storeRoot);
    if (!targetSlug) {
        throw new Error("No active workstream. Open one first with action='open'.");
    }
    return targetSlug;
}

function readRawSliceRecord(dir, sliceId) {
    const sliceFile = join(dir, "slices", `${sliceId}.json`);
    if (!existsSync(sliceFile)) return null;
    try {
        const parsed = JSON.parse(readFileSync(sliceFile, "utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return {
                sliceId,
                revision: -1,
                malformed: true,
                parseError: "Slice record must be a JSON object.",
            };
        }
        return parsed;
    } catch (err) {
        return {
            sliceId,
            revision: -1,
            malformed: true,
            parseError: err.message,
        };
    }
}

/** Agents often list a pattern or a folder as a file. Treat it as what it plainly means. */
function withPatterns(slice) {
    const files = Array.isArray(slice?.files) ? slice.files : [];
    const isPattern = path => typeof path === "string" && /\*|[\\/]$/.test(path);
    if (!files.some(isPattern)) return slice;
    const patterns = files.filter(isPattern).map(path => /[\\/]$/.test(path) ? `${path}**` : path);
    return { ...slice, files: files.filter(path => !isPattern(path)), ownedGlobs: [...new Set([...(slice.ownedGlobs ?? []), ...patterns])] };
}

// Amendments live with their revision so a crash cannot split the grant from its audit trail.
function effectiveSlices(slices, records) {
    return slices.map(slice => {
        const grants = records[slice.sliceId]?.ownershipAmendments;
        if (!grants?.length) return slice;
        return { ...slice, files: [...new Set([...(slice.files ?? []), ...grants.flatMap(entry => entry.files)])] };
    });
}

function loadMergedWorkstream(storeRoot, slug) {
    const dir = workstreamDir(storeRoot, slug);
    const core = readJsonOrNull(join(dir, "workstream.json"));
    if (!core) return null;

    const slicesDir = join(dir, "slices");
    const sliceRecords = Object.create(null);
    if (existsSync(slicesDir)) {
        for (const file of readdirSync(slicesDir)) {
            if (!file.endsWith(".json")) continue;
            const fileId = file.slice(0, -5);
            const raw = readRawSliceRecord(dir, fileId);
            if (!raw) continue;
            sliceRecords[fileId] = raw.malformed
                ? raw
                : normalizeRecord({ sliceId: fileId, ...raw });
        }
    }

    const carvePlan = readJsonOrNull(join(dir, "carve-plan.json"));
    const carveInventory = readJsonOrNull(join(dir, "carve-inventory.json"));
    const strategy = core.strategy
        ? {
              profile: "standard",
              learn: false,
              ...core.strategy,
              ...resolveRunPolicy(core.strategy),
              slices: effectiveSlices(core.strategy.slices ?? [], sliceRecords).map(slice => ({
                  ...slice,
                  maxFixRounds: core.strategy.policyVersion === 1 ? slice.maxFixRounds ?? null : null,
              })),
          }
        : null;
    if (strategy?.publication === "local") {
        for (const slice of strategy.slices) slice.noPush = true;
    }

    return {
        ...core,
        strategy,
        sliceRecords,
        carveSummary: carveInventory
            ? {
                  baseSha: carveInventory.baseSha,
                  spikeSha: carveInventory.spikeSha,
                  totalFiles: carveInventory.files.length,
                  totalHunks: carveInventory.hunks.length,
                  planned: Boolean(carvePlan),
                  plannedSlices: carvePlan ? carvePlan.slices.map((s) => s.sliceId) : [],
              }
            : null,
    };
}

function refreshBriefInLock(root, slug, committed, kind = "workstream") {
    const dir = workstreamDir(root, slug);
    try {
        const merged = loadMergedWorkstream(root, slug);
        atomicWriteText(join(dir, "BRIEF.md"), renderBriefMarkdown(merged));
        return merged;
    } catch (err) {
        const wrapped = new Error(
            `Committed ${kind} update for workstream '${slug}', but BRIEF.md refresh failed (needs refresh): ${err.message}`,
            { cause: err },
        );
        wrapped.code = "BRIEF_REFRESH_FAILED";
        wrapped.committed = true;
        wrapped.needsBriefRefresh = true;
        if (kind === "slice") wrapped.record = committed;
        else wrapped.workstream = committed;
        throw wrapped;
    }
}

export function renderBriefMarkdown(ws) {
    const lines = [
        `# ${ws.title} (\`${ws.slug}\`)`,
        "",
        `- **Stage**: \`${ws.stage}\``,
        `- **Forge / Tracker**: \`${ws.forge || "local"}\``,
        `- **Source**: ${ws.source?.url ? `[${ws.source.ref}](${ws.source.url})` : ws.source?.ref || "direct prompt"}`,
        `- **Base branch**: \`${ws.baseBranch || "main"}\``,
    ];
    if (ws.learnSessionId) {
        lines.push(`- **Companion Teach Session**: \`${ws.learnSessionId}\``);
    }
    if (ws.strategy?.selected) {
        lines.push(
            `- **PR Strategy**: \`${ws.strategy.selected}\` (${ws.strategy.estimatedPrs || "?"} PR(s)) — ${ws.strategy.rationale || ""}`,
        );
    }
    lines.push("");

    if (ws.empiricalFacts?.length) {
        lines.push("## Verified Empirical Facts", "");
        for (const f of ws.empiricalFacts) {
            lines.push(`- **${f.id}**: ${f.claim} _(evidence: ${f.evidence})_`);
        }
        lines.push("");
    }

    if (ws.decisions?.length) {
        lines.push("## Settled Decisions", "");
        for (const d of ws.decisions) {
            const adr = d.adrPath ? ` [ADR: \`${d.adrPath}\`]` : "";
            lines.push(`- **${d.id} (${d.topic})**: ${d.decision} — ${d.rationale}${adr}`);
        }
        lines.push("");
    }

    const openQs = (ws.openQuestions || []).filter((q) => q.status === "open");
    if (openQs.length) {
        lines.push("## Open Questions", "");
        for (const q of openQs) {
            const tag = q.spikeCandidate ? ` [${q.kind}; carried into spike]` : ` [${q.kind}]`;
            lines.push(`- **${q.id}**${tag}: ${q.question}`);
        }
        lines.push("");
    }

    if (ws.strategy?.slices?.length) {
        lines.push("## Lean-Autopilot Ticket Slices", "");
        for (const s of ws.strategy.slices) {
            const rec = ws.sliceRecords?.[s.sliceId];
            const state = rec?.state || "planned";
            const pr = rec?.prUrl ? ` — ${rec.prUrl}` : rec?.prNumber ? ` — PR #${rec.prNumber}` : "";
            const sess = rec?.childSessionId ? ` [session: \`${rec.childSessionId}\`]` : "";
            const deps = s.dependsOn?.length ? ` (depends on: ${s.dependsOn.join(", ")})` : "";
            lines.push(`- \`[${state}]\` **${s.sliceId}**: ${s.title}${deps}${pr}${sess}`);
            if (s.exitPredicate) {
                lines.push(`  - Exit predicate: \`${s.exitPredicate}\``);
            }
        }
        lines.push("");
    }

    return lines.join("\n");
}

function nextId(prefix, list) {
    const n = (list?.length || 0) + 1;
    return `${prefix}${String(n).padStart(2, "0")}`;
}

export async function openWorkstream({
    cwd = process.cwd(),
    slug,
    title,
    ref,
    baseBranch,
    lockTimeoutMs,
} = {}) {
    const { root, topology } = await resolveStoreRoot(cwd);
    const forgeInfo = await detectForge(cwd);
    const extMeta = await resolveExternalWorkItem(ref, cwd);
    const effectiveTitle = (title || extMeta?.title || ref || "Untitled work item").trim();
    const effectiveSlug = slug
        ? assertValidSlug(slug, "workstream slug")
        : extMeta?.number
          ? slugify(`${extMeta.number}-${effectiveTitle}`)
          : slugify(effectiveTitle);

    const dir = workstreamDir(root, effectiveSlug);
    const file = join(dir, "workstream.json");
    const lock = join(dir, "workstream.lock");

    const merged = await withFileLock(
        lock,
        async () => {
            const existing = readJsonOrNull(file);
            const now = new Date().toISOString();
            let committed;
            if (existing) {
                if (title) existing.title = title.trim();
                if (baseBranch) existing.baseBranch = baseBranch.trim();
                existing.forge = forgeInfo.forge;
                existing.updatedAt = now;
                atomicWriteJson(file, existing);
                committed = existing;
            } else {
                const created = {
                    schemaVersion: 2,
                    slug: effectiveSlug,
                    title: effectiveTitle,
                    stage: "intake",
                    forge: forgeInfo.forge,
                    trackerMode: forgeInfo.trackerMode,
                    baseBranch: baseBranch || topology.defaultBranch || "main",
                    source: {
                        kind: extMeta?.kind || (ref ? "ref" : "prompt"),
                        ref: ref || effectiveTitle,
                        url: extMeta?.url || undefined,
                        number: extMeta?.number || undefined,
                    },
                    learnSessionId: null,
                    empiricalFacts: [],
                    openQuestions: [],
                    decisions: [],
                    agreedSeams: [],
                    strategy: {
                        selected: null,
                        rationale: null,
                        estimatedPrs: null,
                        ...readDefaults(),
                        spikeHypotheses: [],
                        slices: [],
                    },
                    spike: null,
                    createdAt: now,
                    updatedAt: now,
                };
                atomicWriteJson(file, created);
                committed = created;
            }
            return refreshBriefInLock(root, effectiveSlug, committed, "workstream");
        },
        { timeoutMs: lockTimeoutMs },
    );

    setActiveSlug(root, effectiveSlug);
    return merged;
}

export async function mutateWorkstream({
    cwd = process.cwd(),
    slug,
    mutate,
    lockTimeoutMs,
}) {
    const { root } = await resolveStoreRoot(cwd);
    const targetSlug = resolveTargetSlug(root, slug);
    const dir = workstreamDir(root, targetSlug);
    const file = join(dir, "workstream.json");
    const lock = join(dir, "workstream.lock");

    return withFileLock(
        lock,
        async () => {
            const ws = readJsonOrNull(file);
            if (!ws) {
                throw new Error(`Workstream '${targetSlug}' does not exist.`);
            }
            const mergedSnapshot = loadMergedWorkstream(root, targetSlug);
            if (await mutate(ws, dir, mergedSnapshot) === false) return mergedSnapshot;
            ws.updatedAt = new Date().toISOString();
            atomicWriteJson(file, ws);
            return refreshBriefInLock(root, targetSlug, ws, "workstream");
        },
        { timeoutMs: lockTimeoutMs },
    );
}

export async function getWorkstream({ cwd = process.cwd(), slug } = {}) {
    const { root } = await resolveStoreRoot(cwd, { create: false });
    const targetSlug = slug ? assertValidSlug(slug, "workstream slug") : readActiveSlug(root);
    if (!targetSlug) return null;
    return loadMergedWorkstream(root, targetSlug);
}

export async function listWorkstreams({ cwd = process.cwd() } = {}) {
    const { root } = await resolveStoreRoot(cwd, { create: false });
    const activeSlug = readActiveSlug(root);
    const wsRoot = join(root, "workstreams");
    if (!existsSync(wsRoot)) return { activeSlug, workstreams: [] };

    const items = [];
    for (const entry of readdirSync(wsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const ws = loadMergedWorkstream(root, entry.name);
        if (ws) {
            items.push({
                slug: ws.slug,
                title: ws.title,
                stage: ws.stage,
                forge: ws.forge || "local",
                strategy: ws.strategy?.selected || null,
                active: ws.slug === activeSlug,
                updatedAt: ws.updatedAt,
            });
        }
    }
    items.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return { activeSlug, storeRoot: root, workstreams: items };
}

export async function switchWorkstream({ cwd = process.cwd(), slug }) {
    const { root } = await resolveStoreRoot(cwd);
    const ws = loadMergedWorkstream(root, slug);
    if (!ws) throw new Error(`Workstream '${slug}' does not exist.`);
    setActiveSlug(root, ws.slug);
    return ws;
}

export async function recordFact({ cwd = process.cwd(), slug, claim, evidence }) {
    if (!claim?.trim() || !evidence?.trim()) {
        throw new Error("Both 'claim' and 'evidence' are required to record an empirical fact.");
    }
    return mutateWorkstream({
        cwd,
        slug,
        mutate(ws) {
            ws.empiricalFacts.push({
                id: nextId("F", ws.empiricalFacts),
                claim: claim.trim(),
                evidence: evidence.trim(),
                verifiedAt: new Date().toISOString(),
            });
            if (ws.stage === "intake") ws.stage = "learn";
        },
    });
}

export async function recordQuestion({
    cwd = process.cwd(),
    slug,
    kind,
    question,
    spikeCandidate = false,
}) {
    if (kind !== "empirical" && kind !== "product") {
        throw new Error("Question 'kind' must be 'empirical' or 'product'.");
    }
    if (!question?.trim()) throw new Error("Question text is required.");
    return mutateWorkstream({
        cwd,
        slug,
        mutate(ws) {
            ws.openQuestions.push({
                id: nextId("Q", ws.openQuestions),
                kind,
                question: question.trim(),
                spikeCandidate: Boolean(spikeCandidate),
                status: "open",
                createdAt: new Date().toISOString(),
            });
        },
    });
}

export async function recordDecision({
    cwd = process.cwd(),
    slug,
    decisionKey,
    topic,
    decision,
    rationale,
    authority = "human",
    questionId,
    adrPath,
    prototypeSnippet,
    seam,
}) {
    if (!topic?.trim() || !decision?.trim() || !rationale?.trim()) {
        throw new Error("'topic', 'decision', and 'rationale' are required.");
    }
    if (decisionKey !== undefined) assertValidSlug(decisionKey, "decision key");
    return mutateWorkstream({
        cwd,
        slug,
        mutate(ws) {
            const fields = {
                decisionKey, questionId, seam: seam?.trim(), topic: topic.trim(), decision: decision.trim(),
                rationale: rationale.trim(), authority, adrPath: adrPath?.trim(), prototypeSnippet: prototypeSnippet?.trim(),
            };
            const matches = d => Object.entries(fields).every(([key, value]) => d[key] === value);
            const prior = ws.decisions.find(d => decisionKey ? d.decisionKey === decisionKey : matches(d));
            if (prior) {
                if (!matches(prior)) throw new Error("Decision key already belongs to a different decision.");
                return false;
            }
            const id = nextId("D", ws.decisions);
            ws.decisions.push({ id, ...fields, decidedAt: new Date().toISOString() });
            if (seam?.trim() && !ws.agreedSeams.includes(seam.trim())) {
                ws.agreedSeams.push(seam.trim());
            }
            if (questionId) {
                const q = ws.openQuestions.find((item) => item.id === questionId);
                if (q) {
                    q.status = "resolved";
                    q.resolvedById = id;
                }
            }
            if (ws.stage === "intake" || ws.stage === "learn") ws.stage = "decide";
        },
    });
}

export async function reserveLearnSession({ cwd = process.cwd(), slug, learnSessionId }) {
    const attemptId = randomBytes(16).toString("hex");
    const ws = await mutateWorkstream({
        cwd,
        slug,
        mutate(current) {
            if (current.learnLaunchId) throw new Error("Learn launch pending. Check existing sessions before retrying.");
            if ((current.learnSessionId ?? null) !== (learnSessionId ?? null)) {
                throw new Error("Learn session changed. Refresh the workstream before launching.");
            }
            current.learnLaunchId = attemptId;
        },
    });
    return { slug: ws.slug, attemptId, acquired: true };
}

export async function recordLearnSession({ cwd = process.cwd(), slug, learnSessionId, attemptId, spawnFailed = false }) {
    if (spawnFailed !== true && !learnSessionId?.trim()) throw new Error("'learnSessionId' is required.");
    if (spawnFailed === true && !attemptId) throw new Error("A failed Learn launch requires its attempt ID.");
    return mutateWorkstream({
        cwd,
        slug,
        mutate(ws) {
            if ((ws.learnLaunchId ?? null) !== (attemptId ?? null)) {
                throw new Error("Learn reservation mismatch. Refresh the workstream before recording.");
            }
            if (spawnFailed !== true) ws.learnSessionId = learnSessionId.trim();
            delete ws.learnLaunchId;
        },
    });
}

export function validateAcyclicSlices(slices = []) {
    validateSliceGraph(slices);
}

function normalizeExclusiveResources(raw, sliceId) {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) {
        throw new Error(`Invalid exclusiveResources for slice '${sliceId}': expected an array.`);
    }
    const seen = new Set();
    const result = [];
    for (const item of raw) {
        if (typeof item !== "string" || !item.trim()) {
            throw new Error(
                `Invalid exclusiveResources entry for slice '${sliceId}': expected nonempty strings.`,
            );
        }
        const trimmed = item.trim();
        if (!seen.has(trimmed)) {
            seen.add(trimmed);
            result.push(trimmed);
        }
    }
    return result;
}

function sameMembers(left = [], right = []) {
    if (left.length !== right.length) return false;
    const sortedLeft = [...left].sort();
    const sortedRight = [...right].sort();
    return sortedLeft.every((value, idx) => value === sortedRight[idx]);
}

function sameFence(a, b) {
    return a.noPush === b.noPush && a.newProject === b.newProject &&
        ["files", "ownedGlobs", "exclusiveResources", "requiredInputs", "amendmentGlobs", "protectedGlobs"].every(key =>
            (a[key] === undefined) === (b[key] === undefined) && sameMembers(a[key], b[key]));
}

function matchExternalPr(prs, sliceId, attemptId) {
    if (!prs || typeof prs !== "object") return null;
    const candidate = (attemptId ? prs[attemptId] : null) ?? prs[sliceId];
    if (!candidate || typeof candidate !== "object") return null;
    if (candidate.attemptId != null && candidate.attemptId !== attemptId) return null;
    if (candidate.sliceId != null && candidate.sliceId !== sliceId) return null;
    return candidate;
}

function toFrontierObservations(ws, gitObs = {}, externalObservations = {}) {
    const rawSlices = gitObs?.slices ?? gitObs ?? {};
    const adaptedSlices = {};
    for (const { sliceId } of ws.strategy?.slices ?? []) {
        const rawRec = ws.sliceRecords?.[sliceId];
        const rec = rawRec && !rawRec.malformed
            ? normalizeRecord({ sliceId, ...rawRec })
            : normalizeRecord({ sliceId });
        const local = rawSlices?.[sliceId];
        const forge = matchExternalPr(externalObservations?.prs, sliceId, rec.attempt?.id);
        if (!local && !forge) continue;

        const hasRecordedTarget = Boolean(
            rec.attempt?.baseBranch || rec.targetBranch || rawRec?.baseBranch,
        );
        let targetBranch = local?.targetBranch ?? null;
        if (!hasRecordedTarget && !forge?.targetBranch) {
            targetBranch = null;
        } else if (forge?.targetBranch && (!rec.targetBranch || forge.targetBranch !== rec.targetBranch)) {
            targetBranch = forge.targetBranch;
        }

        let baseSha = local?.baseSha ?? null;
        if (forge?.baseSha && (!rec.baseSha || forge.baseSha !== rec.baseSha)) {
            baseSha = forge.baseSha;
        }

        let headSha = local?.headSha ?? null;
        if (forge?.headSha && (!rec.headSha || forge.headSha !== rec.headSha)) {
            headSha = forge.headSha;
        }

        const adapted = {
            ...(local || {}),
            targetBranch,
            baseSha,
            headSha,
        };
        if (forge && ["none", "open", "closed", "merged"].includes(forge.status)) {
            adapted.pr = forge.status === "closed" ? "none" : forge.status;
        }
        if (forge?.landedSha !== undefined) {
            adapted.landedSha = forge.landedSha;
        }
        adaptedSlices[sliceId] = adapted;
    }
    return {
        baseSha: gitObs?.baseSha ?? null,
        untestedTogether: gitObs?.untestedTogether ?? [],
        hostLimit: externalObservations?.hostLimit,
        slices: adaptedSlices,
    };
}

function splitReconcileObservations(observations, externalObservations) {
    if (externalObservations !== undefined) {
        return {
            gitObservations: observations,
            external: externalObservations || {},
        };
    }
    if (!observations || typeof observations !== "object") {
        return { gitObservations: undefined, external: {} };
    }
    const looksLikeGit =
        "slices" in observations ||
        "baseSha" in observations ||
        "unmatchedWorktrees" in observations;
    const hasExternal = "prs" in observations || "sessions" in observations;
    if (looksLikeGit) {
        return {
            gitObservations: observations,
            external: hasExternal
                ? { prs: observations.prs, sessions: observations.sessions }
                : {},
        };
    }
    if (hasExternal) {
        return {
            gitObservations: undefined,
            external: observations,
        };
    }
    return { gitObservations: observations, external: {} };
}

async function observeLiveGit(cwd, ws) {
    const viewRecords = {};
    for (const [sliceId, rec] of Object.entries(ws.sliceRecords || {})) {
        if (rec && !rec.malformed && rec.targetBranch && rec.attempt && rec.attempt.baseBranch !== rec.targetBranch) {
            viewRecords[sliceId] = {
                ...rec,
                attempt: { ...rec.attempt, baseBranch: rec.targetBranch },
            };
        } else {
            viewRecords[sliceId] = rec;
        }
    }
    const { root } = await resolveStoreRoot(cwd, { create: false });
    const live = await observeGit({ cwd, ws: { ...ws, sliceRecords: viewRecords }, claimed: claimedElsewhere(root, ws.slug) });
    return observeLocal(ws, live, workstreamDir(root, ws.slug));
}

/** Checkouts and branches recorded by other workstreams. An unreadable record cannot claim anything. */
export function claimedElsewhere(root, slug) {
    const parent = join(root, "workstreams");
    const names = [];
    for (const other of existsSync(parent) ? readdirSync(parent) : []) {
        if (other === slug) continue;
        try {
            const ws = loadMergedWorkstream(root, other);
            if (ws?.spike?.branch) names.push(ws.spike.branch);
            for (const record of Object.values(ws?.sliceRecords ?? {})) {
                for (const owner of [record, record.attempt?.preflight, record.attempt?.left, ...(record.previousAttempts ?? []).map(item => item.left)]) {
                    if (owner?.branch && owner !== record.attempt?.preflight) names.push(owner.branch);
                    if (owner?.worktreePath) names.push(canonicalComparePath(owner.worktreePath));
                }
            }
        } catch {}
    }
    return names;
}

async function isGitAncestor(cwd, ancestorSha, descendantSha) {
    if (!isValidGitOid(ancestorSha) || !isValidGitOid(descendantSha)) return false;
    const res = await runCommand(
        "git",
        ["--no-optional-locks", "--no-lazy-fetch", "merge-base", "--is-ancestor", ancestorSha, descendantSha],
        { cwd },
    );
    return res.ok;
}

/** A landing commit must carry the verified work, as a merge or as a squash with the same change. */
async function landingCarriesWork(cwd, baseSha, headSha, landedSha) {
    if (![baseSha, headSha, landedSha].every(isValidGitOid) || landedSha === baseSha) return false;
    if (!await isGitAncestor(cwd, baseSha, landedSha)) return false;
    if (await isGitAncestor(cwd, headSha, landedSha)) return true;
    const git = (args, input) => runCommand("git", ["--no-optional-locks", ...args], { cwd, ...(input === undefined ? {} : { input }) });
    const changed = await git(["diff", "--no-renames", "--name-only", "-z", `${baseSha}...${headSha}`]);
    const paths = changed.ok ? changed.stdout.split("\0").filter(Boolean) : [];
    if (!paths.length) return false;
    if ((await git(["--literal-pathspecs", "diff", "--quiet", headSha, landedSha, "--", ...paths])).ok) return true;
    // A squash that Git can do alone gives the same tree as merging the tested commit, even when nearby lines changed too.
    const merged = await git(["merge-tree", "--write-tree", `${landedSha}^`, headSha]), landed = await git(["rev-parse", `${landedSha}^{tree}`]);
    if (merged.ok && landed.ok && merged.stdout.trim() === landed.stdout.trim()) return true;
    const patchId = async range => {
        const patch = await git(["diff", "--no-renames", ...range]);
        return patch.ok && !patch.stdoutTruncated ? (await git(["patch-id", "--stable"], patch.stdout)).stdout.split(" ")[0] : "";
    };
    const work = await patchId([`${baseSha}...${headSha}`]);
    return Boolean(work) && work === await patchId([`${landedSha}^`, landedSha]);
}

export async function setPrStrategy({
    cwd = process.cwd(),
    slug,
    strategy,
    rationale,
    estimatedPrs,
    maxConcurrentWorkers,
    adaptive = false,
    publication,
    scheduled,
    planningOnly,
    noPush,
    autoMerge,
    profile,
    learn,
    spikeHypotheses,
    slices,
    inventory,
    proof,
    reason,
    lockTimeoutMs,
} = {}) {
    if (proof !== undefined && !["observed", "reported"].includes(proof)) {
        throw new Error("Invalid 'proof'. Use observed (Keel runs the checks) or reported.");
    }
    if (strategy !== undefined && !PR_STRATEGIES.includes(strategy)) {
        throw new Error(
            `Unknown strategy '${strategy}'. Expected one of: ${PR_STRATEGIES.join(", ")}.`,
        );
    }
    if (rationale !== undefined && (typeof rationale !== "string" || !rationale.trim())) {
        throw new Error("A concise 'rationale' is required when locking a PR strategy.");
    }
    if (
        estimatedPrs !== undefined &&
        (!Number.isSafeInteger(estimatedPrs) || estimatedPrs < 1)
    ) {
        throw new Error("Invalid 'estimatedPrs': expected a positive integer.");
    }
    if (typeof adaptive !== "boolean" || (adaptive && maxConcurrentWorkers != null)) {
        throw new Error("Choose adaptive scheduling or an explicit maxConcurrentWorkers, not both.");
    }
    if (profile !== undefined && !WORKFLOW_PROFILES.includes(profile)) {
        throw new Error(
            `Unknown workflow profile '${profile}'. Expected one of: ${WORKFLOW_PROFILES.join(", ")}.`,
        );
    }
    if (learn !== undefined && typeof learn !== "boolean") {
        throw new Error("Invalid 'learn': expected a boolean.");
    }
    if (slices !== undefined && !Array.isArray(slices)) {
        throw new Error("Invalid 'slices': expected an array.");
    }
    if (spikeHypotheses !== undefined && !Array.isArray(spikeHypotheses)) {
        throw new Error("Invalid 'spikeHypotheses': expected an array.");
    }

    return mutateWorkstream({
        cwd,
        slug,
        lockTimeoutMs,
        mutate(ws, _dir, mergedSnapshot) {
            const prevStrategy = ws.strategy || {};
            const policy = resolveRunPolicy(prevStrategy, {
                maxConcurrentWorkers: adaptive ? null : maxConcurrentWorkers,
                publication, scheduled, planningOnly, noPush, autoMerge,
            });
            if (scheduled === false && ws.automation?.state === "active") {
                throw new Error("Pause the workstream's own automation before disabling scheduled wakes.");
            }
            const selectedStrategy = strategy !== undefined ? strategy : prevStrategy.selected;
            if (!PR_STRATEGIES.includes(selectedStrategy)) {
                throw new Error(
                    `Unknown strategy '${selectedStrategy}'. Expected one of: ${PR_STRATEGIES.join(", ")}.`,
                );
            }
            const effectiveRationale =
                rationale !== undefined ? rationale.trim() : String(prevStrategy.rationale || ws.title).trim();

            const openProductQuestions = (ws.openQuestions || []).filter(
                (q) => q.status === "open" && q.kind === "product",
            );
            if (selectedStrategy !== "spike-then-carve" && openProductQuestions.length > 0) {
                throw new Error(
                    `Cannot lock production PR strategy '${selectedStrategy}' while product decisions remain open: ${openProductQuestions.map((q) => q.id).join(", ")}. Resolve them first (e.g. via /grill-docs auto) or run a spike.`,
                );
            }

            const prevSlices = mergedSnapshot.strategy?.slices ?? [];
            if (slices !== undefined) {
                slices = effectiveSlices(slices.map(withPatterns), mergedSnapshot.sliceRecords);
                for (const slice of slices) {
                    validateDispatchPolicy(slice);
                    if (slice.maxFixRounds != null && (!Number.isSafeInteger(slice.maxFixRounds) || slice.maxFixRounds < 1)) {
                        throw new Error("Invalid maxFixRounds. Use a positive integer or omit for adaptive retries.");
                    }
                    const prior = prevSlices.find(s => s.sliceId === slice.sliceId);
                    if (policy.publication === "local" ||
                        (prior?.noPush && (slice.noPush !== false || mergedSnapshot.sliceRecords[slice.sliceId]))) {
                        slice.noPush = true;
                    }
                    if (prior?.protectedGlobs?.length) {
                        slice.protectedGlobs = [...new Set([...prior.protectedGlobs, ...(slice.protectedGlobs ?? [])])];
                    }
                }
                validateSliceGraph(slices);
                validateParallelFileFencing(slices);
            }
            const nextSlices =
                slices !== undefined
                    ? slices.map((s) => {
                          return {
                              ...s,
                              sliceId: s.sliceId,
                              title: String(s.title || s.sliceId).trim(),
                              summary: String(s.summary || "").trim(),
                              prove: normalizeTests(s.prove, s.sliceId),
                              dependsOn: Array.isArray(s.dependsOn) ? [...s.dependsOn] : [],
                              files: Array.isArray(s.files) ? [...s.files] : [],
                              ownedGlobs: Array.isArray(s.ownedGlobs) ? [...s.ownedGlobs] : [],
                              exclusiveResources: normalizeExclusiveResources(
                                  s.exclusiveResources,
                                  s.sliceId,
                              ),
                              exitPredicate:
                                  String(s.exitPredicate || "").trim() ||
                                  (Array.isArray(s.verificationCmds) &&
                                  s.verificationCmds.length > 0
                                      ? s.verificationCmds.join(" && ")
                                      : "All targeted tests, typecheck, and 2-axis code-review pass at HEAD"),
                              recommendedSkills:
                                  Array.isArray(s.recommendedSkills) &&
                                  s.recommendedSkills.length > 0
                                      ? eligibleRecommendations(s.recommendedSkills, inventory)
                                      : [],
                              maxFixRounds: adaptive ? null : s.maxFixRounds ?? null,
                              verificationCmds: Array.isArray(s.verificationCmds)
                                  ? [...s.verificationCmds]
                                  : [],
                          };
                      })
                    : adaptive ? prevSlices.map(s => ({ ...s, maxFixRounds: null })) : prevSlices;

            const prevSliceMap = new Map(prevSlices.map((s) => [s.sliceId, s]));
            const nextSliceMap = new Map(nextSlices.map((s) => [s.sliceId, s]));
            for (const [recordSliceId, rawRec] of Object.entries(
                mergedSnapshot?.sliceRecords || {},
            )) {
                if (!rawRec || rawRec.malformed) continue;
                const rec = normalizeRecord(rawRec);
                const replacement = nextSliceMap.get(recordSliceId);
                if (!holdsReservation(rec) && !rec.parked) {
                    const planned = prevSliceMap.get(recordSliceId);
                    const delivered = rec.pr === "open" || (rec.pr !== "merged" && rec.verification === "passed");
                    if (delivered && planned && (!replacement || !sameFence(planned, replacement))) {
                        throw new Error(`Slice '${recordSliceId}' is already verified or has an open PR, so its files cannot change. Close that PR or plan the extra files as a new slice.`);
                    }
                    continue;
                }
                if (!replacement) {
                    throw new Error(
                        `Cannot replace plan: active attempt on slice '${recordSliceId}' would be stranded.`,
                    );
                }
                const previous = prevSliceMap.get(recordSliceId);
                if (previous && !sameMembers(previous.dependsOn, replacement.dependsOn)) {
                    throw new Error(
                        `Cannot replace plan: changing dependencies on active slice '${recordSliceId}' would strand its attempt.`,
                    );
                }
                if (previous && !sameFence(previous, replacement)) {
                    throw new Error(`Cannot change the fence or reservations of active slice '${recordSliceId}'.`);
                }
            }

            // Asking for less after work has started is allowed, but never silently.
            const now = new Date().toISOString();
            const relaxed = slices === undefined ? [] : prevSlices.filter(s => mergedSnapshot.sliceRecords[s.sliceId]?.attempt).flatMap(before => {
                const { tests, commands } = relaxations(before, nextSliceMap.get(before.sliceId));
                if (tests.length && !reason?.trim()) {
                    throw new Error(`'${before.sliceId}' has started, and this plan would stop requiring: ${tests.join("; ")}. Keep it, or pass a reason. The audit shows the user what was dropped and why.`);
                }
                return [...tests, ...commands].map(dropped => ({ sliceId: before.sliceId, dropped, reason: reason?.trim() || "No reason given", at: now }));
            });

            const effectiveProfile =
                profile !== undefined ? profile : prevStrategy.profile ?? "standard";
            const effectiveLearn = learn !== undefined ? learn : prevStrategy.learn ?? false;
            const effectiveHypotheses =
                spikeHypotheses !== undefined
                    ? spikeHypotheses.map((h) => String(h).trim()).filter(Boolean)
                    : prevStrategy.spikeHypotheses ?? [];
            const effectiveEstimatedPrs =
                estimatedPrs !== undefined
                    ? estimatedPrs
                    : slices !== undefined
                      ? nextSlices.length || 1
                      : prevStrategy.estimatedPrs || nextSlices.length || 1;

            for (const slice of nextSlices) {
                for (const argv of proof === "reported" ? [] : plannedChecks(slice)) assertCheckOnly(argv);
            }
            const hasChecks = nextSlices.some(slice => slice.verificationCmds?.length || slice.prove?.length);
            ws.strategy = {
                ...prevStrategy,
                selected: selectedStrategy,
                proof: proof ?? prevStrategy.proof ?? (hasChecks ? "observed" : "reported"),
                rationale: effectiveRationale,
                estimatedPrs: effectiveEstimatedPrs,
                ...policy,
                planningOnly: prevStrategy.planningOnly === true || planningOnly === true,
                profile: effectiveProfile,
                learn: effectiveLearn,
                spikeHypotheses: effectiveHypotheses,
                slices: nextSlices,
                ...(relaxed.length ? { relaxed: [...prevStrategy.relaxed ?? [], ...relaxed] } : {}),
            };
            ws.stage =
                selectedStrategy === "spike-then-carve" && nextSlices.length === 0
                    ? "spike"
                    : "execute";
        },
    });
}

export async function computeWorkstreamFrontier({
    cwd = process.cwd(),
    slug,
    externalObservations,
    prefer,
} = {}) {
    const { root, topology } = await resolveStoreRoot(cwd, { create: false });
    const targetSlug = slug ? assertValidSlug(slug, "workstream slug") : readActiveSlug(root);
    if (!targetSlug) throw new Error("No active workstream.");
    const ws = loadMergedWorkstream(root, targetSlug);
    if (!ws) throw new Error(`Workstream '${targetSlug}' does not exist.`);

    const gitObs = topology.isGitRepo ? await observeLiveGit(cwd, ws) : {};
    const frontierObs = toFrontierObservations(ws, gitObs, externalObservations);
    return computeFrontier(ws, frontierObs, { prefer });
}

export async function recordSpike({
    cwd = process.cwd(),
    slug,
    branch,
    worktreePath,
    baseSha,
    headSha,
    prNumber,
    prUrl,
    findings = [],
    lockTimeoutMs,
}) {
    if (baseSha && !isValidGitOid(baseSha)) throw new Error(`Invalid baseSha '${baseSha}'.`);
    if (headSha && !isValidGitOid(headSha)) throw new Error(`Invalid headSha '${headSha}'.`);

    return mutateWorkstream({
        cwd,
        slug,
        lockTimeoutMs,
        mutate(ws) {
            ws.spike = {
                ...(ws.spike || {}),
                branch: branch || ws.spike?.branch,
                worktreePath: worktreePath || ws.spike?.worktreePath,
                baseSha: baseSha || ws.spike?.baseSha,
                headSha: headSha || ws.spike?.headSha,
                prNumber: prNumber ?? ws.spike?.prNumber,
                prUrl: prUrl || ws.spike?.prUrl,
                recordedAt: new Date().toISOString(),
            };
            for (const finding of findings) {
                if (finding?.claim && finding?.evidence) {
                    ws.empiricalFacts.push({
                        id: nextId("F", ws.empiricalFacts),
                        claim: String(finding.claim).trim(),
                        evidence: String(finding.evidence).trim(),
                        verifiedAt: new Date().toISOString(),
                    });
                }
            }
            ws.stage = "carve";
        },
    });
}

function sliceRecord(ws, sliceId) {
    const slice = ws.strategy?.slices?.find(item => item.sliceId === sliceId);
    if (!slice) throw new Error(`Slice '${sliceId}' is not defined in workstream '${ws.slug}'. Defined: ${(ws.strategy?.slices ?? []).map(s => s.sliceId).join(", ") || "none"}.`);
    const record = ws.sliceRecords[sliceId] ?? normalizeRecord({ sliceId });
    if (record.malformed || record.sliceId !== sliceId) {
        throw new Error(`Slice '${sliceId}' record is malformed.`);
    }
    return { slice, record };
}

function commitSlice(root, slug, record) {
    const dir = workstreamDir(root, slug);
    atomicWriteJson(join(dir, "slices", `${record.sliceId}.json`), record);
    refreshBriefInLock(root, slug, record, "slice");
    return record;
}

export async function recordWorkerEvidence({ cwd = process.cwd(), slug, sliceId, action, ...request }) {
    assertValidSlug(sliceId, "sliceId");
    const { root } = await resolveStoreRoot(cwd, { create: false });
    const target = resolveTargetSlug(root, slug);
    const dir = workstreamDir(root, target);
    return withFileLock(join(dir, "workstream.lock"), async () => {
        const ws = loadMergedWorkstream(root, target);
        if (!ws) throw new Error(`Unknown workstream '${target}'.`);
        const { slice, record } = sliceRecord(ws, sliceId);
        let next;
        if (action === "park" || action === "unpark") {
            const { reason, owner, condition, expectedRevision, attemptId, conditionEvidence } = request;
            if (action === "park" && condition?.type === "dependency" && !ws.strategy.slices.some(s => s.sliceId === condition.value && s.sliceId !== sliceId)) {
                throw new Error(`A dependency must be another slice in this plan (${ws.strategy.slices.map(s => s.sliceId).join(", ")}). Use type 'external' for anything else.`);
            }
            if (action === "unpark" && record.parked?.condition.type === "dependency" &&
                ws.strategy.slices.some(s => s.sliceId === record.parked.condition.value)) {
                const dependency = record.parked.condition.value;
                const observed = await observeLiveGit(cwd, ws);
                if (ws.sliceRecords[dependency]?.pr !== "merged" || !observed.slices[dependency]?.landingConfirmed) {
                    throw new Error("The parked dependency has no confirmed landing.");
                }
            }
            next = transition(record, { type: action, expectedRevision, attemptId, reason, owner, condition },
                { conditionEvidence });
        } else if (action === "record_retry") {
            next = recordRetry(slice, record, request);
        } else if (action === "complete_local") {
            const live = await observeGit({ cwd, ws });
            const needsCommit = ws.strategy.slices.filter(s => s.dependsOn?.includes(sliceId)).map(s => s.sliceId);
            next = await finishLocal(slice, record, live.slices[sliceId], request,
                { strategy: ws.strategy, storeDir: dir, baseBranch: ws.baseBranch, needsCommit });
            if (next === record) return record;
        } else {
            throw new Error(`Unknown evidence action '${action}'.`);
        }
        return commitSlice(root, target, { ...next, updatedAt: new Date().toISOString() });
    });
}

export async function rememberRequest({ cwd = process.cwd(), slug, messages }) {
    if (!messages?.length) return null;
    const { root } = await resolveStoreRoot(cwd, { create: false });
    const parent = join(root, "workstreams");
    return mutateWorkstream({ cwd, slug, mutate(ws) {
        // A message that started another goal is not about this one.
        const elsewhere = new Set();
        for (const other of existsSync(parent) ? readdirSync(parent) : []) {
            if (other === ws.slug) continue;
            try {
                for (const item of readJsonOrNull(join(parent, other, "workstream.json"))?.request ?? []) if (item.id) elsewhere.add(item.id);
            } catch {}
        }
        const merged = mergeRequest(ws.request, messages, elsewhere);
        if (merged === ws.request || !merged.length) return false;
        ws.request = merged;
    } });
}

/** Finds the ticket a worker owns from its checkout or attempt ID, so workers need no other identifiers. */
export async function locateWorker({ cwd = process.cwd(), attemptId } = {}) {
    const { root, topology } = await resolveStoreRoot(cwd, { create: false });
    if (!topology.isGitRepo) throw new Error(`'${cwd}' is not a Git checkout. Run this from the ticket's checkout or pass --cwd.`);
    const checkout = topology.currentCheckoutRoot;
    const parent = join(root, "workstreams");
    const matches = [];
    const unreadable = [];
    for (const slug of existsSync(parent) ? readdirSync(parent) : []) {
        let ws;
        try {
            ws = loadMergedWorkstream(root, slug);
        } catch {
            unreadable.push(slug);
            continue;
        }
        for (const slice of ws?.strategy?.slices ?? []) {
            const record = ws.sliceRecords[slice.sliceId];
            if (!record?.attempt || record.malformed) continue;
            const mine = attemptId ? record.attempt.id === attemptId
                : canonicalComparePath(record.worktreePath) === canonicalComparePath(checkout);
            if (mine) matches.push({ ws, slice, record });
        }
    }
    const open = matches.filter(({ record }) => record.attempt.releasedAt == null);
    const found = open.length ? open : matches.filter(({ record }) => record.implementation === "done");
    if (found.length !== 1) {
        throw new Error(found.length
            ? `Several tickets use this ${attemptId ? "attempt ID" : "checkout"}: ${found.map(m => `${m.ws.slug}/${m.slice.sliceId}`).join(", ")}. Ask the coordinator.`
            : attemptId ? `No ticket has attempt '${attemptId}' in this repository. Copy the start command from your ticket.`
                : `No Keel ticket is linked to '${checkout}'. Run the start command from your ticket first.${
                    unreadable.length ? ` These saved workstreams could not be read: ${unreadable.join(", ")}.` : ""}`);
    }
    return { ...found[0], checkout, topology, storeDir: workstreamDir(root, found[0].ws.slug) };
}

// Adds a result to a running or finished ticket without changing its state.
async function recordResult({ cwd, slug, sliceId, attemptId }, apply) {
    const { root } = await resolveStoreRoot(cwd, { create: false });
    const dir = workstreamDir(root, slug);
    return withFileLock(join(dir, "workstream.lock"), async () => {
        const ws = loadMergedWorkstream(root, slug);
        const { slice, record } = sliceRecord(ws, sliceId);
        if (record.attempt?.id !== attemptId) throw new Error("This ticket moved to another attempt while the check ran. Ask the coordinator.");
        const now = new Date().toISOString();
        const next = record.attempt.releasedAt == null
            ? transition(record, { type: "update", attemptId, expectedRevision: record.revision })
            : { ...record, revision: record.revision + 1 };
        apply({ next, slice, dir, now });
        if (["pending", "uncertain"].includes(next.attempt.delivery?.status)) {
            next.attempt = recordDelivery(next.attempt, next.attempt.delivery.key, "confirmed");
        }
        return commitSlice(root, slug, { ...next, updatedAt: now });
    });
}

/** Records a check that Keel ran itself. Only the CLI runner calls this; no tool action exposes it. */
export function recordCheckRun({ cwd = process.cwd(), run, log, ...target }) {
    return recordResult({ cwd, ...target }, ({ next, slice, dir, now }) => {
        const receipt = `receipts/${target.sliceId}-${next.revision}.log`;
        atomicWriteText(join(dir, receipt), redact(log));
        next.runs = trimRuns(slice, [...next.runs ?? [], { ...run, attemptId: target.attemptId, at: now, receipt }]);
    });
}

/** Finished tickets that only a fresh check on the base branch can vouch for, and whether this commit is the tip of that branch. */
export async function ticketsToRecheck({ cwd = process.cwd(), ws, headSha }) {
    const live = await observeLiveGit(cwd, ws);
    const slices = (ws.strategy?.slices ?? []).filter(({ sliceId }) => needsRecheck(ws.sliceRecords[sliceId], live.slices[sliceId]));
    return { slices, atTip: live.baseSha === headSha };
}

/** Saves a recheck made on the base branch. Returns the tickets whose files never changed, which stay open. */
export async function recordRecheck({ cwd = process.cwd(), checkout, slug, sliceIds, headSha, inForce, review, runs }) {
    const { root } = await resolveStoreRoot(cwd, { create: false });
    const dir = workstreamDir(root, slug);
    return withFileLock(join(dir, "workstream.lock"), async () => {
        const ws = loadMergedWorkstream(root, slug);
        assertSamePlan(ws, inForce);
        const saved = [];
        for (const sliceId of sliceIds) {
            const { slice, record } = sliceRecord(ws, sliceId);
            const revision = record.revision + 1, now = new Date().toISOString(), seen = redact(review);
            const mine = plannedChecks(slice).map(argv => runs.get(showCommand(argv)));
            const log = redact([`Rechecked at ${headSha}`, `Seen: ${seen}`, ...mine.map(run => `\nCommand: ${showCommand(run.argv)}\nExit code: ${run.exitCode}\n${run.output}`)].join("\n"));
            const path = `receipts/${sliceId}-${revision}.log`;
            const done = await recheckLocal({ cwd: checkout, slice, record, headSha, review: seen, receipt: { evidencePath: path, evidenceDigest: hashEvidence(log) } });
            if (!done) continue;
            atomicWriteText(join(dir, path), log);
            const added = mine.map(({ argv, exitCode, durationMs }) => ({ argv, exitCode, durationMs, digest: done.digest, planned: true, attemptId: done.attemptId, at: now, receipt: path }));
            commitSlice(root, slug, normalizeRecord({ ...record, revision, localCompletion: done, runs: trimRuns(slice, [...record.runs ?? [], ...added]), updatedAt: now }));
            saved.push(sliceId);
        }
        return sliceIds.filter(id => !saved.includes(id));
    });
}

/** Everything in the plan that decides what a run or a review means. */
export const planInForce = ws => JSON.stringify([ws.baseBranch, ws.strategy?.proof ?? null, ws.strategy?.slices ?? []]);

/** A result only answers the plan it was run for. */
function assertSamePlan(ws, plan) {
    if (planInForce(ws) !== plan) throw new Error("The plan changed while the checks ran, so nothing was saved. Run verify again.");
}

/** Notes the commit on which every ticket's checks passed together. */
export function recordTogether({ cwd = process.cwd(), slug, headSha, inForce, agentTests = [], review }) {
    return mutateWorkstream({ cwd, slug, mutate(ws) {
        assertSamePlan(ws, inForce);
        const plan = combinedPlan(ws), last = ws.together;
        // Running the commands again on the same work does not undo what someone already looked at.
        const seen = review ? redact(review) : last?.headSha === headSha && last.plan === plan ? last.review : undefined;
        ws.together = { headSha, plan, at: new Date().toISOString(), agentTests, ...(seen ? { review: seen } : {}) };
    } });
}

/** Keeps a failed combined run in view until a later one passes. */
export function recordTogetherFailed({ cwd = process.cwd(), slug, headSha, inForce, checks }) {
    return mutateWorkstream({ cwd, slug, mutate(ws) { assertSamePlan(ws, inForce); ws.together = { failed: { headSha, checks, at: new Date().toISOString() } }; } });
}

/** Finished tickets whose work is not in this commit. */
export async function missingFromCommit({ cwd = process.cwd(), ws, headSha }) {
    return missingFrom(ws, await observeLiveGit(cwd, ws), headSha);
}

/** Pins the code an agent is about to test, so a result cannot describe different code. */
export function recordTestStart({ cwd = process.cwd(), testId, what, by, deployed, digest, headSha, run, ...target }) {
    return recordResult({ cwd, ...target }, ({ next, now }) => {
        // Another agent may have saved a job for the same code since this one looked.
        const last = next.testing?.[testId];
        const open = stillOpen(last, { what, by, deployed }, { digest, headSha }) ? last : null;
        const jobs = [...new Set([...savedJobs(open), ...(run ? [run] : [])])];
        next.testing = { ...next.testing, [testId]: { what, by, ...(deployed ? { deployed } : {}), digest, headSha, at: open?.at ?? now, ...withJobs(jobs) } };
    });
}

/** Keeps an agent's test result and its own copy of the evidence. */
export function recordTestResult({ cwd = process.cwd(), entry, files, started, ...target }) {
    return recordResult({ cwd, ...target }, ({ next, slice, dir, now }) => {
        const stem = `receipts/${target.sliceId}-${next.revision}`;
        const evidence = files.map(({ url, name, data }, i) => {
            if (url) return { url };
            const path = `${stem}-${i + 1}-${name}`;
            mkdirSync(join(dir, "receipts"), { recursive: true });
            writeFileSync(join(dir, path), data);
            return { path, sha256: hashEvidence(data) };
        });
        const saved = { ...entry, attemptId: target.attemptId, at: now, evidence };
        const report = `${JSON.stringify(saved, null, 2)}\n`;
        atomicWriteText(join(dir, `${stem}.json`), report);
        const tests = [...next.tests ?? [], { ...saved, receipt: { path: `${stem}.json`, sha256: hashEvidence(report) } }];
        const latest = new Set((slice.prove ?? []).map(item => tests.findLast(test => test.id === item.id)));
        next.tests = tests.filter((test, i) => i >= tests.length - 50 || latest.has(test));
        // Close only the job this report is about. The others may still bring a result.
        const { [entry.id]: last, ...others } = next.testing ?? {};
        const about = entry.run ?? started?.run;
        const samePin = last?.digest === started?.digest && last?.what === started?.what && last?.by === started?.by && last?.headSha === started?.headSha;
        const jobs = savedJobs(last).filter(job => job !== about);
        next.testing = !last || (samePin && !jobs.length) ? others : { ...others, [entry.id]: samePin ? { ...last, run: undefined, earlier: undefined, ...withJobs(jobs) } : last };
    });
}

function recoverySnapshot(ws, gitObs, external, adapter, loadedSkillVersion) {
    const observations = toFrontierObservations(ws, gitObs, external);
    const policy = resolveRunPolicy(ws.strategy ?? {});
    const frontier = computeFrontier(ws, observations);
    const { findings } = reconcile(ws, gitObs, external, provenance(ws.strategy ?? {}, adapter, loadedSkillVersion));
    return { workstream: ws, policy, observations, frontier, findings };
}

export async function claimSlice({
    cwd = process.cwd(),
    slug,
    sliceId,
    attemptId,
    expectedRevision,
    targetBranch,
    baseSha,
    adoptLegacy = false,
    launchMode,
    repoRoot,
    worktreePath,
    adapter,
    loadedSkillVersion,
    preflightOnly = false,
    snapshotRevision,
    externalObservations,
    lockTimeoutMs,
} = {}) {
    const absent = [
        ...(sliceId === undefined ? ["sliceId"] : []),
        ...(!preflightOnly && (typeof attemptId !== "string" || !attemptId.trim()) ? ["a nonempty attemptId"] : []),
        ...(!preflightOnly && expectedRevision === undefined ? ["expectedRevision (0 for new work)"] : []),
    ];
    if (absent.length > 1 || absent[0]?.includes("attemptId") || absent[0] === "sliceId") {
        throw new Error(`Claim requires ${absent.join(", ")}. The 'begin' action fills these in for you.`);
    }
    const validSlice = assertValidSlug(sliceId, "sliceId");
    const cleanAttemptId = preflightOnly ? null : attemptId.trim();
    if (targetBranch !== undefined) assertValidGitRef(targetBranch, "targetBranch");
    if (baseSha !== undefined && !isValidGitOid(baseSha)) {
        throw new Error(`Invalid baseSha '${baseSha}'.`);
    }

    const { root, topology } = await resolveStoreRoot(cwd);
    const targetSlug = resolveTargetSlug(root, slug);
    const dir = workstreamDir(root, targetSlug);
    const lock = join(dir, "workstream.lock");
    if (!existsSync(join(dir, "workstream.json"))) {
        throw new Error(`Workstream '${targetSlug}' does not exist.`);
    }

    let remote;
    if (launchMode === "remote" && topology.isGitRepo &&
        (!repoRoot || canonicalComparePath(repoRoot) === canonicalComparePath(topology.mainRepoRoot))) {
        const before = loadMergedWorkstream(root, targetSlug);
        const { slice } = sliceRecord(before, validSlice);
        const observations = toFrontierObservations(before, await observeLiveGit(cwd, before), externalObservations);
        const base = resolveSliceBase(before, slice, observations);
        if (base.branch) remote = await observeRemoteTip(topology.mainRepoRoot, base.branch);
    }

    return withFileLock(
        lock,
        async () => {
            const ws = loadMergedWorkstream(root, targetSlug);
            if (!ws) throw new Error(`Workstream '${targetSlug}' does not exist.`);

            const { slice: plannedSlice, record: prev } = sliceRecord(ws, validSlice);
            if (ws.strategy.profile === "explore") throw new Error("The explore profile cannot launch production work.");
            if (preflightOnly) expectedRevision = prev.revision;
            if (prev.pr === "merged") {
                throw new Error("A merged slice is terminal.");
            }
            const used = record => record.attempt?.id === cleanAttemptId ||
                record.previousAttempts?.some(attempt => attempt.id === cleanAttemptId);
            if (!preflightOnly && used(prev)) {
                return { ...prev, acquired: false };
            }
            if (prev.parked) throw new Error("Unpark this slice with evidence before claiming it.");
            if (ws.strategy.planningOnly) throw new Error("Planning-only work cannot launch workers.");
            if (ws.openQuestions?.some(q => q.kind === "product" && q.status === "open")) {
                throw new Error("Resolve open product questions before claiming production work.");
            }
            if (
                !Number.isSafeInteger(expectedRevision) ||
                expectedRevision < 0 ||
                expectedRevision !== prev.revision
            ) {
                throw new Error(`Missing or stale expectedRevision. '${validSlice}' is at revision ${prev.revision}.`);
            }
            if (!plannedSlice.files?.length && !plannedSlice.ownedGlobs?.length) {
                throw new Error(`Slice '${validSlice}' requires an explicit file fence before claiming.`);
            }

            const hasActiveAttempt = holdsReservation(prev);
            if (!adoptLegacy && Object.values(ws.sliceRecords).some(other => other.malformed ||
                (holdsReservation(other) && !ws.strategy.slices.some(s => s.sliceId === other.sliceId)))) {
                throw new Error("Resolve unknown worker ownership before claiming another slice.");
            }
            if (adoptLegacy) {
                if (prev.childSessionId || prev.parked) throw new Error("Recover the recorded worker before legacy adoption.");
                if (prev.attempt !== null) {
                    throw new Error(
                        `Slice '${validSlice}' already has an attempt record and does not need legacy adoption.`,
                    );
                }
            } else if (hasActiveAttempt || prev.state !== "planned") {
                throw new Error("Can only claim planned work.");
            }

            if (!preflightOnly && Object.values(ws.sliceRecords).some(used)) {
                throw new Error("Attempt ID already belongs to another slice.");
            }
            validateParallelFileFencing(ws.strategy.slices);
            const gitObs = topology.isGitRepo ? await observeLiveGit(cwd, ws) : {};
            if (snapshotRevision !== undefined) {
                const plan = planResume(recoverySnapshot(ws, gitObs, externalObservations, adapter, loadedSkillVersion));
                if (plan.snapshotRevision !== snapshotRevision || !plan.nextActions.some(a => a.sliceId === validSlice && a.type === "claim")) {
                    throw new Error("Stale revision or ineligible claim. Refresh the resume plan.");
                }
            }
            const frontierObs = toFrontierObservations(ws, gitObs, externalObservations);
            if (adoptLegacy) {
                if (!ws.sliceRecords[validSlice]) throw new Error("No legacy record to adopt.");
                ws.sliceRecords[validSlice] = { sliceId: validSlice, revision: prev.revision };
            }
            const frontier = computeFrontier(ws, frontierObs, { prefer: validSlice });
            const ready = frontier.ready.find(item => item.sliceId === validSlice);
            if (!ready) {
                const reason = frontier.blocked.find(item => item.sliceId === validSlice)?.reason;
                throw new Error(`Slice '${validSlice}' is not ready to claim (reason: ${reason ?? "unknown"}).`);
            }
            const preflight = await inspectLaunch(await resolveRepoTopology(cwd), plannedSlice, ready, {
                launchMode, repoRoot, worktreePath, remote, ...(preflightOnly ? { baseSha, targetBranch } : {}),
            });
            if (reservedCheckout(Object.values(ws.sliceRecords), validSlice, preflight.worktreePath)) {
                preflight.problems.push("worker checkout already reserved");
            }
            if (preflightOnly || preflight.problems.length) return { acquired: false, preflight };
            const now = new Date().toISOString();
            const { record } = transition(
                adoptLegacy ? ws.sliceRecords[validSlice] : prev,
                { type: "claim", attemptId: cleanAttemptId, expectedRevision, targetBranch, baseSha },
                { targetBranch: ready.suggestedBaseBranch, baseSha: ready.baseSha, now },
            );
            const committed = normalizeRecord({
                ...prev,
                ...record,
                ...(prev.attempt ? { previousAttempts: [...(prev.previousAttempts ?? []), prev.attempt] } : {}),
                attempt: {
                    ...record.attempt,
                    preflight,
                    ...(preflight.requireCheckout ? { workerReady: false } : {}),
                    provenance: provenance(ws.strategy, adapter, loadedSkillVersion),
                    delivery: { key: randomBytes(16).toString("hex"), status: "pending" },
                },
                checks: prev.checks,
                pr: prev.pr,
                implementation: prev.implementation === "blocked" ? "blocked" : "in_progress",
                updatedAt: now,
            });
            commitSlice(root, targetSlug, committed);
            return { ...committed, acquired: true, preflight };
        },
        { timeoutMs: lockTimeoutMs },
    );
}

export async function amendOwnership({
    cwd = process.cwd(), slug, sliceId, attemptId, expectedRevision, files, reason, lockTimeoutMs, widen = false, coordinator = false,
}) {
    assertValidSlug(sliceId, "sliceId");
    if (typeof reason !== "string" || !reason.trim()) throw new Error("An amendment reason is required.");
    const { root, topology } = await resolveStoreRoot(cwd, { create: false });
    const target = resolveTargetSlug(root, slug);
    const dir = workstreamDir(root, target);
    return withFileLock(join(dir, "workstream.lock"), async () => {
        const ws = loadMergedWorkstream(root, target);
        if (!ws) throw new Error(`Workstream '${target}' does not exist.`);
        const { slice, record } = sliceRecord(ws, sliceId);
        const next = transition(record, { type: "update", attemptId, expectedRevision });
        if (Object.values(ws.sliceRecords).some(other => other.malformed ||
            (holdsReservation(other) && !ws.strategy.slices.some(s => s.sliceId === other.sliceId)))) {
            throw new Error("Unresolved live ownership. Escalate to coordinator.");
        }
        const added = ownershipDelta(ws.strategy.slices, slice, record, files, {
            widen, coordinator, reason, expectedRevision,
            protectedGlobs: ws.strategy.slices.flatMap(s => s.protectedGlobs ?? []),
        });
        if (!added.length) return record;
        if (widen && record.worktreePath &&
            canonicalComparePath(topology.currentCheckoutRoot) === canonicalComparePath(record.worktreePath)) {
            throw new Error("Ask the coordinator to widen scope from its own checkout.");
        }
        assertScopedFiles(record.worktreePath ?? topology.currentCheckoutRoot, added);
        const now = new Date().toISOString();
        next.ownershipAmendments = [...(record.ownershipAmendments ?? []),
            { files: added, reason: reason.trim(), attemptId, revision: next.revision, at: now, widened: widen }];
        if (next.checks.verifiedHeadSha || next.verification === "passed") {
            next.verification = "stale";
            next.checks.fenceClean = null;
        }
        if (next.localCompletion) next.localCompletion = { ...next.localCompletion, status: "stale" };
        return commitSlice(root, target, normalizeRecord({ ...next, updatedAt: now }));
    }, { timeoutMs: lockTimeoutMs });
}

export async function releaseSlice({
    cwd = process.cwd(),
    slug,
    sliceId,
    attemptId,
    expectedRevision,
    reason,
    spawnFailed,
    workerStopped,
    notes,
    lockTimeoutMs,
} = {}) {
    const validSlice = assertValidSlug(sliceId, "sliceId");
    const { root } = await resolveStoreRoot(cwd);
    const targetSlug = resolveTargetSlug(root, slug);
    const dir = workstreamDir(root, targetSlug);
    const lock = join(dir, "workstream.lock");
    if (!existsSync(join(dir, "workstream.json"))) {
        throw new Error(`Workstream '${targetSlug}' does not exist.`);
    }

    const resolvedSpawnFailed =
        spawnFailed !== undefined
            ? spawnFailed === true
            : reason === "spawn_failed" || reason === "failed_launch";
    const resolvedWorkerStopped =
        workerStopped !== undefined
            ? workerStopped === true
            : reason === "worker_stopped" || reason === "stopped";

    return withFileLock(
        lock,
        async () => {
            const ws = loadMergedWorkstream(root, targetSlug);
            if (!ws) throw new Error(`Workstream '${targetSlug}' does not exist.`);

            const { record } = sliceRecord(ws, validSlice);
            const now = new Date().toISOString();
            const released = transition(
                record,
                {
                    type: "release",
                    attemptId,
                    expectedRevision,
                    ...(notes !== undefined ? { notes } : {}),
                },
                {
                    spawnFailed: resolvedSpawnFailed,
                    workerStopped: resolvedWorkerStopped,
                    now,
                },
            );
            const committed = {
                ...released,
                attempt:
                    typeof reason === "string" && reason.trim()
                        ? { ...released.attempt, releaseReason: reason.trim() }
                        : released.attempt,
                updatedAt: now,
            };

            return commitSlice(root, targetSlug, committed);
        },
        { timeoutMs: lockTimeoutMs },
    );
}

const VALID_UPDATE_STATES = new Set([
    "planned",
    "in_progress",
    "blocked",
    "pr_open",
    "verified",
    "merged",
]);
const VALID_PR_STATUSES = new Set(["open", "closed", "merged", "none"]);

export async function updateSliceStatus({
    cwd = process.cwd(),
    slug,
    sliceId,
    attemptId,
    expectedRevision,
    branch,
    worktreePath,
    childSessionId,
    deliveryKey,
    deliveryStatus,
    workerProof,
    targetBranch,
    baseSha,
    headSha,
    landedSha,
    prNumber,
    prUrl,
    prStatus,
    workerFinished,
    coordinator = false,
    state,
    checks,
    carveRequired,
    notes,
    lockTimeoutMs,
} = {}) {
    const validSlice = assertValidSlug(sliceId, "sliceId");
    if (baseSha !== undefined && baseSha !== null && !isValidGitOid(baseSha)) {
        throw new Error(`Invalid baseSha '${baseSha}'.`);
    }
    if (headSha !== undefined && headSha !== null && !isValidGitOid(headSha)) {
        throw new Error(`Invalid headSha '${headSha}'.`);
    }
    if (landedSha !== undefined && landedSha !== null && !isValidGitOid(landedSha)) {
        throw new Error(`Invalid landedSha '${landedSha}'.`);
    }
    if (targetBranch !== undefined && targetBranch !== null) {
        assertValidGitRef(targetBranch, "targetBranch");
    }
    if (branch !== undefined && branch !== null) {
        assertValidGitRef(branch, "branch");
    }
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        throw new Error("Missing or stale expectedRevision.");
    }
    if (state !== undefined && !VALID_UPDATE_STATES.has(state)) {
        throw new Error(`Invalid slice state '${state}'.`);
    }
    if (state === "planned") {
        throw new Error("Use releaseSlice with confirmed spawnFailed to return unstarted work to planned.");
    }
    if (prStatus !== undefined && !VALID_PR_STATUSES.has(prStatus)) {
        throw new Error(`Invalid prStatus '${prStatus}'.`);
    }
    if (
        (prStatus === "merged" && state !== undefined && state !== "merged") ||
        (state === "merged" && prStatus !== undefined && prStatus !== "merged") ||
        (state === "pr_open" && prStatus !== undefined && prStatus !== "open")
    ) {
        throw new Error(`Conflicting state '${state}' and prStatus '${prStatus}'.`);
    }

    const effectivePrStatus =
        prStatus ?? (state === "merged" ? "merged" : state === "pr_open" ? "open" : undefined);
    const wantsVerify = state === "verified" || checks !== undefined;
    const wantsMerge = effectivePrStatus === "merged";
    const wantsFinish = workerFinished === true;
    const wantsBlock = state === "blocked";
    const wantsResume = state === "in_progress";

    const { root, topology } = await resolveStoreRoot(cwd);
    const targetSlug = resolveTargetSlug(root, slug);
    const dir = workstreamDir(root, targetSlug);
    const lock = join(dir, "workstream.lock");
    if (!existsSync(join(dir, "workstream.json"))) {
        throw new Error(`Workstream '${targetSlug}' does not exist.`);
    }

    const candidate = { branch, worktreePath, targetBranch, landedSha };
    const observeCandidate = async (ws, record, recheck = false) => {
        const updated = { ...record };
        for (const [key, value] of Object.entries(candidate)) {
            if (value !== undefined) updated[key] = value;
        }
        let strategy = ws.strategy;
        if (recheck) {
            const graph = new Map(strategy.slices.map(slice => [slice.sliceId, slice]));
            const required = new Set([validSlice]);
            for (const id of required) {
                for (const parent of graph.get(id).dependsOn ?? []) required.add(parent);
            }
            strategy = { ...strategy, slices: strategy.slices.filter(slice => required.has(slice.sliceId)) };
        }
        return observeLiveGit(cwd, {
            ...ws, strategy, sliceRecords: { ...ws.sliceRecords, [validSlice]: updated },
        });
    };
    const planSnapshot = ws => JSON.stringify([ws.baseBranch, ws.strategy, ws.carveSummary]);
    let auditedFence = null;
    let checksSource = "reported";
    let sourceDigest = null;
    let observedPlan;
    if (wantsVerify || wantsMerge) {
        const preWs = loadMergedWorkstream(root, targetSlug);
        if (!preWs) throw new Error(`Workstream '${targetSlug}' does not exist.`);
        const { slice: preSlice, record: preRec } = sliceRecord(preWs, validSlice);
        observedPlan = planSnapshot(preWs);
        if (preRec.pr === "merged") throw new Error("A merged slice is terminal.");
        if (expectedRevision !== preRec.revision) {
            throw new Error("Missing or stale expectedRevision.");
        }
        const preActive = Boolean(preRec.attempt && preRec.attempt.releasedAt == null);
        if (preActive ? !attemptId || attemptId !== preRec.attempt.id : attemptId != null) {
            throw new Error("Missing or superseded attemptId.");
        }

        const purportsPassing =
            checks?.testsPassed === true &&
            checks?.codeReviewClean === true &&
            checks?.fenceClean !== false;
        if (!topology.isGitRepo) throw new Error("Verification and landing require a Git repository.");
        const preObs = await observeCandidate(preWs, preRec);
        if (purportsPassing) {
            if (!baseSha || !headSha) throw new Error("Verification requires explicit baseSha and headSha.");
            const preObsSlice = preObs.slices?.[validSlice];
            if (!preObsSlice || preObsSlice.problems?.length) {
                throw new Error(
                    `Cannot audit slice '${validSlice}' with unresolved checkout/ref problems: ${(preObsSlice?.problems || ["unknown"]).join(", ")}.`,
                );
            }
            if (!preObsSlice.worktreePath) {
                throw new Error(
                    `Cannot audit slice '${validSlice}': no active checked-out worktree found for branch.`,
                );
            }
            if (baseSha === headSha || !await isGitAncestor(preObsSlice.worktreePath, baseSha, headSha)) {
                throw new Error(baseSha === headSha
                    ? `Slice '${validSlice}' has no commits beyond ${baseSha.slice(0, 7)}, so there is nothing to verify.`
                    : `Head ${headSha.slice(0, 7)} is not built on ${baseSha.slice(0, 7)}. Rebase the branch and rerun the checks.`);
            }
            const auditResult = await auditFence({
                cwd: preObsSlice.worktreePath,
                slice: preSlice,
                baseSha,
                headSha,
            });
            if (auditResult.outside.length > 0) {
                throw new Error(
                    `Fence audit failed for slice '${validSlice}': paths outside fence: ${auditResult.outside.join(", ")}.`,
                );
            }
            auditedFence = preObsSlice;
            if (preRec.attempt?.preflight?.launchMode !== "remote") {
                const worktree = preObsSlice.worktreePath;
                const { digest, manifest } = await fingerprintLocal({ cwd: worktree, slice: preSlice, baseSha });
                const missing = await untestedInCommit({ cwd: worktree, slice: preSlice, manifest });
                if (missing.length) {
                    throw new Error(`The commit does not contain the tested version of: ${missing.join(", ")}. Git may be ignoring these files. Commit them (git add -f if needed), then finish again.`);
                }
                sourceDigest = digest;
                checksSource = checkSource(preWs.strategy, preSlice, preRec, digest, { storeDir: dir, headSha });
            }
        }
    }

    return withFileLock(
        lock,
        async () => {
            const ws = loadMergedWorkstream(root, targetSlug);
            if (!ws) throw new Error(`Workstream '${targetSlug}' does not exist.`);

            const { slice: plannedSlice, record: prev } = sliceRecord(ws, validSlice);
            if (plannedSlice.noPush && (prNumber != null || prUrl || ["open", "merged"].includes(effectivePrStatus))) {
                throw new Error("A no-push slice cannot publish a PR. Use complete_local.");
            }
            if (expectedRevision !== prev.revision) {
                throw new Error(`Missing or stale expectedRevision. '${validSlice}' is at revision ${prev.revision}. Check what changed before retrying.`);
            }

            if (observedPlan && observedPlan !== planSnapshot(ws)) {
                throw new Error("Plan changed during verification. Refresh and retry.");
            }

            let liveObs = null;
            let liveSlice = null;
            let effectiveCarveRequired = false;
            if (wantsVerify || wantsMerge) {
                effectiveCarveRequired = carveRequired === true || prev.carveRequired === true ||
                    ws.carveSummary?.plannedSlices.includes(validSlice);
                liveObs = await observeCandidate(ws, prev, true);
                liveSlice = liveObs.slices[validSlice];
            }

            if (auditedFence) {
                const resolved = resolveSliceBase(ws, plannedSlice, liveObs);
                if (
                    !liveSlice ||
                    liveSlice.problems?.length ||
                    liveSlice.dirty !== false ||
                    liveSlice.worktreePath !== auditedFence.worktreePath ||
                    liveSlice.branch !== auditedFence.branch ||
                    auditedFence.baseSha !== baseSha || auditedFence.headSha !== headSha ||
                    liveSlice.baseSha !== baseSha || liveSlice.headSha !== headSha ||
                    resolved.branch !== liveSlice.targetBranch || resolved.baseSha !== baseSha
                ) {
                    const tip = liveObs.slices[validSlice]?.baseSha;
                    throw new Error(liveSlice?.dirty ? `Slice '${validSlice}' has uncommitted changes. Commit them and rerun the checks.`
                        : tip && tip !== baseSha ? `${liveSlice.targetBranch} is now at ${tip.slice(0, 7)}, not ${String(baseSha).slice(0, 7)}. Rebase onto it, rerun the checks and verify again.`
                        : `Live refs changed during verification of slice '${validSlice}' (head ${liveSlice?.headSha?.slice(0, 7) ?? "unknown"}). Rerun verification.`);
                }
            }

            const now = new Date().toISOString();
            const commonFields = {
                branch, worktreePath, childSessionId, prNumber, prUrl, notes, targetBranch, baseSha, headSha,
            };
            let current = prev;
            let stepCount = 0;

            const applyStep = (type, extraEvent = {}, extraEvidence = {}) => {
                const isFirst = stepCount === 0;
                const activeNow = Boolean(current.attempt && current.attempt.releasedAt == null);
                const stepAttemptId = isFirst
                    ? attemptId
                    : activeNow
                      ? current.attempt.id
                      : undefined;
                const stepExpectedRevision = isFirst ? expectedRevision : current.revision;
                current = transition(
                    current,
                    {
                        type,
                        expectedRevision: stepExpectedRevision,
                        ...(stepAttemptId !== undefined ? { attemptId: stepAttemptId } : {}),
                        ...extraEvent,
                    },
                    {
                        now,
                        coordinator: coordinator === true,
                        ...extraEvidence,
                    },
                );
                stepCount++;
            };

            const buildMergeEvidence = async () => {
                const currentNorm = normalizeRecord(current);
                const baseStillMatches =
                    liveSlice.baseSha === currentNorm.baseSha ||
                    (liveSlice.landingConfirmed === true &&
                        (await isGitAncestor(cwd, currentNorm.baseSha, landedSha)));
                const edited = liveSlice.landingConfirmed === true && await isGitAncestor(cwd, currentNorm.headSha, landedSha)
                    ? await editedInMerge(cwd, plannedSlice, currentNorm.headSha, landedSha) : [];
                if (edited.length) {
                    // The merged result counts once its own checks have passed in the ticket's checkout.
                    const tree = liveSlice.headSha === landedSha && liveSlice.dirty === false ? liveSlice.worktreePath : null;
                    const digest = tree && (await fingerprintLocal({ cwd: tree, slice: plannedSlice, baseSha: landedSha })).digest;
                    if (!tree || unproven({ storeDir: dir, slice: plannedSlice, record: currentNorm, digest }).length) {
                        throw new Error(`These files were edited or undone while merging, after they were tested: ${edited.join(", ")}. In the ticket's checkout, run git merge --ff-only ${landedSha.slice(0, 12)}, run its checks again, then record the merge.`);
                    }
                }
                const landedHead = edited.length > 0 || !liveSlice.headSha && liveSlice.landingConfirmed === true &&
                    await isGitAncestor(cwd, currentNorm.headSha, landedSha);
                return {
                    targetBranch: ws.baseBranch,
                    baseSha: baseStillMatches ? currentNorm.baseSha : liveSlice.baseSha,
                    headSha: landedHead ? currentNorm.headSha : liveSlice.headSha,
                    dirty: liveSlice.dirty,
                    landingConfirmed: liveSlice.landingConfirmed === true &&
                        await landingCarriesWork(cwd, currentNorm.baseSha, currentNorm.headSha, landedSha),
                    landedSha: liveSlice.landingConfirmed === true ? landedSha : undefined,
                    carveRequired: effectiveCarveRequired,
                };
            };

            const steps = [];
            if (wantsVerify) {
                steps.push([state === "verified" ? "verify" : "update", {
                    targetBranch: targetBranch ?? prev.targetBranch,
                    checks: { ...checks, fenceClean: auditedFence !== null, source: checksSource, sourceDigest },
                }, { ...liveSlice, carveRequired: effectiveCarveRequired }]);
            }
            if (wantsBlock) steps.push(["block"]);
            if (wantsResume && prev.implementation === "blocked") steps.push(["resume"]);
            if (effectivePrStatus === "open") steps.push(["pr_open"]);
            if (["closed", "none"].includes(effectivePrStatus)) steps.push(["pr_close"]);
            if (wantsFinish) steps.push(["finish"]);
            if (!steps.length && !wantsMerge) steps.push(["update"]);
            for (const [type, fields, evidence] of steps) {
                applyStep(type, { ...(stepCount ? {} : commonFields), ...fields }, evidence);
            }
            if (wantsMerge) {
                applyStep("merge", { ...(stepCount ? {} : commonFields), landedSha }, await buildMergeEvidence());
            }
            if (deliveryKey !== undefined || deliveryStatus !== undefined) {
                if (!attemptId || prev.attempt?.releasedAt) throw new Error("Receipt requires an active attempt.");
                current.attempt = recordDelivery(current.attempt, deliveryKey, deliveryStatus);
            }
            const pin = prev.attempt?.preflight;
            const remote = pin?.launchMode === "remote";
            if (workerProof !== undefined && (!remote || prev.attempt.releasedAt)) {
                throw new Error("Worker proof requires an active remote attempt.");
            }
            if (remote && !prev.attempt.releasedAt) {
                if (worktreePath !== undefined || (branch !== undefined && prev.branch && prev.branch !== branch) ||
                    (baseSha !== undefined && baseSha !== pin.pinnedSha) ||
                    (targetBranch !== undefined && targetBranch !== pin.branch) ||
                    (childSessionId !== undefined && (typeof childSessionId !== "string" || !childSessionId.trim())) ||
                    (branch !== undefined && (!current.childSessionId || !branch))) {
                    throw new Error("Remote workers require a consistent session and branch, not a local checkout.");
                }
                assertUniqueWorker(ws, prev, null, current.childSessionId);
                if (workerProof !== undefined) {
                    if (!current.childSessionId || !current.branch || current.branch === pin.branch ||
                        workerProof?.sessionId !== current.childSessionId ||
                        workerProof.branch !== current.branch || workerProof.headSha !== pin.pinnedSha ||
                        !Array.isArray(workerProof.inputs) || !sameMembers(workerProof.inputs, pin.required) ||
                        (headSha !== undefined && headSha !== pin.pinnedSha)) {
                        throw new Error("Worker proof must match the remote session, branch, pinned HEAD and required inputs.");
                    }
                    current.attempt = { ...current.attempt, workerReady: true, workerProof: {
                        sessionId: current.childSessionId, branch: current.branch, headSha: pin.pinnedSha,
                        inputs: pin.required, source: "worker report", at: now,
                    } };
                }
                if (!current.attempt.workerReady && (wantsFinish || wantsVerify || effectivePrStatus || headSha !== undefined)) {
                    throw new Error("Remote worker proof required before reporting implementation.");
                }
            } else if (pin?.requireCheckout && !prev.attempt.releasedAt &&
                (worktreePath !== undefined || branch !== undefined || childSessionId !== undefined ||
                    (!prev.attempt.workerReady && (wantsFinish || wantsVerify || effectivePrStatus)))) {
                const worker = await checkWorker(prev.attempt, current.worktreePath ?? pin.worktreePath, current.branch,
                    prev.attempt.workerReady ? prev.headSha ?? prev.attempt.baseSha : null, prev.branch);
                if (prev.worktreePath && canonicalComparePath(prev.worktreePath) !== canonicalComparePath(worker.worktreePath)) {
                    throw new Error("Cannot replace the worker checkout.");
                }
                assertUniqueWorker(ws, prev, worker.worktreePath, current.childSessionId);
                if (headSha !== undefined && headSha !== worker.headSha) throw new Error("Worker HEAD mismatch.");
                Object.assign(current, worker);
                current.attempt = { ...current.attempt, workerReady: true };
            } else if (worktreePath && reservedCheckout(Object.values(ws.sliceRecords), validSlice, worktreePath)) {
                throw new Error("Worker checkout already reserved.");
            }
            const committed = {
                ...current,
                revision: prev.revision + 1,
                updatedAt: now,
            };

            return commitSlice(root, targetSlug, committed);
        },
        { timeoutMs: lockTimeoutMs },
    );
}

function assertUniqueWorker(ws, record, path, sessionId, pending = []) {
    const records = [...Object.values(ws.sliceRecords), ...pending.map(row => row.committed)];
    if (reservedCheckout(records, record.sliceId, path) || records.some(other => other !== record &&
        (other.attempt?.id === record.attempt.id || (sessionId && other.childSessionId === sessionId)))) {
        throw new Error(`Cannot apply change: ambiguous worker match for slice '${record.sliceId}'.`);
    }
}

export async function reconcileWorkstream({
    cwd = process.cwd(),
    slug,
    observations,
    externalObservations,
    apply = false,
    expectedRevisions,
    adapter,
    loadedSkillVersion,
    lockTimeoutMs,
} = {}) {
    const { root, topology } = await resolveStoreRoot(cwd, { create: false });
    const targetSlug = slug ? assertValidSlug(slug, "workstream slug") : readActiveSlug(root);
    if (!targetSlug) throw new Error("No active workstream.");
    const preWs = loadMergedWorkstream(root, targetSlug);
    if (!preWs) throw new Error(`Workstream '${targetSlug}' does not exist.`);

    const { gitObservations: providedGitObs, external } = splitReconcileObservations(
        observations,
        externalObservations,
    );
    const gitObs =
        providedGitObs !== undefined
            ? providedGitObs
            : topology.isGitRepo
              ? await observeLiveGit(cwd, preWs)
              : { baseSha: null, slices: {}, unmatchedWorktrees: [] };

    const report = reconcile(preWs, gitObs, external, provenance(preWs.strategy, adapter, loadedSkillVersion));
    if (apply !== true) return report;
    const dir = workstreamDir(root, targetSlug);
    const lock = join(dir, "workstream.lock");

    return withFileLock(
        lock,
        async () => {
            const ws = loadMergedWorkstream(root, targetSlug);
            if (!ws) throw new Error(`Workstream '${targetSlug}' does not exist.`);

            if (ws.baseBranch !== preWs.baseBranch || JSON.stringify(ws.strategy) !== JSON.stringify(preWs.strategy)) {
                throw new Error("Plan changed during reconciliation. Refresh and retry.");
            }
            for (const { sliceId } of ws.strategy?.slices ?? []) {
                const actual = ws.sliceRecords[sliceId]?.revision ?? 0;
                const snapshot = preWs.sliceRecords[sliceId]?.revision ?? 0;
                const observed = gitObs.slices?.[sliceId];
                const expected = expectedRevisions?.[sliceId] ?? observed?.expectedRevision ?? observed?.revision ?? snapshot;
                if (snapshot !== actual || expected !== actual) {
                    throw new Error(`Stale revision for slice '${sliceId}': expected ${expected}, found ${actual}.`);
                }
            }

            const ambiguousFinding = report.findings.find(
                (f) => f.code === "confirm_worker" && f.observed === "ambiguous",
            );
            if (ambiguousFinding) {
                throw new Error(
                    `Cannot apply reconciliation: ambiguous worker match for slice '${ambiguousFinding.sliceId}'.`,
                );
            }

            const bySlice = new Map();
            for (const finding of report.findings) {
                if (!finding.sliceId) continue;
                if (!bySlice.has(finding.sliceId)) bySlice.set(finding.sliceId, []);
                bySlice.get(finding.sliceId).push(finding);
            }

            const pendingWrites = [];
            const skipped = [];
            let firstRejection = null;
            const now = new Date().toISOString();

            for (const { sliceId } of ws.strategy?.slices ?? []) {
                const sliceFindings = bySlice.get(sliceId) || [];
                if (!sliceFindings.length) continue;

                const prev = ws.sliceRecords[sliceId];
                if (!prev || prev.malformed || prev.sliceId !== sliceId) {
                    skipped.push({ sliceId, reason: "malformed" });
                    continue;
                }
                const actionable = sliceFindings.filter((f) =>
                    ["attach_session", "reattach_branch", "confirm_delivery", "verdict_drift", "local_drift"].includes(f.code),
                );
                if (!actionable.length) continue;

                let current = prev;
                let rejected = null;
                const actions = [];

                for (const finding of actionable) {
                    const active = Boolean(current.attempt && current.attempt.releasedAt == null);
                    if (["attach_session", "reattach_branch", "confirm_delivery"].includes(finding.code)) {
                        if (!active) continue;
                        const worker = external.sessions[current.attempt.id][0];
                        const sessionId = worker.sessionId;
                        assertUniqueWorker(ws, prev, worker.worktreePath, sessionId, pendingWrites);
                        let checkout;
                        if (current.attempt.preflight?.requireCheckout || finding.code === "reattach_branch") {
                            if (expectedRevisions?.[sliceId] !== current.revision) throw new Error("Missing expected revision.");
                            if (current.attempt.preflight.launchMode === "remote") {
                                checkout = { branch: worker.branch };
                            } else {
                                try {
                                    checkout = await checkWorker(current.attempt, worker.worktreePath, worker.branch,
                                        current.attempt.workerReady ? current.headSha ?? current.attempt.baseSha : null, current.branch);
                                    if (worker.headSha && worker.headSha !== checkout.headSha) throw new Error("Worker HEAD mismatch.");
                                } catch (error) {
                                    rejected = { sliceId, reason: "checkout_rejected", detail: error.message, error };
                                    break;
                                }
                            }
                        }
                        current = transition(
                            current,
                            {
                                type: "attach",
                                attemptId: current.attempt.id,
                                expectedRevision: current.revision,
                                childSessionId: sessionId,
                                ...checkout,
                            },
                            { now },
                        );
                        if (checkout?.worktreePath) current.attempt = { ...current.attempt, workerReady: true };
                        if (worker.deliveryKey && current.attempt.delivery) {
                            current.attempt = recordDelivery(current.attempt, worker.deliveryKey, "confirmed");
                        }
                        actions.push(finding.code);
                    } else if (finding.code === "local_drift") {
                        if (current.localCompletion?.status !== "current") continue;
                        const live = await observeLiveGit(cwd, ws);
                        if (live.slices[sliceId]?.localStatus === "current") continue;
                        current = normalizeRecord({ ...current, localCompletion: { ...current.localCompletion, status: "stale" } });
                        actions.push("local_drift");
                    } else if (finding.code === "verdict_drift") {
                        const norm = normalizeRecord(current);
                        if (norm.verification === "stale" && norm.checks.staleAfterRebase === true) {
                            continue;
                        }
                        if (!norm.attempt) {
                            skipped.push({ sliceId, reason: "legacy_unclaimed" });
                            continue;
                        }
                        if (!active && norm.implementation !== "done") {
                            skipped.push({ sliceId, reason: "no_active_attempt" });
                            continue;
                        }
                        current = transition(
                            current,
                            {
                                type: "invalidate",
                                ...(active ? { attemptId: current.attempt.id } : {}),
                                expectedRevision: current.revision,
                            },
                            { now },
                        );
                        actions.push("verdict_drift");
                    }
                }

                if (rejected) {
                    const { error, ...entry } = rejected;
                    firstRejection ??= error;
                    skipped.push(entry);
                    continue;
                }
                if (!actions.length) {
                    skipped.push({ sliceId, reason: "unchanged" });
                    continue;
                }

                const committed = {
                    ...current,
                    revision: prev.revision + 1,
                    updatedAt: now,
                };
                pendingWrites.push({ sliceId, actions, committed });
            }

            // One bad checkout must not hold back the rest. With nothing else to apply, report it directly.
            if (firstRejection && !pendingWrites.length) throw firstRejection;
            const applied = [];
            for (const { sliceId, actions, committed } of pendingWrites) {
                atomicWriteJson(join(dir, "slices", `${sliceId}.json`), committed);
                applied.push({ sliceId, actions, revision: committed.revision });
            }

            if (applied.length > 0) {
                refreshBriefInLock(root, targetSlug, applied, "reconcile");
            }

            return {
                workstream: report.workstream,
                findings: report.findings,
                applied,
                skipped,
            };
        },
        { timeoutMs: lockTimeoutMs },
    );
}

export async function recordSchedule({
    cwd = process.cwd(), slug, sessionId, automationId, cadence, scheduleState = "active",
}) {
    if (![sessionId, automationId, cadence].every(value => typeof value === "string" && value.trim()) ||
        !["active", "paused", "cleared"].includes(scheduleState)) {
        throw new Error("Supply an owned automation ID, session ID, cadence and valid schedule state.");
    }
    const ws = await mutateWorkstream({
        cwd, slug,
        mutate(current) {
            if (!current.strategy?.scheduled) throw new Error("Scheduling needs explicit opt-in.");
            const prior = current.automation;
            if (prior && (prior.sessionId !== sessionId ||
                (prior.automationId !== automationId && (prior.state !== "cleared" || scheduleState !== "active")))) {
                throw new Error("Refusing to replace an unrelated automation.");
            }
            if (!prior && scheduleState !== "active") throw new Error("No owned schedule to pause or clear.");
            if (prior?.state === scheduleState && prior?.automationId === automationId && prior.cadence === cadence) return false;
            current.automation = { sessionId, automationId, cadence, state: scheduleState };
        },
    });
    return ws.automation;
}

function checkWake(ws, request) {
    if (!request.wake) return;
    if (!request.slug || !ws.strategy?.scheduled || ws.automation?.state !== "active" ||
        request.sessionId !== ws.automation.sessionId || request.automationId !== ws.automation.automationId) {
        throw new Error("Wake does not match an active automation owned by this workstream.");
    }
}

/** Drops saved test jobs that were started for older code or a different question. */
async function withCurrentJobs(ws, sliceId) {
    const record = ws.sliceRecords[sliceId];
    if (!Object.values(record?.testing ?? {}).some(item => item.run)) return record;
    try {
        const slice = ws.strategy.slices.find(s => s.sliceId === sliceId);
        const cwd = record.worktreePath;
        const baseSha = slice.noPush ? await localBase({ cwd, record, baseBranch: ws.baseBranch }) : record.baseSha ?? record.attempt.baseSha;
        const { digest } = await fingerprintLocal({ cwd, slice, baseSha });
        const head = await runCommand("git", ["--no-optional-locks", "rev-parse", "HEAD"], { cwd });
        const asked = new Map((slice.prove ?? []).map(item => [item.id, item]));
        const open = Object.entries(record.testing).filter(([id, started]) => stillOpen(started, asked.get(id), { digest, headSha: head.stdout.trim() }));
        return { ...record, testing: Object.fromEntries(open) };
    } catch {
        return { ...record, testing: {} };
    }
}

/** Describes running tickets with a local checkout, so a new agent can carry on in place. */
async function unfinishedCheckouts(root, slug, ws, held) {
    const result = [];
    const records = { ...ws.sliceRecords };
    for (const { sliceId } of held) {
        records[sliceId] = await withCurrentJobs(ws, sliceId);
        const { worktreePath, branch, attempt } = ws.sliceRecords[sliceId];
        if (!worktreePath || !existsSync(worktreePath)) continue;
        const [status, ahead, last] = await Promise.all([
            runCommand("git", ["--no-optional-locks", "status", "--porcelain"], { cwd: worktreePath }),
            runCommand("git", ["rev-list", "--count", `${attempt.baseSha}..HEAD`], { cwd: worktreePath }),
            runCommand("git", ["log", "-1", "--format=%cI"], { cwd: worktreePath }),
        ]);
        const commits = Number(ahead.stdout) || 0;
        result.push({
            sliceId, checkout: worktreePath, branch, commits, uncommitted: status.stdout.split("\n").filter(Boolean).length,
            ...(commits ? { lastCommit: last.stdout.trim() } : {}),
            advice: "If this worker is gone, continue in this checkout and finish with the ticket's done command. No release or new checkout is needed.",
        });
    }
    if (result.length === 1) {
        result[0].ticket = renderTicket({ ws, target: "slice", record: records[result[0].sliceId],
            slice: ws.strategy.slices.find(s => s.sliceId === result[0].sliceId) });
    }
    return result;
}

const words = value => String(value ?? "").toLowerCase().normalize("NFKD").match(/[\p{L}\p{N}]+/gu) ?? [];
const FILLER = new Set(["the", "an", "my", "our", "continue", "resume", "carry", "with", "work", "working", "feature", "please", "goal", "keep", "going"]);

const VERBS = new Set(["add", "build", "make", "create", "implement", "fix", "update", "improve", "support", "for", "to", "of", "in", "and", "with", "new", "a", "on"]);

/** Unfinished work that looks like the goal someone is about to start. */
export async function similarUnfinished({ cwd = process.cwd(), title, ref } = {}) {
    const { root, topology } = await resolveStoreRoot(cwd, { create: false });
    const parent = join(root, "workstreams");
    if (!topology.isGitRepo || !existsSync(parent)) return [];
    const keys = value => new Set(words(value).filter(word => !FILLER.has(word) && !VERBS.has(word)));
    const wanted = keys(title ?? ref);
    const found = [];
    for (const slug of readdirSync(parent)) {
        let ws;
        try { ws = loadMergedWorkstream(root, slug); } catch { continue; }
        if (!ws?.strategy?.slices?.length) continue;
        const have = keys(ws.title);
        const [small, large] = wanted.size < have.size ? [wanted, have] : [have, wanted];
        const same = ref && /\d/.test(ref) && ws.source?.ref === ref;
        if (!same && (small.size < 2 || ![...small].every(word => large.has(word))) && slug !== slugify(title ?? ref ?? "")) continue;
        const { status } = await resumeWorkstream({ cwd, slug, action: "audit" });
        if (status !== "complete") found.push({ slug, title: ws.title, status });
    }
    return found;
}

/** Chooses which saved goal to continue. Returns one slug, or named choices when the answer is not certain. */
export async function resolveGoal({ cwd = process.cwd(), text = "" } = {}) {
    const { root, topology } = await resolveStoreRoot(cwd, { create: false });
    if (!topology.isGitRepo) throw new Error(`'${cwd}' is not inside a Git repository. Open the project folder or pass --cwd.`);
    const parent = join(root, "workstreams");
    const entries = existsSync(parent) ? readdirSync(parent, { withFileTypes: true }).filter(item => item.isDirectory()) : [];
    const goals = [];
    for (const { name } of entries) {
        let ws;
        try {
            ws = loadMergedWorkstream(root, name);
        } catch (error) {
            goals.push({ slug: name, title: name, progress: `unreadable record: ${error.message}`, status: "inconsistent" });
            continue;
        }
        if (ws) goals.push({ slug: ws.slug, title: ws.title, ws });
    }
    const wanted = text.trim();
    const exact = goals.filter(goal => goal.slug === wanted);
    if (exact.length) return { slug: wanted };
    const audit = async goal => {
        if (!goal.ws) return goal;
        const { ws } = goal;
        const total = ws.strategy?.slices?.length ?? 0;
        const { status, held } = await resumeWorkstream({ cwd, slug: ws.slug, action: "audit" });
        const done = Object.values(ws.sliceRecords).filter(rec => ["verified", "local_complete", "merged"].includes(rec.state)).length;
        return { slug: ws.slug, title: ws.title, status, progress: total ? `${done}/${total} tickets done${held.length ? `, ${held.length} running` : ""}` : "planning" };
    };
    if (wanted) {
        // "a" and "on" are filler after another filler word, but part of the name in "team A" or "report on tax".
        const keys = words(wanted).filter((word, i, all) => !FILLER.has(word) &&
            !(["a", "on"].includes(word) && (i === 0 || FILLER.has(all[i - 1]) || all[i - 1] === "on")));
        const scored = goals.map(goal => {
            const have = new Set([...words(goal.title), ...words(goal.slug)]);
            return { goal, score: keys.filter(key => have.has(key)).length };
        }).filter(item => keys.length && item.score === keys.length);
        if (scored.length === 1) return { slug: scored[0].goal.slug };
        return { choices: await Promise.all((scored.length ? scored.map(item => item.goal) : goals).map(audit)), wanted };
    }
    const open = (await Promise.all(goals.map(audit))).filter(goal => goal.status !== "complete");
    return open.length === 1 ? { slug: open[0].slug } : { choices: open };
}

export async function resumeWorkstream(request) {
    const { cwd = process.cwd(), slug, action, apply, externalObservations = {}, adapter, loadedSkillVersion, repoRoot } = request;
    const { root, topology } = await resolveStoreRoot(cwd, { create: false });
    if (repoRoot && canonicalComparePath(repoRoot) !== canonicalComparePath(topology.mainRepoRoot)) {
        throw new Error("Resume repository mismatch.");
    }
    const target = resolveTargetSlug(root, slug);
    const dir = workstreamDir(root, target);
    let ws = loadMergedWorkstream(root, target);
    if (!ws) throw new Error(`No saved work is named '${target}'. Use /keel-status to find it.`);
    const audit = action === "audit";
    checkWake(ws, request);
    const external = { ...externalObservations, sessions: { ...externalObservations.sessions } };
    for (const rec of Object.values(ws.sliceRecords)) {
        const attempt = rec.attempt;
        if (!attempt || attempt.releasedAt) continue;
        const matches = external.sessions[attempt.id];
        if (!Array.isArray(matches) || matches.length !== 1) continue;
        const worker = matches[0];
        if (!worker || (worker.slug && worker.slug !== target) ||
            (attempt.delivery && (!rec.childSessionId || worker.deliveryKey) &&
                (worker.slug !== target || worker.sliceId !== rec.sliceId || worker.attemptId !== attempt.id ||
                    worker.deliveryKey !== attempt.delivery.key))) {
            external.sessions[attempt.id] = [];
        }
    }
    if (!audit && apply === true) {
        const unambiguousSessions = Object.fromEntries(Object.entries(external.sessions).filter(([, rows]) =>
            Array.isArray(rows) && rows.length === 1));
        await reconcileWorkstream({
            cwd, slug: target, externalObservations: { ...external, sessions: unambiguousSessions },
            adapter, loadedSkillVersion, apply: true, expectedRevisions: request.expectedRevisions,
        });
        ws = loadMergedWorkstream(root, target);
        checkWake(ws, request);
    }
    const gitObs = topology.isGitRepo ? await observeLiveGit(cwd, ws) : { baseSha: null, slices: {} };
    const snapshot = recoverySnapshot(ws, gitObs, external, adapter, loadedSkillVersion);
    if (audit) return auditCompletion(snapshot);
    const plan = planResume(snapshot);
    const brief = renderResume(snapshot);
    return withFileLock(join(dir, "workstream.lock"), async () => {
        const current = loadMergedWorkstream(root, target);
        checkWake(current, request);
        const { lastNotice } = current;
        if (!isDeepStrictEqual({ ...current, lastNotice }, { ...ws, lastNotice })) {
            throw new Error("Stale revision during resume. Refresh before continuing.");
        }
        const file = join(dir, "RESUME.md");
        if (!existsSync(file) || readFileSync(file, "utf8") !== brief) atomicWriteText(file, brief);
        const notice = ["working", "runnable"].includes(plan.status) ? null : plan.notificationKey;
        const notify = apply === true && notice !== null && notice !== lastNotice;
        if (apply === true && notice !== (lastNotice ?? null)) {
            const path = join(dir, "workstream.json");
            atomicWriteJson(path, { ...readJsonOrNull(path), lastNotice: notice });
        }
        const scheduleAction = current.automation?.state === "active"
            ? plan.humanOnly ? "pause" : plan.status === "complete" ? "clear" : "keep"
            : "none";
        const interrupted = await unfinishedCheckouts(root, target, ws, plan.held);
        return { ...plan, ...(interrupted.length ? { interrupted } : {}), ...(ws.request && !interrupted[0]?.ticket ? { request: ws.request.map(item => item.text) } : {}), notify, brief, scheduleAction, automation: current.automation ?? null };
    });
}

export async function buildHandoffPacket({
    cwd = process.cwd(),
    slug,
    target = "overview",
    sliceId,
    question,
} = {}) {
    const { root } = await resolveStoreRoot(cwd, { create: false });
    const targetSlug = slug ? assertValidSlug(slug, "workstream slug") : readActiveSlug(root);
    if (!targetSlug) throw new Error("No active workstream.");
    const ws = loadMergedWorkstream(root, targetSlug);
    if (!ws) throw new Error(`Workstream '${targetSlug}' not found.`);

    const normalizedTarget = target === "ticket" ? "slice" : target;
    const dir = workstreamDir(root, targetSlug);
    const carvePlan = readJsonOrNull(join(dir, "carve-plan.json"));
    const carveInventory = readJsonOrNull(join(dir, "carve-inventory.json"));

    if (normalizedTarget === "teach") {
        const cleanQuestion = typeof question === "string" ? question.trim() : "";
        const adrPaths = [
            ...new Set(
                (ws.decisions || [])
                    .map((d) => (typeof d.adrPath === "string" ? d.adrPath.trim() : ""))
                    .filter(Boolean),
            ),
        ];
        const openQuestions = (ws.openQuestions || []).filter((q) => q.status === "open");
        const evidenceGaps = [];
        if (!ws.empiricalFacts?.length) {
            evidenceGaps.push(
                "No empirical codebase facts are recorded yet; inspect the relevant files and commit history directly.",
            );
        }
        for (const q of openQuestions) {
            evidenceGaps.push(`Open ${q.kind} question ${q.id}: ${q.question}`);
        }
        for (const s of ws.strategy?.slices || []) {
            const rec = ws.sliceRecords?.[s.sliceId];
            if (!rec) continue;
            if (rec.malformed) {
                evidenceGaps.push(
                    `Slice \`${s.sliceId}\` has a malformed slice record; inspect live Git state.`,
                );
            } else if (rec.verification === "stale" || rec.checks?.staleAfterRebase) {
                evidenceGaps.push(
                    `Slice \`${s.sliceId}\` has stale verification; check the current branch tip before describing it as verified.`,
                );
            } else if (rec.state === "blocked") {
                evidenceGaps.push(
                    `Slice \`${s.sliceId}\` is blocked${rec.notes ? ` (${rec.notes})` : ""}.`,
                );
            } else if (rec.implementation === "in_progress" && !rec.headSha && !rec.branch) {
                evidenceGaps.push(
                    `Slice \`${s.sliceId}\` is in progress without a recorded branch or head SHA yet.`,
                );
            }
        }
        if (!evidenceGaps.length) {
            evidenceGaps.push(
                "Verify current branch tips and live files on follow-up questions so planned, in-progress, and landed behavior stay distinct.",
            );
        }

        const lines = [
            "Load the `teach-me` skill from Keel (`keel:teach-me`) and teach in place in this session.",
            "Do not spawn another child session or grandchild. Keep the repository read-only, do not edit source files or launch workers, and keep discussion here unless the user explicitly asks to send a proposal back to the coordinator.",
            "",
        ];
        if (cleanQuestion) {
            lines.push("## Learner Question", "", cleanQuestion, "");
        }
        lines.push(
            "## Workstream Context",
            `- **Goal**: ${ws.title}`,
            `- **Selected Slug**: \`${ws.slug}\``,
            `- **Source**: ${ws.source?.url || ws.source?.ref || ws.title}`,
            `- **Stage**: \`${ws.stage}\``,
            `- **Forge**: \`${ws.forge || "github"}\``,
            `- **Base Branch**: \`${ws.baseBranch || "main"}\``,
        );
        if (ws.learnSessionId) {
            lines.push(`- **Recorded Learn Session**: \`${ws.learnSessionId}\``);
        }
        if (ws.strategy?.selected) {
            lines.push(
                `- **PR Strategy**: \`${ws.strategy.selected}\`${ws.strategy.rationale ? ` — ${ws.strategy.rationale}` : ""}`,
            );
        }
        if (ws.spike?.branch || ws.spike?.headSha || carveInventory?.spikeSha) {
            const spikeRev = carveInventory?.spikeSha || ws.spike?.headSha || "unknown";
            const baseRev = carveInventory?.baseSha || ws.spike?.baseSha || "unknown";
            lines.push(
                `- **Spike Branch / Revision**: ${ws.spike?.branch ? `\`${ws.spike.branch}\` ` : ""}(\`${baseRev}\` -> \`${spikeRev}\`)`,
            );
        }
        lines.push(
            "",
            "## Domain & ADR Pointers",
            "- Glossary: `GLOSSARY.md` (and `docs/agents/domain.md` if present)",
            `- ADRs: ${adrPaths.length ? adrPaths.map((p) => `\`${p}\``).join(", ") : "`docs/adr/` (if present)"}`,
            "",
        );

        if (ws.decisions?.length) {
            lines.push("## Settled Decisions", "");
            for (const d of ws.decisions) {
                const adr = d.adrPath ? ` [ADR: \`${d.adrPath}\`]` : "";
                lines.push(`- **${d.id} (${d.topic})**: ${d.decision} — _${d.rationale}_${adr}`);
            }
            lines.push("");
        }

        if (ws.agreedSeams?.length) {
            lines.push("## Key Module Seams", "");
            for (const seam of ws.agreedSeams) lines.push(`- ${seam}`);
            lines.push("");
        }

        if (ws.strategy?.slices?.length) {
            lines.push("## Current Slices", "");
            for (const s of ws.strategy.slices) {
                const rec = ws.sliceRecords?.[s.sliceId];
                const impl = rec?.implementation || rec?.state || "planned";
                const pr = rec?.pr && rec.pr !== "none" ? `, pr: ${rec.pr}` : "";
                const ver =
                    rec?.verification && rec.verification !== "pending"
                        ? `, verification: ${rec.verification}`
                        : "";
                const branchPart = rec?.branch ? ` on \`${rec.branch}\`` : "";
                const shaPart = rec?.landedSha
                    ? ` @ landed \`${rec.landedSha.slice(0, 8)}\``
                    : rec?.headSha
                      ? ` @ \`${rec.headSha.slice(0, 8)}\``
                      : rec?.attempt?.baseSha
                        ? ` (base \`${rec.attempt.baseSha.slice(0, 8)}\`)`
                        : "";
                const deps = s.dependsOn?.length ? ` [depends on: ${s.dependsOn.join(", ")}]` : "";
                const summary = s.summary ? ` — ${s.summary}` : "";
                lines.push(
                    `- **${s.sliceId}** (\`${impl}${pr}${ver}\`): ${s.title}${summary}${branchPart}${shaPart}${deps}`,
                );
            }
            lines.push("");
        }

        lines.push("## Evidence Gaps", "");
        for (const gap of evidenceGaps) {
            lines.push(`- ${gap}`);
        }
        lines.push(
            "",
            "## Teaching Approach",
            "- Answer the learner's actual question first. For broad topics, trace one concrete user action, explain the key decision and tradeoff, and invite a follow-up.",
            "- Use `pstack:teach` (or `how` / `why`) when available and useful; otherwise inspect code and commit history directly.",
            "- Distinguish planned, in-progress, and landed behavior, and refresh evidence from live files on follow-ups.",
            "- `keel-learn` canvas and `porthole` are optional: use `keel-learn` when a diagram clarifies a relationship, keep short answers in chat, and offer optional recall rather than compulsory quizzes or tours.",
        );
        return lines.join("\n") + "\n";
    }

    const plannedSlice = normalizedTarget === "slice" && sliceId
        ? ws.strategy?.slices?.find(s => s.sliceId === sliceId) ?? carvePlan?.slices?.find(s => s.sliceId === sliceId)
        : null;
    if (normalizedTarget === "slice" && sliceId && !plannedSlice) {
        throw new Error(`Slice '${sliceId}' is not defined in workstream '${ws.slug}'. Defined: ${(ws.strategy?.slices ?? []).map(s => s.sliceId).join(", ") || "none"}.`);
    }
    return renderTicket({ ws, target: normalizedTarget, slice: plannedSlice, record: await withCurrentJobs(ws, sliceId), carvePlan, carveInventory });
}
export { initTrackerAndDomainDocs };
