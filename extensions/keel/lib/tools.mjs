import manifest from "../extension.json" with { type: "json" };
import { adviseSkills } from "./advisor.mjs";
import { auditCarve, buildCarveInventory, getCarveStatus, saveCarvePlan } from "./carve.mjs";
import { runDoctor } from "./doctor.mjs";
import { discoverCompanions } from "./discovery.mjs";
import { detectForge } from "./forge.mjs";
import { loadedAdapter } from "./provenance.mjs";
import {
    formatAdvisorReport,
    formatCarveStatus,
    formatDoctorReport,
    formatReconcileReport,
    formatWorkstreamList,
    formatWorkstreamSummary,
    formatWorktreeList,
} from "./format.mjs";
import {
    amendOwnership,
    buildHandoffPacket,
    claimSlice,
    computeWorkstreamFrontier,
    getWorkstream,
    initTrackerAndDomainDocs,
    listWorkstreams,
    openWorkstream,
    readDefaults,
    reconcileWorkstream,
    recordDecision,
    recordFact,
    recordLearnSession,
    recordQuestion,
    recordSchedule,
    recordSpike,
    recordWorkerEvidence,
    releaseSlice,
    rememberRequest,
    reserveLearnSession,
    resolveGoal,
    resumeWorkstream,
    setPrStrategy,
    similarUnfinished,
    switchWorkstream,
    updateSliceStatus,
} from "./store.mjs";
import { beginSlice, ownFiles, startWorker } from "./flow.mjs";
import { auditWorktrees, ensureWorktree, listWorktrees, removeWorktree } from "./worktree.mjs";

// Plugin discovery starts two processes, so only look when a ticket names a skill or risk.
async function inventoryFor(slices, cwd) {
    return Array.isArray(slices) && slices.some(s => s.recommendedSkills?.length || s.signals?.length)
        ? discoverCompanions(cwd) : undefined;
}

