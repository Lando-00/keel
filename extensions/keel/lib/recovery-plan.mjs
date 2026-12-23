import { createHash } from "node:crypto";
import { auditCompletion } from "./completion.mjs";
import { redact } from "./request.mjs";

function fingerprint(value) {
    const json = JSON.stringify(value, (key, item) => {
        if (key === "updatedAt" && (typeof item !== "object" || item === null)) return;
        if (!item || typeof item !== "object" || Array.isArray(item)) return item;
        return Object.fromEntries(Object.keys(item).sort().map(name => [name, item[name]]));
    });
    return createHash("sha256").update(json).digest("hex");
}

const list = value => Array.isArray(value) ? value : [];

function historyFor(ws) {
    const decisions = list(ws.decisions).filter(Boolean).map(({ id, topic, decision, rationale, authority, decidedAt }) =>
        ({ id, topic, decision, rationale, authority, decidedAt }));
    const slices = [];
    for (const id of Object.keys(ws.sliceRecords ?? {}).sort()) {
        const rec = ws.sliceRecords[id];
        if (!rec) continue;
        const attempts = [...list(rec.previousAttempts), rec.attempt].filter(Boolean).map(attempt => ({
            id: attempt.id, baseSha: attempt.baseSha, claimedAt: attempt.claimedAt,
            releasedAt: attempt.releasedAt, releaseReason: attempt.releaseReason, delivery: attempt.delivery,
        }));
        slices.push({
            sliceId: id, revision: rec.revision, attempts, retries: list(rec.retries),
            amendments: list(rec.ownershipAmendments), parked: rec.parked, blocker: rec.blocker,
            parkingHistory: list(rec.parkingHistory),
            verification: rec.verification, checks: rec.checks, landedSha: rec.landedSha,
            localStatus: rec.localCompletion?.status, digest: rec.localCompletion?.digest,
        });
    }
    return { decisions, slices };
}

export function planResume(snapshot) {
    const audit = auditCompletion(snapshot);
    const ws = snapshot?.workstream ?? {};
    const history = historyFor(ws);
    const snapshotRevision = fingerprint({
        slug: ws.slug, title: ws.title, stage: ws.stage, baseBranch: ws.baseBranch,
        strategy: ws.strategy, decisions: history.decisions, questions: ws.openQuestions,
        facts: ws.empiricalFacts, seams: ws.agreedSeams, records: ws.sliceRecords,
        policy: snapshot?.policy, automation: ws.automation, observations: snapshot?.observations, findings: snapshot?.findings,
        audit,
    });
    const notificationKey = fingerprint({
        ...audit, decisions: history.decisions, baseSha: snapshot?.observations?.baseSha,
        questions: ws.openQuestions, findings: list(snapshot?.findings)
            .filter(f => f?.code !== "dirty_worktree").map(f => f?.observed),
    });
    return { ...audit, history, snapshotRevision, notificationKey };
}

function line(value) {
    return redact(String(value ?? "unknown").replace(/\s+/g, " ").trim());
}

export function renderResume(snapshot) {
    const plan = planResume(snapshot);
    const ws = snapshot?.workstream ?? {};
    const { observations, policy } = snapshot ?? {};
    const lines = [
        `# Resume ${line(plan.workstream)}: ${line(ws.title)}`,
        `Phase: ${line(ws.stage)} | ${plan.status}`,
        `Base: ${line(ws.baseBranch)} at ${line(observations?.baseSha)}`,
        `Publication: ${line(policy?.publication)} | No automatic merge | Wakes: ${policy?.scheduled ? line(ws.automation?.state ?? "unconfirmed") : "manual"}`,
        `Worker limit: ${policy?.maxConcurrentWorkers ?? "adaptive"}`,
    ];
    if (plan.history.decisions.length || ws.agreedSeams?.length) lines.push("", "## Decisions");
    const decisions = plan.history.decisions.map(d =>
        `- ${line(d.id)} (${line(d.authority)}) ${line(d.topic)}: ${line(d.decision)}. ${line(d.rationale)}`);
    // Summarize older context, never truncate reservations or blockers.
    let detailBytes = 0;
    let first = decisions.length;
    while (first && (detailBytes += Buffer.byteLength(decisions[first - 1])) <= 4096) first--;
    if (first) lines.push(`- ${first} earlier decisions in workstream.json. Read relevant decisions before editing.`);
    lines.push(...decisions.slice(first));
    for (const seam of list(ws.agreedSeams)) lines.push(`- Constraint: ${line(seam)}`);
    if (plan.held.length || plan.parked.length || plan.evidenceGaps.length || list(ws.openQuestions).some(q => q?.status === "open")) {
        lines.push("", "## Workers and blockers");
    }
    if (plan.held.length) lines.push("Do not relaunch held workers.");
    for (const h of plan.held) {
        lines.push(`- ${line(h.sliceId)} held: ${line(h.attemptId)} at ${line(h.baseSha)}, ` +
            `session ${line(h.childSessionId)}, delivery ${line(h.deliveryStatus)}${h.deliveryStatus === "confirmed" ? "" : ` ${line(h.deliveryKey)}`}, ` +
            `revision ${line(ws.sliceRecords?.[h.sliceId]?.revision)}.`);
    }
    for (const p of plan.parked) {
        lines.push(`- ${line(p.sliceId)} parked by ${line(p.owner)}: ${line(p.reason)}. ` +
            `Wait for ${line(p.condition.type)}: ${line(p.condition.value)}`);
    }
    for (const q of list(ws.openQuestions)) {
        if (q?.status === "open") lines.push(`- ${line(q.id)}: ${line(q.question)}`);
    }
    const groups = Map.groupBy(plan.evidenceGaps.filter(g => !g.reason.startsWith("product_decision:")), gap => gap.reason);
    for (const [reason, gaps] of groups) {
        const ids = gaps.map(g => line(g.sliceId ?? ws.slug));
        lines.push(`- ${line(reason)}: ${ids.join(", ")}`);
    }
    for (const item of list(plan.nextSteps)) lines.push(`- ${line(item.sliceId)}: ${line(item.next)}`);
    for (const item of list(plan.openJobs)) lines.push(`- ${line(item.sliceId)}: finished, but no result was collected for ${line(item.test)}: ${item.jobs.map(line).join(", ")}`);
    const next = plan.nextActions[0];
    if (plan.nextActions.length > 1) lines.push(`- ${plan.nextActions.length - 1} other eligible claims. Recheck before claiming.`);
    const action = next ? `Next: begin ${line(next.sliceId)}. Start a worker only when it returns acquired: true.` :
        plan.status === "complete" ? "Complete. No further claims." :
        `Resolve blockers and recheck with /keel-resume ${line(ws.slug)}. Preserve reservations.`;
    lines.push("", action, "Full records: `workstream.json`, `slices/<sliceId>.json`.", "");
    return lines.join("\n");
}
