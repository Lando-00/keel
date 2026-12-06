import { randomBytes } from "node:crypto";
import {
    closeSync,
    existsSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    renameSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { adviseSkills } from "./advisor.mjs";
import { assertValidSlug, isValidGitOid } from "./command.mjs";
import { detectForge, initTrackerAndDomainDocs, resolveExternalWorkItem } from "./forge.mjs";
import { resolveRepoTopology } from "./topology.mjs";

export const PR_STRATEGIES = [
    "single-surgical",
    "spike-then-carve",
    "prefactor-then-feature",
    "tracer-slices",
    "expand-migrate-contract",
    "parallel-integration",
];

function copilotHome() {
    return process.env.COPILOT_HOME || join(homedir(), ".copilot");
}

export async function resolveStoreRoot(cwd = process.cwd()) {
    const topology = await resolveRepoTopology(cwd);
    if (topology.isGitRepo && topology.commonGitDir) {
        const root = join(topology.commonGitDir, "keel");
        mkdirSync(join(root, "workstreams"), { recursive: true });
        return { root, topology };
    }
    const fallback = join(copilotHome(), "keel", "standalone");
    mkdirSync(join(fallback, "workstreams"), { recursive: true });
    return { root: fallback, topology };
}

function atomicWriteJson(filePath, value) {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
    renameSync(tmp, filePath);
}

function atomicWriteText(filePath, content) {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, content, "utf8");
    renameSync(tmp, filePath);
}

function readJsonOrNull(filePath) {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, "utf8"));
}

function isPidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return err && err.code === "EPERM";
    }
}

