import { isValidGitOid, isValidSlug } from "./command.mjs";
import { validateParallelFileFencing } from "./fencing.mjs";
import { computeFrontier } from "./frontier.mjs";
import { plannedChecks, showCommand } from "./checks.mjs";
import { passedTests, savedJobs, stillOpen } from "./proof.mjs";
import { normalizeRecord } from "./state-machine.mjs";

const text = value => typeof value === "string" && value.trim().length > 0;
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);

function validPark({ reason, owner, condition }) {
    return text(reason) && text(owner) && text(condition?.value) &&
        ["human", "dependency", "external"].includes(condition.type);
}

function validRecord(id, record) {
    const { attempt, revision, implementation, pr, parked } = record;
    if (record.malformed || (record.sliceId != null && record.sliceId !== id)) return false;
    return Number.isSafeInteger(revision) && revision >= 0 &&
        ["planned", "in_progress", "blocked", "done"].includes(implementation) &&
        ["none", "open", "merged"].includes(pr) &&
        (attempt === null || (text(attempt.id) && isValidGitOid(attempt.baseSha) &&
            (attempt.releasedAt == null || text(attempt.releasedAt)) &&
            (attempt.delivery == null || (text(attempt.delivery.key) &&
                ["pending", "confirmed", "failed", "uncertain"].includes(attempt.delivery.status))))) &&
        (parked == null || (object(parked) && validPark(parked)));
}

function indexFrontier(frontier, ids) {
    const index = new Map();
    for (const key of ["ready", "completed", "localCompleted", "blocked", "waitingVerification", "inProgress"]) {
        if (!Array.isArray(frontier[key])) return null;
        for (const item of frontier[key]) {
            if (!ids.has(item?.sliceId) || index.has(item.sliceId)) return null;
            index.set(item.sliceId, { key, reason: item.reason, digest: item.digest });
        }
    }
    return index.size === ids.size ? index : null;
}

function proven(slice, rec, { key, digest }) {
    if (rec.implementation !== "done" || rec.attempt?.delivery?.status === "failed") return false;
    if (slice.noPush) {
        const proof = rec.localCompletion;
        // observeLocal checks the scoped files and receipt. Bind that result to this attempt.
        return key === "localCompleted" && proof?.noPush === true && text(digest) && proof.digest === digest &&
            text(proof.evidenceDigest) && text(proof.evidencePath) && proof.checks?.testsPassed === true &&
            proof.checks.codeReviewClean === true && !proof.checks.staleAfterRebase &&
            rec.attempt && proof.attemptId === rec.attempt.id && isValidGitOid(proof.baseSha) &&
            (!slice.carveRequired || proof.checks.carveAuditClean === true);
    }
    return key === "completed" && rec.verification === "passed" && ["merged", "open"].includes(rec.pr);
}

function reservationConflict(candidate, owners) {
    for (const owner of owners) {
        if (owner.exclusiveResources?.some(name =>
            candidate.exclusiveResources?.some(other => other.trim() === name.trim()))) return "resource";
        try {
            // A dependency edge cannot waive a live reservation.
            validateParallelFileFencing([{ ...owner, dependsOn: [] }, { ...candidate, dependsOn: [] }]);
        } catch (error) {
            if (!(error instanceof Error)) throw error;
            return "file_fence";
        }
    }
}

function editing(rec) {
    return rec?.implementation === "in_progress" && rec.pr === "none" && !rec.parked &&
        text(rec.childSessionId) && rec.attempt?.delivery?.status === "confirmed" &&
        !rec.attempt.releasedAt && rec.attempt.preflight?.launchMode !== "remote";
}

