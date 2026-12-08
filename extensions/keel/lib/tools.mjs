import manifest from "../extension.json" with { type: "json" };
import { adviseSkills } from "./advisor.mjs";
import { auditCarve, buildCarveInventory, getCarveStatus, saveCarvePlan } from "./carve.mjs";
import { runDoctor } from "./doctor.mjs";
import { detectForge } from "./forge.mjs";
import {
    formatAdvisorReport,
    formatCarveStatus,
    formatDoctorReport,
    formatWorkstreamList,
    formatWorkstreamSummary,
    formatWorktreeList,
} from "./format.mjs";
import {
    buildHandoffPacket,
    computeWorkstreamFrontier,
    getWorkstream,
    initTrackerAndDomainDocs,
    listWorkstreams,
    openWorkstream,
    recordDecision,
    recordFact,
    recordLearnSession,
    recordQuestion,
    recordSpike,
    setPrStrategy,
    switchWorkstream,
    updateSliceStatus,
} from "./store.mjs";
import { auditWorktrees, ensureWorktree, listWorktrees, removeWorktree } from "./worktree.mjs";

export async function dispatchWorkstreamTool(args = {}, cwd = process.cwd()) {
    const action = args.action || "status";
    switch (action) {
        case "open": {
            const ws = await openWorkstream({
                cwd,
                slug: args.slug,
                title: args.title,
                ref: args.ref,
                baseBranch: args.baseBranch,
            });
            return formatWorkstreamSummary(ws);
        }
        case "status": {
            const ws = await getWorkstream({ cwd, slug: args.slug });
            return formatWorkstreamSummary(ws);
        }
        case "json": {
            const ws = await getWorkstream({ cwd, slug: args.slug });
            return JSON.stringify(ws, null, 2);
        }
        case "list": {
            return formatWorkstreamList(await listWorkstreams({ cwd }));
        }
        case "switch": {
            const ws = await switchWorkstream({ cwd, slug: args.slug });
            return formatWorkstreamSummary(ws);
        }
        case "add_fact": {
            const ws = await recordFact({
                cwd,
                slug: args.slug,
                claim: args.claim,
                evidence: args.evidence,
            });
            return formatWorkstreamSummary(ws);
        }
        case "add_question": {
            const ws = await recordQuestion({
                cwd,
                slug: args.slug,
                kind: args.questionKind,
                question: args.question,
                spikeCandidate: args.spikeCandidate,
            });
            return formatWorkstreamSummary(ws);
        }
        case "resolve_decision": {
            const ws = await recordDecision({
                cwd,
                slug: args.slug,
                topic: args.topic,
                decision: args.decision,
                rationale: args.rationale,
                authority: args.authority,
                questionId: args.questionId,
                adrPath: args.adrPath,
                prototypeSnippet: args.prototypeSnippet,
                seam: args.seam,
            });
            return formatWorkstreamSummary(ws);
        }
        case "set_strategy": {
            const ws = await setPrStrategy({
                cwd,
                slug: args.slug,
                strategy: args.strategy,
                rationale: args.rationale,
                estimatedPrs: args.estimatedPrs,
                spikeHypotheses: args.spikeHypotheses,
                slices: args.slices,
            });
            return formatWorkstreamSummary(ws);
        }
        case "frontier": {
            const frontier = await computeWorkstreamFrontier({ cwd, slug: args.slug });
            return JSON.stringify(frontier, null, 2);
        }
        case "record_learn_session": {
            const ws = await recordLearnSession({
                cwd,
                slug: args.slug,
                learnSessionId: args.learnSessionId,
            });
            return formatWorkstreamSummary(ws);
        }
        case "record_spike": {
            const ws = await recordSpike({
                cwd,
                slug: args.slug,
                branch: args.branch,
                worktreePath: args.worktreePath,
                baseSha: args.baseSha,
                headSha: args.headSha,
                prNumber: args.prNumber,
                prUrl: args.prUrl,
                findings: args.findings,
            });
            return formatWorkstreamSummary(ws);
        }
        case "update_slice": {
            const updated = await updateSliceStatus({
                cwd,
                slug: args.slug,
                sliceId: args.sliceId,
                branch: args.branch,
                worktreePath: args.worktreePath,
                childSessionId: args.childSessionId,
                baseSha: args.baseSha,
                headSha: args.headSha,
                prNumber: args.prNumber,
                prUrl: args.prUrl,
                state: args.state,
                checks: args.checks,
                notes: args.notes,
            });
            return JSON.stringify(updated, null, 2);
        }
        case "packet": {
            return await buildHandoffPacket({
                cwd,
                slug: args.slug,
                target: args.packetTarget || "overview",
                sliceId: args.sliceId,
            });
        }
        case "init_tracker_docs": {
            const res = await initTrackerAndDomainDocs({
                cwd,
                mode: args.trackerMode || "auto",
            });
            return JSON.stringify(res, null, 2);
        }
        case "doctor": {
            return formatDoctorReport(await runDoctor(cwd));
        }
        default:
            throw new Error(`Unknown keel_workstream action '${action}'.`);
    }
}

function synthesizeAdviseTextFromWorkstream(ws) {
    const lines = [ws.title];
    for (const fact of ws.empiricalFacts || []) lines.push(fact.claim);
    for (const dec of ws.decisions || []) {
        lines.push(`${dec.topic}: ${dec.decision}. ${dec.rationale}`);
    }
    for (const seam of ws.agreedSeams || []) lines.push(seam);
    for (const q of ws.openQuestions || []) {
        if (q.status === "open") lines.push(q.question);
    }
    return lines.filter(Boolean).join("\n");
}