export async function dispatchWorkstreamTool(args = {}, cwd = process.cwd(), adapter, userMessages) {
    const action = args.action || "status";
    // Read the conversation before starting work, and save it once the plan exists.
    const remember = async slug => {
        const spoken = userMessages ? await userMessages().catch(() => []) : [];
        // A chosen request replaces the chat so far. Later messages still follow it.
        await rememberRequest({ cwd, slug, messages: args.request?.trim() ? [{ ...spoken.at(-1), text: args.request }] : spoken });
    };
    switch (action) {
        case "open": {
            const similar = args.slug || args.separate || !args.slices?.length ? [] : await similarUnfinished({ cwd, title: args.title, ref: args.ref });
            if (similar.length) {
                return JSON.stringify({ needsChoice: true, opened: false, choices: similar,
                    message: "Unfinished work looks like the same goal. Resume it, unless the user wants a separate one. To start separately, open again with separate set to true and a different title." }, null, 2);
            }
            const ws = await openWorkstream({
                cwd,
                slug: args.slug,
                title: args.title,
                ref: args.ref,
                baseBranch: args.baseBranch,
            });
            await remember(ws.slug);
            if (!args.slices?.length) return formatWorkstreamSummary(await getWorkstream({ cwd, slug: ws.slug }));
            const { slug, title, ref, ...plan } = args;
            return formatWorkstreamSummary(await setPrStrategy({
                strategy: args.slices.length === 1 ? "single-surgical" : "tracer-slices", rationale: ws.title,
                ...plan, slug: ws.slug, cwd, inventory: await inventoryFor(args.slices, cwd),
            }));
        }
        case "begin":
            if (userMessages) await remember(args.slug);
            return JSON.stringify(await beginSlice({ cwd, slug: args.slug, sliceId: args.sliceId, checkout: args.checkout,
                externalObservations: args.externalObservations, adapter }), null, 2);
        case "start":
            return startWorker({ cwd: args.worktreePath ?? cwd, attemptId: args.attemptId, sessionId: args.sessionId });
        case "check":
        case "test":
        case "prove":
        case "done":
            throw new Error(`Run '${action}' from the ticket's checkout with the Keel command in the ticket, so your normal command approval applies.`);
        case "status": {
            const ws = await getWorkstream({ cwd, slug: args.slug });
            if (!ws?.strategy?.slices?.length) return formatWorkstreamSummary(ws);
            const context = { cwd, slug: ws.slug, externalObservations: args.externalObservations,
                adapter, loadedSkillVersion: args.loadedSkillVersion };
            const [frontier, report] = await Promise.all([
                computeWorkstreamFrontier(context),
                reconcileWorkstream(context),
            ]);
            return formatWorkstreamSummary(ws, frontier, report);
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
                decisionKey: args.decisionKey,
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
            const ws = await setPrStrategy({ ...args, cwd, inventory: await inventoryFor(args.slices, cwd) });
            return formatWorkstreamSummary(ws);
        }
        case "frontier": {
            const frontier = await computeWorkstreamFrontier({ ...args, cwd });
            return JSON.stringify(frontier, null, 2);
        }
        case "preflight":
        case "claim": {
            return JSON.stringify(await claimSlice({ ...args, cwd, adapter, preflightOnly: action === "preflight" }), null, 2);
        }
        case "complete_local":
        case "park":
        case "unpark":
        case "record_retry":
            return JSON.stringify(await recordWorkerEvidence({ ...args, cwd }), null, 2);
        case "schedule":
            return JSON.stringify(await recordSchedule({ ...args, cwd }), null, 2);
        case "audit":
        case "resume": {
            if (action === "resume" && args.goal && !args.slug) {
                const goal = await resolveGoal({ cwd, text: args.goal });
                if (!goal.slug) return JSON.stringify({ needsChoice: true, choices: goal.choices }, null, 2);
                args = { ...args, slug: goal.slug };
            }
            const result = await resumeWorkstream({ ...args, action, cwd, adapter });
            if (args.format !== "text") return JSON.stringify(result, null, 2);
            if (result.brief) {
                return args.apply ? `${result.brief}\nNotify: ${result.notify}\nSchedule: ${result.scheduleAction}` : result.brief;
            }
            return [
                `${result.workstream}: ${result.status}`,
                ...result.evidenceGaps.map(gap => `${gap.sliceId ?? "workstream"}: ${gap.reason}`),
                ...result.held.map(h => `${h.sliceId}: held (${h.deliveryStatus ?? "unknown"})`),
                ...result.parked.map(p => `${p.sliceId}: parked (${p.reason})`),
                ...(result.agentTested ?? []).map(item => `${item.sliceId}: ${item.test} was tested by ${item.by === "independent" ? `an independent agent (${item.tester})` : "the agent"}, not seen by Keel: ${item.actual}`),
                ...(result.relaxed ?? []).map(item => `${item.sliceId}: no longer required: ${item.dropped}. Reason: ${item.reason}`),
                ...(result.selfReported ?? []).map(id => `${id}: checks were reported by the worker, not seen by Keel`),
            ].join("\n");
        }
        case "amend_ownership":
            return JSON.stringify(await (args.sliceId ? amendOwnership({ ...args, cwd }) : ownFiles({ ...args, cwd })), null, 2);
        case "release":
            return JSON.stringify(await releaseSlice({ ...args, cwd }), null, 2);
        case "reconcile": {
            const report = await reconcileWorkstream({ ...args, cwd, adapter });
            return args.format === "text" ? formatReconcileReport(report) : JSON.stringify(report, null, 2);
        }
        case "reserve_learn_session":
            return JSON.stringify(await reserveLearnSession({ cwd, slug: args.slug, learnSessionId: args.learnSessionId }));
        case "record_learn_session": {
            const ws = await recordLearnSession({
                cwd,
                slug: args.slug,
                learnSessionId: args.learnSessionId,
                attemptId: args.attemptId,
                spawnFailed: args.spawnFailed,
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
        case "update_slice":
            return JSON.stringify(await updateSliceStatus({ ...args, cwd }), null, 2);
        case "packet": {
            return buildHandoffPacket({
                cwd,
                slug: args.slug,
                target: args.packetTarget || "overview",
                sliceId: args.sliceId,
                question: args.question,
            });
        }
        case "init_tracker_docs": {
            const ws = await getWorkstream({ cwd, slug: args.slug });
            const res = await initTrackerAndDomainDocs({
                cwd,
                mode: args.trackerMode || "auto",
                baseBranch: args.baseBranch || ws?.baseBranch,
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

async function resolveAdviseSource(args = {}, cwd = process.cwd()) {
    const explicitDescription = typeof args.description === "string" ? args.description.trim() : "";
    const ws = args.slug || !explicitDescription ? await getWorkstream({ cwd, slug: args.slug }) : null;

    if (!explicitDescription && !ws) {
        throw new Error(
            "No description provided and no active workstream found. Pass a description or open a workstream first.",
        );
    }

    const signals = Array.isArray(args.signals) ? [...args.signals] : [];
    const hasOpenProductQuestion = (ws?.openQuestions || []).some(
        (q) => q.status === "open" && q.kind === "product",
    );
    if (hasOpenProductQuestion && !signals.includes("ambiguous-product")) {
        signals.push("ambiguous-product");
    }

    const policy = ws?.strategy ?? readDefaults();
    return {
        signals,
        workstream: ws?.slug,
        profile: args.profile ?? policy.profile,
        learn: args.learn ?? policy.learn,
    };
}

export async function dispatchAdviseTool(args = {}, cwd = process.cwd()) {
    const [forgeInfo, source] = await Promise.all([
        detectForge(cwd),
        resolveAdviseSource(args, cwd),
    ]);
    const options = {
        signals: source.signals,
        forge: forgeInfo.forge,
        stage: args.stage || "both",
        profile: source.profile,
        learn: source.learn,
        capabilities: args.capabilities,
    };
    const baseline = adviseSkills(options);
    const baseReport = baseline.direct || args.capabilities?.companionSkills === false
        ? baseline
        : adviseSkills({ ...options, inventory: await discoverCompanions(cwd) });
    const report = source.workstream
        ? { workstream: source.workstream, ...baseReport }
        : baseReport;
    return args.format === "text" ? formatAdvisorReport(report) : JSON.stringify(report, null, 2);
}

function parseAdviseArgs(rawArgs = "") {
    const tokens = String(rawArgs || "")
        .trim()
        .split(/\s+/)
        .filter(Boolean);
    let printOnly = false;
    const kept = [];
    for (const token of tokens) {
        if (token === "--print" || token === "-p") {
            printOnly = true;
        } else {
            kept.push(token);
        }
    }
    return {
        printOnly,
        cleanedDescription: kept.join(" ").trim(),
    };
}

export async function runAdviseCommand(session, rawArgs = "", cwd = process.cwd()) {
    const { printOnly, cleanedDescription } = parseAdviseArgs(rawArgs);
    if (printOnly) {
        const text = await dispatchAdviseTool(
            { description: cleanedDescription || undefined, format: "text" },
            cwd,
        );
        await session.log(text);
        return { mode: "print", text };
    }

    let precomputed = null;
    try {
        precomputed = await dispatchAdviseTool(
            { description: cleanedDescription || undefined, format: "text" },
            cwd,
        );
    } catch (err) {
        if (
            !String(err?.message || "").includes(
                "No description provided and no active workstream found",
            )
        ) {
            throw err;
        }
    }

    await session.log("keel: choosing an approach...", { ephemeral: true });
    const prompt = [
        "Recommend an approach for this goal. Advice only: do not change the workstream or launch workers.",
        cleanedDescription ? `Goal: ${cleanedDescription}` : precomputed ? "Goal: the selected workstream." : "Goal: take it from this chat.",
        ...(precomputed ? ["", precomputed, ""] : []),
        "If you can name a real risk in this work, call `keel_advise_skills` with it (load the tool with `tool_search_tool`). Otherwise recommend no extra skills.",
        "Say plainly when the work is small enough to do directly, without Keel.",
    ].join("\n");
    await session.send({ prompt });
    return { mode: "send", precomputed: Boolean(precomputed) };
}

export async function runTeachCommand(session, question = "") {
    const topic = String(question || "").trim();
    await session.log("keel: starting companion teaching...", {
        ephemeral: true,
    });
    const request = topic
        ? `Learner question or topic: ${topic}`
        : "No specific question was passed. Briefly introduce the active workstream if available, then ask what I want to explore.";
    const prompt = `Load Keel's \`teach-me\` skill (\`keel:teach-me\`). Follow its routing rules and keep the lesson read-only.\n\n${request}`;

    await session.send({ prompt });
    return { mode: "send", question: topic || null };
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
export function createKeelTools(getCwd = () => process.cwd(), { userMessages } = {}) {
    const dispatchByName = {
        keel_workstream: (args) => dispatchWorkstreamTool(args, getCwd(), loadedAdapter("extension", dispatchWorkstreamTool), userMessages),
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