export function auditCompletion(snapshot) {
    const { workstream: ws, observations, findings, frontier, policy } = snapshot ?? {};
    const held = [], parked = [], evidenceGaps = [], nextActions = [], selfReported = [], agentTested = [], weakChecks = [], changedChecks = [], recheckedLater = [], openJobs = [];
    const result = status => ({
        workstream: ws?.slug, status, humanOnly: status === "needs_input",
        held, parked, evidenceGaps, nextActions, ...(nextSteps().length ? { nextSteps: nextSteps() } : {}), ...(recheckedLater.length ? { recheckedLater } : {}), ...(openJobs.length ? { openJobs } : {}), ...(selfReported.length ? { selfReported } : {}),
        ...(agentTested.length ? { agentTested } : {}), ...(weakChecks.length ? { weakChecks } : {}), ...(changedChecks.length ? { changedChecks } : {}),
        ...(status === "complete" && observations.untestedTogether?.length ? { untestedTogether: observations.untestedTogether } : {}), 
        ...(status === "complete" && !observations.untestedTogether?.length && ws.together?.agentTests?.length
            ? ws.together.review ? { repeatedTogether: ws.together.review } : { notRepeatedTogether: ws.together.agentTests } : {}),
        ...(ws?.strategy?.relaxed?.length ? { relaxed: ws.strategy.relaxed } : {}),
    });
    const nextSteps = () => [...new Set(evidenceGaps.map(item => item.sliceId))].filter(id => observations?.slices?.[id]?.nextStep)
        .map(sliceId => ({ sliceId, next: observations.slices[sliceId].nextStep }));
    const gap = (sliceId, reason) => evidenceGaps.push({ sliceId, reason });
    function inconsistent(reason, sliceId = null) {
        gap(sliceId, reason);
        return result("inconsistent");
    }

    const slices = ws?.strategy?.slices ?? [];
    const explore = ws?.strategy?.profile === "explore";
    if (!isValidSlug(ws?.slug) || !Array.isArray(slices) || !object(ws.sliceRecords)) return inconsistent("missing_plan");
    if (slices.some(s => !isValidSlug(s?.sliceId) || (s.noPush != null && typeof s.noPush !== "boolean") ||
        (s.exclusiveResources != null && (!Array.isArray(s.exclusiveResources) || !s.exclusiveResources.every(text))))) {
        return inconsistent("invalid_slice");
    }
    const ids = new Set(slices.map(slice => slice?.sliceId));
    const supplied = frontier?.workstream === ws.slug && indexFrontier(frontier, ids);
    if (!object(observations?.slices) || !Array.isArray(findings) || !supplied ||
        !["pr", "local"].includes(policy?.publication) || policy.autoMerge !== false ||
        typeof policy.scheduled !== "boolean" || (policy.maxConcurrentWorkers !== null &&
            (!Number.isSafeInteger(policy.maxConcurrentWorkers) || policy.maxConcurrentWorkers < 1))) {
        return inconsistent("invalid_snapshot");
    }
    const questions = ws.openQuestions ?? [];
    if (!Array.isArray(questions) || questions.some(q => !["product", "empirical"].includes(q?.kind) ||
        !["open", "resolved"].includes(q.status))) return inconsistent("invalid_questions");
    if (ws.decisions != null && (!Array.isArray(ws.decisions) ||
        ws.decisions.some(d => !text(d?.id) || !text(d.decision) || !text(d.rationale)))) {
        return inconsistent("invalid_decisions");
    }
    const product = questions.filter(q => q.kind === "product" && q.status === "open");
    for (const q of product) gap(null, `product_decision:${q.id}`);
    if (!text(ws.strategy?.selected) || (!explore && !slices.length)) {
        if (!slices.length && product.length && !Object.keys(ws.sliceRecords).length && !findings.length &&
            !questions.some(q => q.status === "open" && q.kind === "empirical")) return result("needs_input");
        return inconsistent("missing_plan");
    }
    const records = new Map();
    for (const id of Object.keys(ws.sliceRecords).sort()) {
        const raw = ws.sliceRecords[id];
        if (!object(raw)) return inconsistent("invalid_record", id);
        const rec = normalizeRecord(raw);
        if (!validRecord(id, rec)) return inconsistent("invalid_record", id);
        records.set(id, rec);
        const { attempt, childSessionId } = rec;
        const active = attempt ? !attempt.releasedAt : rec.implementation === "in_progress" ||
            (childSessionId && rec.implementation !== "done");
        const delivery = attempt?.delivery;
        const pending = delivery && ["pending", "uncertain"].includes(delivery.status);
        if (active || (pending && attempt.workerStopped !== true)) {
            held.push({ sliceId: id, attemptId: attempt?.id, deliveryKey: delivery?.key,
                deliveryStatus: delivery?.status, childSessionId, baseSha: attempt?.baseSha });
        }
        const stoppedForReplan = attempt?.releasedAt && attempt.workerStopped === true &&
            (rec.implementation === "planned" || rec.parked);
        if (pending && !stoppedForReplan) gap(id, `delivery_${delivery.status}`);
        if (rec.parked) parked.push({ ...rec.parked, sliceId: id });
        if (!ids.has(id) && (active || pending || rec.parked)) return inconsistent("orphan_record", id);
    }

    // An earlier frontier cannot vouch for a verdict after its observed refs change.
    let fresh;
    try {
        fresh = indexFrontier(computeFrontier(ws, observations, policy), ids);
    } catch (error) {
        if (!(error instanceof Error)) throw error;
        return inconsistent("invalid_frontier");
    }
    if (!fresh) return inconsistent("invalid_frontier");
    const blocked = new Set(held.map(item => item.sliceId));
    const owners = slices.filter(s => blocked.has(s.sliceId));
    for (const gap of evidenceGaps) {
        if (gap.sliceId) blocked.add(gap.sliceId);
    }
    for (const p of parked) blocked.add(p.sliceId);
    for (const finding of findings) {
        if (!text(finding?.code) || (finding.sliceId != null && !ids.has(finding.sliceId))) {
            return inconsistent("invalid_finding");
        }
        // An upgrade or a new worker limit cannot change what Keel already saw pass.
        if (["unrelated_changes", "version_mismatch"].includes(finding.code)) continue;
        if (finding.code === "orphan_worktree" && finding.observed?.empty) continue;
        if (finding.code === "dirty_worktree" && editing(records.get(finding.sliceId))) continue;
        gap(finding.sliceId ?? null, finding.code);
        if (finding.code !== "orphan_worktree") blocked.add(finding.sliceId ?? null);
    }
    if (!isValidGitOid(observations.baseSha)) gap(null, "base_unknown");
    if (ws.together?.failed) gap(null, "combined_check_failed");
    if (explore) {
        if (!Array.isArray(ws.empiricalFacts) || !ws.empiricalFacts.some(f => text(f?.claim) && text(f.evidence))) {
            gap(null, "missing_findings");
        }
        if (questions.some(q => q.kind === "empirical" && q.status === "open")) gap(null, "open_investigation");
    }

    const verified = new Set();
    const candidates = [];
    for (const slice of slices) {
        const id = slice.sliceId;
        if (blocked.has(id)) continue;
        const rec = records.get(id) ?? normalizeRecord({});
        const { key, reason, digest } = fresh.get(id);
        if (key !== supplied.get(id).key || digest !== supplied.get(id).digest) gap(id, "frontier_changed");
        else if (observations.slices[id]?.evidenceProblem) gap(id, "evidence_unreadable");
        else if (observations.slices[id]?.problems?.length && rec.pr !== "merged") gap(id, "checkout_unknown");
        else if (proven(slice, rec, fresh.get(id))) {
            verified.add(id);
            if ((rec.localCompletion?.checksSource ?? rec.checks?.source) === "reported") selfReported.push(id);
            if (rec.localCompletion?.rechecked) recheckedLater.push({ sliceId: id, commit: rec.localCompletion.headSha, saw: rec.localCompletion.review });
            const source = rec.localCompletion?.digest ?? rec.checks?.sourceDigest;
            // A finished ticket can still have a job whose result would reopen it.
            for (const [test, started] of Object.entries(rec.testing ?? {})) {
                const asked = slice.prove?.find(item => item.id === test);
                if (stillOpen(started, asked, { digest: source, headSha: started.headSha }) && savedJobs(started).length) openJobs.push({ sliceId: id, test, jobs: savedJobs(started) });
            }
            for (const argv of plannedChecks(slice)) {
                const run = rec.runs?.findLast(item => item.digest === source && showCommand(item.argv) === showCommand(argv));
                if (run?.weak) weakChecks.push({ sliceId: id, check: showCommand(argv) });
                // A changed check that still fails without the change has shown its worth.
                if (run?.edited?.length && run.weak !== false) changedChecks.push({ sliceId: id, check: showCommand(argv), files: run.edited });
            }
            for (const { id: test, what, by, last } of passedTests(slice, rec, source)) {
                agentTested.push({ sliceId: id, test, what, by, ...(last.tester ? { tester: last.tester } : {}), actual: last.actual,
                    ...(last.evidence?.every(item => item.url) ? { linkOnly: true } : {}) });
            }
        }
        else if (!explore && rec.state === "planned" && key === "ready") candidates.push(slice);
        else gap(id, reason ?? "unfinished");
    }
    const dependencies = new Map(slices.map(s => [s.sliceId, s.dependsOn ?? []]));
    const ready = new Map();
    function gitReady(id) {
        if (!ready.has(id)) {
            const usable = !records.get(id)?.localCompletion || observations.slices[id]?.localReady === true;
            ready.set(id, verified.has(id) && usable && dependencies.get(id).every(gitReady));
        }
        return ready.get(id);
    }
    for (const { sliceId, dependsOn = [] } of slices) {
        if (verified.has(sliceId) && !dependsOn.every(gitReady)) gap(sliceId, "dependency");
    }
    let slots = Math.min(policy.maxConcurrentWorkers ?? Infinity, observations.hostLimit ?? Infinity) - held.length;
    for (const candidate of candidates) {
        const { sliceId: id, dependsOn = [] } = candidate;
        const conflict = reservationConflict(candidate, owners);
        if (!dependsOn.every(gitReady)) gap(id, "dependency");
        else if (conflict) gap(id, conflict);
        else if (slots <= 0) gap(id, "capacity");
        else if (!product.length && !blocked.has(null) && isValidGitOid(observations.baseSha)) {
            nextActions.push({ type: "claim", sliceId: id });
            slots--;
        }
    }
    if (nextActions.length) return result("runnable");
    if (held.length) {
        const running = held.some(h => h.childSessionId && h.deliveryStatus === "confirmed" &&
            !records.get(h.sliceId).parked && !evidenceGaps.some(g => g.sliceId === h.sliceId));
        return result(running ? "working" : "waiting");
    }
    if (parked.length || evidenceGaps.length) {
        const human = new Set(parked.filter(p => p.condition.type === "human").map(p => p.sliceId));
        const dependent = new Set(evidenceGaps.filter(g => g.reason === "dependency").map(g => g.sliceId));
        function waitsForHuman(id) {
            if (human.has(id)) return true;
            if (!dependent.has(id) || (records.get(id)?.implementation ?? "planned") !== "planned") return false;
            const unmet = dependencies.get(id)?.filter(parent => !gitReady(parent));
            if (!unmet?.length || !unmet.every(waitsForHuman)) return false;
            human.add(id);
            return true;
        }
        const humanOnly = parked.every(p => p.condition.type === "human") && evidenceGaps.every(g =>
            g.reason.startsWith("product_decision:") || (g.reason === "dependency" && waitsForHuman(g.sliceId)));
        return result(humanOnly ? "needs_input" : "waiting");
    }
    return result(verified.size === slices.length ? "complete" : "waiting");
}