async function resolveAdviseSource(args = {}, cwd = process.cwd()) {
    const explicitDescription = typeof args.description === "string" ? args.description.trim() : "";
    const ws = args.slug || !explicitDescription ? await getWorkstream({ cwd, slug: args.slug }) : null;

    if (!explicitDescription && !ws) {
        throw new Error(
            "No description provided and no active workstream found. Pass a description or open a workstream first.",
        );
    }

    const description = [explicitDescription, ws ? synthesizeAdviseTextFromWorkstream(ws) : ""]
        .filter(Boolean)
        .join("\n");
    const signals = Array.isArray(args.signals) ? [...args.signals] : [];
    const hasOpenProductQuestion = (ws?.openQuestions || []).some(
        (q) => q.status === "open" && q.kind === "product",
    );
    if (hasOpenProductQuestion && !signals.includes("ambiguous-product")) {
        signals.push("ambiguous-product");
    }

    return {
        description,
        signals,
        workstream: ws?.slug,
    };
}

export async function dispatchAdviseTool(args = {}, cwd = process.cwd()) {
    const [forgeInfo, source] = await Promise.all([
        detectForge(cwd),
        resolveAdviseSource(args, cwd),
    ]);
    const baseReport = adviseSkills({
        description: source.description,
        signals: source.signals,
        forge: forgeInfo.forge,
        stage: args.stage || "both",
    });
    const report = source.workstream
        ? { workstream: source.workstream, ...baseReport }
        : baseReport;
    return args.format === "text" ? formatAdvisorReport(report) : JSON.stringify(report, null, 2);
}

export async function dispatchWorktreeTool(args = {}, cwd = process.cwd()) {
    const action = args.action || "list";
    switch (action) {
        case "ensure": {
            const res = await ensureWorktree({
                cwd,
                slug: args.slug,
                branch: args.branch,
                baseRef: args.baseRef,
            });
            return JSON.stringify(res, null, 2);
        }
        case "list": {
            return formatWorktreeList(await listWorktrees({ cwd }));
        }
        case "audit": {
            return formatWorktreeList(await auditWorktrees({ cwd }));
        }
        case "remove": {
            const res = await removeWorktree({
                cwd,
                slug: args.slug,
                force: Boolean(args.force),
            });
            return JSON.stringify(res, null, 2);
        }
        default:
            throw new Error(`Unknown keel_worktree action '${action}'.`);
    }
}

export async function dispatchCarveTool(args = {}, cwd = process.cwd()) {
    const action = args.action || "status";
    switch (action) {
        case "status": {
            return formatCarveStatus(await getCarveStatus({ cwd, slug: args.slug }));
        }
        case "inventory": {
            const inv = await buildCarveInventory({
                cwd,
                slug: args.slug,
                spikeRef: args.spikeRef,
                prNumber: args.prNumber,
                baseRef: args.baseRef,
            });
            const compact = {
                workstream: inv.workstream,
                baseRef: inv.baseRef,
                baseSha: inv.baseSha,
                spikeRef: inv.spikeRef,
                spikeSha: inv.spikeSha,
                snapshotRef: inv.snapshotRef,
                fileCount: inv.files.length,
                hunkCount: inv.hunks.length,
                hunks: inv.hunks.map((h) => ({
                    hunkId: h.hunkId,
                    path: h.path,
                    kind: h.kind,
                    newRange: h.newRange,
                    addedLines: h.addedLines,
                    removedLines: h.removedLines,
                    contextHeader: h.contextHeader,
                    preview: h.preview,
                })),
            };
            return JSON.stringify(compact, null, 2);
        }
        case "plan": {
            const plan = await saveCarvePlan({
                cwd,
                slug: args.slug,
                slices: args.slices,
                ledger: args.ledger,
            });
            return JSON.stringify(
                {
                    ok: true,
                    workstream: plan.workstream,
                    inventorySpikeSha: plan.inventorySpikeSha,
                    sliceCount: plan.slices.length,
                    slices: plan.slices.map((s) => s.sliceId),
                    assignedHunks: Object.keys(plan.ledger).length,
                },
                null,
                2,
            );
        }
        case "audit": {
            const report = await auditCarve({
                cwd,
                slug: args.slug,
                mode: args.mode || "stack-top",
                sliceId: args.sliceId,
                headRef: args.headRef || "HEAD",
                baseRef: args.baseRef,
            });
            return JSON.stringify(report, null, 2);
        }
        default:
            throw new Error(`Unknown keel_carve action '${action}'.`);
    }
}

/**
 * Builds runtime Tool definitions directly from `extension.json` declarations
 * so dormant-manifest advertisements and live registrations never drift.
 */
export function createKeelTools(getCwd = () => process.cwd()) {
    const dispatchByName = {
        keel_workstream: (args) => dispatchWorkstreamTool(args, getCwd()),
        keel_advise_skills: (args) => dispatchAdviseTool(args, getCwd()),
        keel_worktree: (args) => dispatchWorktreeTool(args, getCwd()),
        keel_carve: (args) => dispatchCarveTool(args, getCwd()),
    };

    return manifest.tools.map((decl) => {
        const fn = dispatchByName[decl.name];
        if (!fn) {
            throw new Error(`Missing handler for tool '${decl.name}' declared in extension.json`);
        }
        return {
            ...decl,
            handler: async (args) => {
                try {
                    return await fn(args);
                } catch (err) {
                    return {
                        textResultForLlm: `keel error: ${err.message}`,
                        resultType: "failure",
                    };
                }
            },
        };
    });
}