async function withFileLock(lockPath, fn, { timeoutMs = 5_000, staleMs = 30_000 } = {}) {
    mkdirSync(dirname(lockPath), { recursive: true });
    const deadline = Date.now() + timeoutMs;

    while (true) {
        try {
            const fd = openSync(lockPath, "wx");
            try {
                writeFileSync(
                    fd,
                    JSON.stringify({ pid: process.pid, createdAt: Date.now() }),
                    "utf8",
                );
            } finally {
                closeSync(fd);
            }
            break;
        } catch (err) {
            if (err.code !== "EEXIST") throw err;
            try {
                const raw = readFileSync(lockPath, "utf8");
                const meta = JSON.parse(raw);
                const age = Date.now() - (meta.createdAt || 0);
                if (!isPidAlive(meta.pid) || age > staleMs) {
                    unlinkSync(lockPath);
                    continue;
                }
            } catch {
                try {
                    const st = statSync(lockPath);
                    if (Date.now() - st.mtimeMs > staleMs) {
                        unlinkSync(lockPath);
                        continue;
                    }
                } catch {
                    // Lock already released.
                }
            }
            if (Date.now() >= deadline) {
                throw new Error(`Timed out acquiring lock '${lockPath}'.`);
            }
            await new Promise((r) => setTimeout(r, 25));
        }
    }

    try {
        return await fn();
    } finally {
        try {
            unlinkSync(lockPath);
        } catch {
            // Ignore cleanup race.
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

function loadMergedWorkstream(storeRoot, slug) {
    const dir = workstreamDir(storeRoot, slug);
    const core = readJsonOrNull(join(dir, "workstream.json"));
    if (!core) return null;

    const slicesDir = join(dir, "slices");
    const sliceRecords = {};
    if (existsSync(slicesDir)) {
        for (const file of readdirSync(slicesDir)) {
            if (!file.endsWith(".json")) continue;
            const rec = readJsonOrNull(join(slicesDir, file));
            if (rec?.sliceId) sliceRecords[rec.sliceId] = rec;
        }
    }

    const carvePlan = readJsonOrNull(join(dir, "carve-plan.json"));
    const carveInventory = readJsonOrNull(join(dir, "carve-inventory.json"));

    return {
        ...core,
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

    await withFileLock(lock, async () => {
        const existing = readJsonOrNull(file);
        const now = new Date().toISOString();
        if (existing) {
            if (title) existing.title = title.trim();
            if (baseBranch) existing.baseBranch = baseBranch.trim();
            existing.forge = forgeInfo.forge;
            existing.updatedAt = now;
            atomicWriteJson(file, existing);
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
                    spikeHypotheses: [],
                    slices: [],
                },
                spike: null,
                createdAt: now,
                updatedAt: now,
            };
            atomicWriteJson(file, created);
        }
    });

    setActiveSlug(root, effectiveSlug);
    const merged = loadMergedWorkstream(root, effectiveSlug);
    atomicWriteText(join(dir, "BRIEF.md"), renderBriefMarkdown(merged));
    return merged;
}

export async function mutateWorkstream({
    cwd = process.cwd(),
    slug,
    mutate,
}) {
    const { root } = await resolveStoreRoot(cwd);
    const targetSlug = slug || readActiveSlug(root);
    if (!targetSlug) {
        throw new Error("No active workstream. Open one first with action='open'.");
    }
    const dir = workstreamDir(root, targetSlug);
    const file = join(dir, "workstream.json");
    const lock = join(dir, "workstream.lock");

    await withFileLock(lock, async () => {
        const ws = readJsonOrNull(file);
        if (!ws) {
            throw new Error(`Workstream '${targetSlug}' does not exist.`);
        }
        await mutate(ws, dir);
        ws.updatedAt = new Date().toISOString();
        atomicWriteJson(file, ws);
    });

    const merged = loadMergedWorkstream(root, targetSlug);
    atomicWriteText(join(dir, "BRIEF.md"), renderBriefMarkdown(merged));
    return merged;
}

export async function getWorkstream({ cwd = process.cwd(), slug } = {}) {
    const { root } = await resolveStoreRoot(cwd);
    const targetSlug = slug || readActiveSlug(root);
    if (!targetSlug) return null;
    return loadMergedWorkstream(root, targetSlug);
}

export async function listWorkstreams({ cwd = process.cwd() } = {}) {
    const { root } = await resolveStoreRoot(cwd);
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
    return mutateWorkstream({
        cwd,
        slug,
        mutate(ws) {
            const id = nextId("D", ws.decisions);
            ws.decisions.push({
                id,
                topic: topic.trim(),
                decision: decision.trim(),
                rationale: rationale.trim(),
                authority,
                adrPath: adrPath?.trim() || undefined,
                prototypeSnippet: prototypeSnippet?.trim() || undefined,
                decidedAt: new Date().toISOString(),
            });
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

export async function recordLearnSession({ cwd = process.cwd(), slug, learnSessionId }) {
    if (!learnSessionId?.trim()) throw new Error("'learnSessionId' is required.");
    return mutateWorkstream({
        cwd,
        slug,
        mutate(ws) {
            ws.learnSessionId = learnSessionId.trim();
        },
    });
}

export function validateAcyclicSlices(slices = []) {
    const ids = new Set();
    for (const s of slices) {
        assertValidSlug(s.sliceId, "sliceId");
        if (ids.has(s.sliceId)) {
            throw new Error(`Duplicate sliceId '${s.sliceId}'.`);
        }
        ids.add(s.sliceId);
    }
    for (const s of slices) {
        for (const dep of s.dependsOn || []) {
            if (!ids.has(dep)) {
                throw new Error(`Slice '${s.sliceId}' depends on unknown slice '${dep}'.`);
            }
        }
    }
    const visiting = new Set();
    const visited = new Set();
    const byId = new Map(slices.map((s) => [s.sliceId, s]));

    const visit = (id) => {
        if (visited.has(id)) return;
        if (visiting.has(id)) {
            throw new Error(`Cycle detected in slice dependencies involving '${id}'.`);
        }
        visiting.add(id);
        for (const dep of byId.get(id)?.dependsOn || []) visit(dep);
        visiting.delete(id);
        visited.add(id);
    };
    for (const id of ids) visit(id);
}

function areDependentEitherWay(slices, idA, idB) {
    const byId = new Map(slices.map((s) => [s.sliceId, s]));
    const reaches = (start, goal, seen = new Set()) => {
        if (start === goal) return true;
        if (seen.has(start)) return false;
        seen.add(start);
        for (const dep of byId.get(start)?.dependsOn || []) {
            if (reaches(dep, goal, seen)) return true;
        }
        return false;
    };
    return reaches(idA, idB) || reaches(idB, idA);
}

function validateParallelFileFencing(slices = []) {
    for (let i = 0; i < slices.length; i++) {
        for (let j = i + 1; j < slices.length; j++) {
            const a = slices[i];
            const b = slices[j];
            if (areDependentEitherWay(slices, a.sliceId, b.sliceId)) continue;
            const globsA = new Set([...(a.ownedGlobs || []), ...(a.files || [])]);
            for (const g of [...(b.ownedGlobs || []), ...(b.files || [])]) {
                if (globsA.has(g)) {
                    throw new Error(
                        `Parallel slices '${a.sliceId}' and '${b.sliceId}' both claim '${g}' without a dependsOn edge. Add a dependsOn edge or make their file globs disjoint.`,
                    );
                }
            }
        }
    }
}

export async function setPrStrategy({
    cwd = process.cwd(),
    slug,
    strategy,
    rationale,
    estimatedPrs,
    spikeHypotheses = [],
    slices = [],
}) {
    if (!PR_STRATEGIES.includes(strategy)) {
        throw new Error(
            `Unknown strategy '${strategy}'. Expected one of: ${PR_STRATEGIES.join(", ")}.`,
        );
    }
    if (!rationale?.trim()) {
        throw new Error("A concise 'rationale' is required when locking a PR strategy.");
    }
    validateAcyclicSlices(slices);
    validateParallelFileFencing(slices);

    return mutateWorkstream({
        cwd,
        slug,
        mutate(ws) {
            const openProductQuestions = (ws.openQuestions || []).filter(
                (q) => q.status === "open" && q.kind === "product",
            );
            if (strategy !== "spike-then-carve" && openProductQuestions.length > 0) {
                throw new Error(
                    `Cannot lock production PR strategy '${strategy}' while product decisions remain open: ${openProductQuestions.map((q) => q.id).join(", ")}. Resolve them first (e.g. via /grill-docs auto) or run a spike.`,
                );
            }
            ws.strategy = {
                selected: strategy,
                rationale: rationale.trim(),
                estimatedPrs:
                    Number.isInteger(estimatedPrs) && estimatedPrs > 0
                        ? estimatedPrs
                        : slices.length || 1,
                spikeHypotheses: spikeHypotheses.map((h) => String(h).trim()).filter(Boolean),
                slices: slices.map((s) => {
                    const advice = adviseSkills({
                        description: `${s.title || ""} ${s.summary || ""}`,
                        forge: ws.forge || "github",
                        stage: "ticket",
                    });
                    const autoSkills = advice.ticketPhase.map((item) => item.skill);
                    return {
                        sliceId: s.sliceId,
                        title: String(s.title || s.sliceId).trim(),
                        summary: String(s.summary || "").trim(),
                        dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn : [],
                        tddMode: s.tddMode || "mattpocock-seam",
                        files: Array.isArray(s.files) ? s.files : [],
                        ownedGlobs: Array.isArray(s.ownedGlobs) ? s.ownedGlobs : [],
                        exitPredicate:
                            String(s.exitPredicate || "").trim() ||
                            (Array.isArray(s.verificationCmds) && s.verificationCmds.length > 0
                                ? s.verificationCmds.join(" && ")
                                : "All targeted tests, typecheck, and 2-axis code-review pass at HEAD"),
                        recommendedSkills:
                            Array.isArray(s.recommendedSkills) && s.recommendedSkills.length > 0
                                ? s.recommendedSkills
                                : autoSkills,
                        maxFixRounds:
                            Number.isInteger(s.maxFixRounds) && s.maxFixRounds > 0
                                ? s.maxFixRounds
                                : 2,
                        verificationCmds: Array.isArray(s.verificationCmds)
                            ? s.verificationCmds
                            : [],
                    };
                }),
            };
            ws.stage = strategy === "spike-then-carve" && slices.length === 0 ? "spike" : "execute";
        },
    });
}

export async function computeWorkstreamFrontier({ cwd = process.cwd(), slug } = {}) {
    const ws = await getWorkstream({ cwd, slug });
    if (!ws) throw new Error("No active workstream.");

    const slices = ws.strategy?.slices || [];
    const records = ws.sliceRecords || {};
    const ready = [];
    const inProgress = [];
    const completed = [];
    const blocked = [];

    const isSatisfiedForDownstream = (depId) => {
        const rec = records[depId];
        if (!rec) return false;
        if (rec.state === "merged") return true;
        if ((rec.state === "pr_open" || rec.state === "verified") && rec.branch) return true;
        return false;
    };

    for (const s of slices) {
        const rec = records[s.sliceId];
        const state = rec?.state || "planned";
        if (state === "merged" || state === "pr_open" || state === "verified") {
            completed.push({
                sliceId: s.sliceId,
                title: s.title,
                state,
                branch: rec?.branch || null,
                prUrl: rec?.prUrl || null,
                childSessionId: rec?.childSessionId || null,
                staleAfterRebase: Boolean(rec?.checks?.staleAfterRebase),
            });
            continue;
        }
        if (state === "in_progress") {
            inProgress.push({
                sliceId: s.sliceId,
                title: s.title,
                childSessionId: rec?.childSessionId || null,
                worktreePath: rec?.worktreePath || null,
            });
            continue;
        }
        const unmet = (s.dependsOn || []).filter((dep) => !isSatisfiedForDownstream(dep));
        if (unmet.length === 0 && state !== "blocked") {
            const parentDep = s.dependsOn?.length === 1 ? records[s.dependsOn[0]] : null;
            ready.push({
                sliceId: s.sliceId,
                title: s.title,
                dependsOn: s.dependsOn || [],
                suggestedBaseBranch: parentDep?.branch || ws.baseBranch || "main",
                exitPredicate: s.exitPredicate,
                ownedGlobs: s.ownedGlobs || [],
            });
        } else {
            blocked.push({
                sliceId: s.sliceId,
                title: s.title,
                waitingOn: unmet,
                state,
            });
        }
    }

    return {
        workstream: ws.slug,
        strategy: ws.strategy?.selected || null,
        forge: ws.forge || "github",
        learnSessionSpawned: Boolean(ws.learnSessionId),
        learnSessionId: ws.learnSessionId || null,
        ready,
        inProgress,
        completed,
        blocked,
    };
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
}) {
    if (baseSha && !isValidGitOid(baseSha)) throw new Error(`Invalid baseSha '${baseSha}'.`);
    if (headSha && !isValidGitOid(headSha)) throw new Error(`Invalid headSha '${headSha}'.`);

    return mutateWorkstream({
        cwd,
        slug,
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

export async function updateSliceStatus({
    cwd = process.cwd(),
    slug,
    sliceId,
    branch,
    worktreePath,
    childSessionId,
    baseSha,
    headSha,
    prNumber,
    prUrl,
    state,
    checks,
    notes,
}) {
    const { root } = await resolveStoreRoot(cwd);
    const targetSlug = slug || readActiveSlug(root);
    if (!targetSlug) throw new Error("No active workstream.");
    const validSlice = assertValidSlug(sliceId, "sliceId");
    if (baseSha && !isValidGitOid(baseSha)) throw new Error(`Invalid baseSha '${baseSha}'.`);
    if (headSha && !isValidGitOid(headSha)) throw new Error(`Invalid headSha '${headSha}'.`);

    const dir = workstreamDir(root, targetSlug);
    if (!existsSync(join(dir, "workstream.json"))) {
        throw new Error(`Workstream '${targetSlug}' does not exist.`);
    }
    const sliceFile = join(dir, "slices", `${validSlice}.json`);
    const prev = readJsonOrNull(sliceFile) || { sliceId: validSlice };

    const nextBaseSha = baseSha || prev.baseSha || null;
    const nextHeadSha = headSha || prev.headSha || null;
    const shaChanged =
        Boolean(prev.headSha && nextHeadSha && prev.headSha !== nextHeadSha) ||
        Boolean(prev.baseSha && nextBaseSha && prev.baseSha !== nextBaseSha);

    const effectiveChecks = checks
        ? {
              ...checks,
              verifiedBaseSha: nextBaseSha,
              verifiedHeadSha: nextHeadSha,
              staleAfterRebase: false,
          }
        : shaChanged && prev.checks
          ? { ...prev.checks, staleAfterRebase: true }
          : prev.checks || null;

    const updated = {
        ...prev,
        sliceId: validSlice,
        branch: branch ?? prev.branch ?? null,
        worktreePath: worktreePath ?? prev.worktreePath ?? null,
        childSessionId: childSessionId ?? prev.childSessionId ?? null,
        baseSha: nextBaseSha,
        headSha: nextHeadSha,
        prNumber: prNumber ?? prev.prNumber ?? null,
        prUrl: prUrl ?? prev.prUrl ?? null,
        state: state || prev.state || "in_progress",
        checks: effectiveChecks,
        notes: notes ?? prev.notes ?? null,
        updatedAt: new Date().toISOString(),
    };
    atomicWriteJson(sliceFile, updated);

    const merged = loadMergedWorkstream(root, targetSlug);
    atomicWriteText(join(dir, "BRIEF.md"), renderBriefMarkdown(merged));
    return updated;
}

export async function buildHandoffPacket({
    cwd = process.cwd(),
    slug,
    target = "overview",
    sliceId,
} = {}) {
    const { root } = await resolveStoreRoot(cwd);
    const targetSlug = slug || readActiveSlug(root);
    if (!targetSlug) throw new Error("No active workstream.");
    const ws = loadMergedWorkstream(root, targetSlug);
    if (!ws) throw new Error(`Workstream '${targetSlug}' not found.`);

    const normalizedTarget = target === "ticket" ? "slice" : target;
    const dir = workstreamDir(root, targetSlug);
    const carvePlan = readJsonOrNull(join(dir, "carve-plan.json"));
    const carveInventory = readJsonOrNull(join(dir, "carve-inventory.json"));

    if (normalizedTarget === "teach") {
        const lines = [
            `Load the \`teach-me\` skill from Keel and act as my interactive **Companion Teacher** for the active build: **${ws.title}** (\`${ws.slug}\`).`,
            "",
            "While parallel Autopilot child sessions implement the tickets, help me build a deep, lasting mental model of the codebase, architecture, domain vocabulary, and changes.",
            "",
            "## Teaching Surface Stack",
            "1. **Plain-spoken Codebase Grounding**: Invoke `pstack:teach` (which runs `how` + `why` in parallel) to explain how the touched subsystem works today and why it is shaped that way.",
            `2. **Interactive Visual Canvas (\`keel-learn\`)**: Open the \`keel-learn\` canvas (\`open_canvas({ canvasId: 'keel-learn', instanceId: 'learn-${ws.slug}' })\`) and populate it via \`publish_lesson\` with progressive architecture diagrams, glossary concept cards (\`GLOSSARY.md\`), and \`mattpocock-skills:teach\`-style retrieval-practice quiz questions (equal-length choices testing storage strength).`,
            "3. **Live VS Code Walkthroughs (`porthole`)**: When a Porthole window is connected (`porthole_windows`), use `porthole_annotate` or `porthole_tour` (without `openIfClosed`) to step me through exact lines in the editor; or offer `/walkthrough` / `/diagram`.",
            "",
            "## Workstream Context",
            `- **Source**: ${ws.source?.url || ws.source?.ref || ws.title}`,
            `- **Forge**: \`${ws.forge || "github"}\` (base branch: \`${ws.baseBranch}\`)`,
            `- **PR Strategy**: \`${ws.strategy?.selected || "tbd"}\` — ${ws.strategy?.rationale || ""}`,
            "",
        ];
        if (ws.decisions?.length) {
            lines.push("## Settled Architectural & Product Decisions", "");
            for (const d of ws.decisions) {
                lines.push(`- **${d.id} (${d.topic})**: ${d.decision} — _${d.rationale}_`);
            }
            lines.push("");
        }
        if (ws.agreedSeams?.length) {
            lines.push("## Key Module Seams", "");
            for (const seam of ws.agreedSeams) lines.push(`- ${seam}`);
            lines.push("");
        }
        if (ws.strategy?.slices?.length) {
            lines.push("## Planned Ticket / PR Map", "");
            for (const s of ws.strategy.slices) {
                lines.push(`- **${s.sliceId}**: ${s.title} — ${s.summary || ""}`);
            }
            lines.push("");
        }
        lines.push(
            "Start by opening the `keel-learn` canvas with an initial visual architecture overview of this workstream, then give me a concise 4-sentence orientation and ask which layer or ticket I want to explore first.",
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
        lines.push(
            `- **Depends On**: ${plannedSlice.dependsOn?.length ? plannedSlice.dependsOn.join(", ") : "None (branches from base)"}`,
        );
        lines.push(
            `- **TDD Skill**: \`${plannedSlice.tddMode === "pstack-regression" ? "pstack:tdd" : plannedSlice.tddMode === "none-mechanical" ? "none (mechanical + suite)" : "mattpocock-skills:tdd"}\``,
        );
        if (plannedSlice.ownedGlobs?.length || plannedSlice.files?.length) {
            const fence = [...(plannedSlice.ownedGlobs || []), ...(plannedSlice.files || [])];
            lines.push(
                `- **File Ownership Fence**: ${fence.map((f) => `\`${f}\``).join(", ")} _(plus matching test files; do not edit files owned by sibling parallel tickets)_`,
            );
        }
        if (plannedSlice.recommendedSkills?.length) {
            lines.push(
                `- **Recommended pstack / Matt Skills**: ${plannedSlice.recommendedSkills.map((s) => `\`${s}\``).join(", ")}`,
            );
        }
        lines.push(
            `- **Checkable Exit Predicate**: \`${plannedSlice.exitPredicate || "Tests, typecheck, and 2-axis code-review pass"}\``,
        );
        lines.push(
            `- **Autonomy & Retry Ceiling**: Drive autonomously until the Exit Predicate passes. Cap self-fix loops at **${plannedSlice.maxFixRounds || 2} rounds** — if a blocking failure survives round ${plannedSlice.maxFixRounds || 2}, stop and report exact evidence to the coordinator rather than spinning.`,
        );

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
