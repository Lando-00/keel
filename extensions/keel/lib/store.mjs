import { randomBytes } from "node:crypto";
import {
    closeSync,
    existsSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    renameSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { adviseSkills, eligibleRecommendations } from "./advisor.mjs";
import { assertValidGitRef, assertValidSlug, canonicalComparePath, isValidGitOid, runCommand } from "./command.mjs";
import { auditFence, ownershipDelta, validateDispatchPolicy, validateParallelFileFencing } from "./fencing.mjs";
import { assertScopedFiles, checkWorker, inspectLaunch, observeRemoteTip, reservedCheckout } from "./preflight.mjs";
import { provenance } from "./provenance.mjs";
import { detectForge, initTrackerAndDomainDocs, resolveExternalWorkItem } from "./forge.mjs";
import { computeFrontier, resolveSliceBase, validateSliceGraph } from "./frontier.mjs";
import { resolveRunPolicy } from "./run-policy.mjs";
import { planResume, renderResume } from "./recovery-plan.mjs";
import { auditCompletion } from "./completion.mjs";
import { finishLocal, observeLocal, recordRetry } from "./local-delivery.mjs";
import { evidencePacket } from "./evidence.mjs";
import { observeGit, reconcile } from "./reconcile.mjs";
import { holdsReservation, normalizeRecord, recordDelivery, transition } from "./state-machine.mjs";
import { resolveRepoTopology } from "./topology.mjs";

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
    const topology = await resolveRepoTopology(cwd);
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

async function withFileLock(lockPath, fn, { timeoutMs } = {}) {
    mkdirSync(dirname(lockPath), { recursive: true });
    const effectiveTimeoutMs =
        Number.isFinite(timeoutMs) && timeoutMs >= 0
            ? timeoutMs
            : 5_000;
    const deadline = Date.now() + effectiveTimeoutMs;
    const token = randomBytes(16).toString("hex");
    const host = hostname();

    while (true) {
        try {
            const fd = openSync(lockPath, "wx");
            try {
                writeFileSync(
                    fd,
                    JSON.stringify({
                        token,
                        pid: process.pid,
                        host,
                        createdAt: new Date().toISOString(),
                    }),
                    "utf8",
                );
            } finally {
                closeSync(fd);
            }
            break;
        } catch (err) {
            if (err.code !== "EEXIST") throw err;
            if (Date.now() >= deadline) {
                const holder = readLockMeta(lockPath);
                const detail = holder
                    ? ` held by pid=${holder.pid ?? "unknown"} token=${holder.token ?? "unknown"} createdAt=${holder.createdAt ?? "unknown"}`
                    : "";
                throw new Error(
                    `Timed out acquiring lock '${lockPath}'${detail}. Stop all writers before removing an abandoned lock.`,
                );
            }
            await new Promise((r) => setTimeout(r, 20));
        }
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
    const cleaned = String(text || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48)
        .replace(/-+$/g, "");
    return cleaned && /^[a-z0-9]/.test(cleaned) ? cleaned : fallback;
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
    return observeLocal(ws, await observeGit({ cwd, ws: { ...ws, sliceRecords: viewRecords } }));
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
    lockTimeoutMs,
} = {}) {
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
                rationale !== undefined ? rationale.trim() : String(prevStrategy.rationale || "").trim();
            if (!effectiveRationale) {
                throw new Error("A concise 'rationale' is required when locking a PR strategy.");
            }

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
                slices = effectiveSlices(slices, mergedSnapshot.sliceRecords);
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
                          const advice = adviseSkills({
                              description: `${s.title || ""} ${s.summary || ""}`,
                              forge: ws.forge || "github",
                              stage: "ticket",
                              profile: profile ?? prevStrategy.profile,
                              inventory,
                          });
                          const autoSkills = advice.ticketPhase.map((item) => item.skill);
                          return {
                              ...s,
                              sliceId: s.sliceId,
                              title: String(s.title || s.sliceId).trim(),
                              summary: String(s.summary || "").trim(),
                              dependsOn: Array.isArray(s.dependsOn) ? [...s.dependsOn] : [],
                              tddMode: s.tddMode || "mattpocock-seam",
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
                                      : autoSkills,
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
                if (!holdsReservation(rec) && !rec.parked) continue;
                const replacement = nextSliceMap.get(recordSliceId);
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

            ws.strategy = {
                ...prevStrategy,
                selected: selectedStrategy,
                rationale: effectiveRationale,
                estimatedPrs: effectiveEstimatedPrs,
                ...policy,
                planningOnly: prevStrategy.planningOnly === true || planningOnly === true,
                profile: effectiveProfile,
                learn: effectiveLearn,
                spikeHypotheses: effectiveHypotheses,
                slices: nextSlices,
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
} = {}) {
    const { root, topology } = await resolveStoreRoot(cwd, { create: false });
    const targetSlug = slug ? assertValidSlug(slug, "workstream slug") : readActiveSlug(root);
    if (!targetSlug) throw new Error("No active workstream.");
    const ws = loadMergedWorkstream(root, targetSlug);
    if (!ws) throw new Error(`Workstream '${targetSlug}' does not exist.`);

    const gitObs = topology.isGitRepo ? await observeLiveGit(cwd, ws) : {};
    const frontierObs = toFrontierObservations(ws, gitObs, externalObservations);
    return computeFrontier(ws, frontierObs);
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
    if (!slice) throw new Error(`Slice '${sliceId}' is not defined in workstream '${ws.slug}'.`);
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
            if (action === "unpark" && record.parked?.condition.type === "dependency") {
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
            next = await finishLocal(slice, record, live.slices[sliceId], request);
            if (next === record) return record;
        } else {
            throw new Error(`Unknown evidence action '${action}'.`);
        }
        return commitSlice(root, target, { ...next, updatedAt: new Date().toISOString() });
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
    const validSlice = assertValidSlug(sliceId, "sliceId");
    if (!preflightOnly && (typeof attemptId !== "string" || !attemptId.trim())) {
        throw new Error("Claim requires a nonempty 'attemptId'.");
    }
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
                throw new Error("Missing or stale expectedRevision.");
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
            const frontier = computeFrontier(ws, frontierObs);
            const ready = frontier.ready.find(item => item.sliceId === validSlice);
            if (!ready) {
                const reason = frontier.blocked.find(item => item.sliceId === validSlice)?.reason;
                throw new Error(`Slice '${validSlice}' is not ready to claim (reason: ${reason ?? "unknown"}).`);
            }
            const preflight = await inspectLaunch(topology, plannedSlice, ready, {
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
                throw new Error("Missing or stale expectedRevision.");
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
                    throw new Error(
                        `Live refs or worker cleanliness changed during verification audit for slice '${validSlice}'; rerun verification.`,
                    );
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
                const landedHead = !liveSlice.headSha && liveSlice.landingConfirmed === true &&
                    await isGitAncestor(cwd, currentNorm.headSha, landedSha);
                return {
                    targetBranch: ws.baseBranch,
                    baseSha: baseStillMatches ? currentNorm.baseSha : liveSlice.baseSha,
                    headSha: landedHead ? currentNorm.headSha : liveSlice.headSha,
                    dirty: liveSlice.dirty,
                    landingConfirmed: liveSlice.landingConfirmed === true && landedSha !== currentNorm.baseSha,
                    landedSha: liveSlice.landingConfirmed === true ? landedSha : undefined,
                    carveRequired: effectiveCarveRequired,
                };
            };

            const steps = [];
            if (wantsVerify) {
                steps.push([state === "verified" ? "verify" : "update", {
                    targetBranch: targetBranch ?? prev.targetBranch,
                    checks: { ...checks, fenceClean: auditedFence !== null },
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
                (worktreePath !== undefined || branch !== undefined || childSessionId !== undefined)) {
                const worker = await checkWorker(prev.attempt, current.worktreePath ?? pin.worktreePath, current.branch,
                    prev.worktreePath ? prev.headSha ?? prev.attempt.baseSha : null, prev.branch);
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
                                checkout = await checkWorker(current.attempt, worker.worktreePath, worker.branch,
                                    current.headSha ?? current.attempt.baseSha, current.branch);
                                if (worker.headSha && worker.headSha !== checkout.headSha) throw new Error("Worker HEAD mismatch.");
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

export async function resumeWorkstream(request) {
    const { cwd = process.cwd(), slug, action, apply, externalObservations = {}, adapter, loadedSkillVersion, repoRoot } = request;
    const { root, topology } = await resolveStoreRoot(cwd, { create: false });
    if (repoRoot && canonicalComparePath(repoRoot) !== canonicalComparePath(topology.mainRepoRoot)) {
        throw new Error("Resume repository mismatch.");
    }
    const target = resolveTargetSlug(root, slug);
    const dir = workstreamDir(root, target);
    let ws = loadMergedWorkstream(root, target);
    if (!ws) throw new Error("Select a workstream with /keel-workstream use <slug> before resuming.");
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
        return { ...plan, notify, brief, scheduleAction, automation: current.automation ?? null };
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

    const lines = [
        `# Keel Lean-Autopilot Packet — ${ws.title}`,
        "",
        `- **Workstream**: \`${ws.slug}\``,
        `- **Target Mode**: \`${normalizedTarget}\`${sliceId ? ` (ticket/slice \`${sliceId}\`)` : ""}`,
        `- **Forge / Tracker**: \`${ws.forge || "github"}\` (${ws.source?.url || ws.source?.ref || ws.title})`,
        `- **Base Branch**: \`${ws.baseBranch}\``,
        `- **Domain Vocabulary**: Read \`GLOSSARY.md\` and \`docs/agents/domain.md\` if present before naming symbols.`,
    ];
    if (ws.spike?.headSha || carveInventory?.spikeSha) {
        lines.push(
            `- **Pinned Spike Snapshot**: base \`${carveInventory?.baseSha || ws.spike?.baseSha || "unknown"}\` -> spike \`${carveInventory?.spikeSha || ws.spike?.headSha}\`${ws.spike?.branch ? ` (\`${ws.spike.branch}\`)` : ""}`,
        );
    }
    lines.push("");

    if (ws.decisions?.length) {
        lines.push("## Confirmed Requirements & Decisions (Hard Contract)", "");
        for (const d of ws.decisions) {
            lines.push(`- **${d.id} (${d.topic})**: ${d.decision} _(${d.rationale})_`);
            if (d.prototypeSnippet) {
                lines.push("  ```", `  ${d.prototypeSnippet}`, "  ```");
            }
        }
        lines.push("");
    }

    if (ws.agreedSeams?.length) {
        lines.push("## Agreed Module Seams", "");
        for (const seam of ws.agreedSeams) lines.push(`- ${seam}`);
        lines.push("");
    }

    if (ws.empiricalFacts?.length) {
        lines.push("## Verified Codebase Facts", "");
        for (const f of ws.empiricalFacts) {
            lines.push(`- **${f.id}**: ${f.claim} (\`${f.evidence}\`)`);
        }
        lines.push("");
    }

    if (normalizedTarget === "spike") {
        const hypotheses = [
            ...(ws.strategy?.spikeHypotheses || []),
            ...(ws.openQuestions || [])
                .filter((q) => q.status === "open" && q.kind === "empirical")
                .map((q) => `${q.id}: ${q.question}`),
        ];
        lines.push("## Spike Objective (Autonomous End-to-End Proof)", "");
        lines.push(
            "Build one unmerged end-to-end spike branch/Draft PR to answer these empirical hypotheses:",
            "",
        );
        for (const h of hypotheses) lines.push(`- ${h}`);
        lines.push(
            "",
            "Drive to a runnable proof without stopping on reversible choices. Record proven findings + `headSha` back to the coordinator so `/carve` can split it into clean PRs.",
        );
    } else if (normalizedTarget === "slice" && sliceId) {
        const plannedSlice =
            ws.strategy?.slices?.find((s) => s.sliceId === sliceId) ||
            carvePlan?.slices?.find((s) => s.sliceId === sliceId);
        if (!plannedSlice) {
            throw new Error(`Slice '${sliceId}' is not defined in workstream '${ws.slug}'.`);
        }
        lines.push(`## Ticket Assignment — \`${plannedSlice.sliceId}\`: ${plannedSlice.title}`, "");
        if (plannedSlice.summary) lines.push(plannedSlice.summary, "");
        const record = ws.sliceRecords[sliceId];
        lines.push(plannedSlice.noPush ? "- **Local only**: Do not push or open a PR." :
            "- **Delivery**: Feature branch and PR only if authorized. Never automatically merge or release.");
        if (plannedSlice.requiredInputs?.length) lines.push(`- **Required inputs**: ${plannedSlice.requiredInputs.join(", ")}`);
        if (record?.attempt && record.attempt.releasedAt == null) {
            lines.push(
                `- **Attempt**: \`${record.attempt.id}\` (revision ${record.revision})`,
                `- **Pinned Slice Base**: \`${record.attempt.baseBranch}\` at \`${record.attempt.baseSha}\``,
            );
            const pin = record.attempt.preflight;
            if (record.attempt.delivery) {
                lines.push(`- **Launch receipt**: ${record.attempt.delivery.key}. Acknowledge this workstream, slice, attempt, key, checkout and pinned SHA before editing. Do not start another worker.`);
            }
            if (pin?.launchMode === "remote") {
                lines.push("- **Remote checkout**: Before editing, check the pinned HEAD and required files on the worker. " +
                    "Report workerProof with sessionId, branch, headSha and inputs via update_slice. Wait for attempt.workerReady=true.");
            } else if (pin) {
                lines.push(`- **Checkout**: local from \`${pin.repoRoot}\`. Confirm HEAD and inputs before editing.`);
            }
        }
        lines.push(
            `- **Depends On**: ${plannedSlice.dependsOn?.length ? plannedSlice.dependsOn.join(", ") : "None (branches from base)"}`,
        );
        lines.push(
            `- **Test approach**: ${plannedSlice.tddMode === "pstack-regression" ? "Reproduce the regression first." : plannedSlice.tddMode === "none-mechanical" ? "Mechanical change. Run the suite." : "Test behavior through the public interface."}`,
        );
        const fence = [...(plannedSlice.ownedGlobs || []), ...(plannedSlice.files || [])];
        if (fence.length) {
            lines.push(
                `- **File Ownership Fence**: ${fence.map((f) => `\`${f}\``).join(", ")} _(strict explicit fence including tests; do not edit any file outside this fence)_`,
            );
        } else {
            lines.push(
                `- **File Ownership Fence**: None declared _(cannot be automatically claimed until an explicit fence including tests is declared)_`,
            );
        }
        if (plannedSlice.exclusiveResources?.length) {
            lines.push(
                `- **Exclusive Resources**: ${plannedSlice.exclusiveResources.map((r) => `\`${r}\``).join(", ")}`,
            );
        }
        if (plannedSlice.recommendedSkills?.length) {
            lines.push(
                `- **Suggested skills** (only when available and agent-invocable here): ${plannedSlice.recommendedSkills.map((s) => `\`${s}\``).join(", ")}`,
            );
        }
        lines.push(
            `- **Checkable Exit Predicate**: \`${plannedSlice.exitPredicate || "Tests, typecheck, and 2-axis code-review pass"}\``,
        );
        const limit = plannedSlice.maxFixRounds;
        lines.push(evidencePacket({
            outcome: plannedSlice.summary || plannedSlice.title,
            invariants: plannedSlice.noPush ? "Local only. No commit, push or PR." : "Verify the pinned comparison before delivery.",
            scope: fence.length ? fence : "No edits until ownership is established.",
            evidenceOwner: record?.attempt?.id || plannedSlice.sliceId,
            exitChecks: plannedSlice.verificationCmds?.length ? plannedSlice.verificationCmds : plannedSlice.exitPredicate || "Check the outcome and review the diff.",
            stopCondition: `Use record_retry with fresh evidence or a changed hypothesis. Escalate on no progress.${limit ? ` Explicit limit: ${limit} rounds (${record?.retries?.length ?? 0} used).` : ""}`,
        }));
        lines.push("Use amend_ownership for exact uncontested paths in scope. Ask the coordinator about justified scope changes.");
        if (plannedSlice.noPush) lines.push("Keep the receipt. Submit complete_local with outcome, review, evidence path and passing checks.");

        if (carvePlan?.ledger && carveInventory?.hunks) {
            const assigned = carveInventory.hunks.filter((h) => {
                const entry = carvePlan.ledger[h.hunkId];
                return entry && Array.isArray(entry.slices) && entry.slices.includes(sliceId);
            });
            if (assigned.length) {
                lines.push("", "### Assigned Spike Hunks", "");
                for (const h of assigned) {
                    const entry = carvePlan.ledger[h.hunkId];
                    const note =
                        entry.disposition === "rewrite"
                            ? ` [REWRITE: ${entry.reason}; verify: ${entry.verification}]`
                            : entry.splitNote
                              ? ` [SPLIT: ${entry.splitNote}]`
                              : "";
                    lines.push(
                        `- \`${h.hunkId}\` \`${h.path}\` (+${h.addedLines}/-${h.removedLines})${note}`,
                    );
                }
            }
        }
        if (plannedSlice.verificationCmds?.length) {
            lines.push("", "### Verification Commands", "");
            for (const cmd of plannedSlice.verificationCmds) lines.push(`- \`${cmd}\``);
        }
    }

    return lines.join("\n") + "\n";
}

export { initTrackerAndDomainDocs };
