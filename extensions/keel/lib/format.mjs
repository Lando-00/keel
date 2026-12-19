import { resolveProfile } from "./profiles.mjs";

export function formatWorkstreamSummary(ws, frontier, report) {
    if (!ws) {
        return "keel: no active workstream. Start one with `/keel <issue-or-goal>` or `/workitem open <title>`.";
    }
    const openEmpirical = (ws.openQuestions || []).filter(
        (q) => q.status === "open" && q.kind === "empirical",
    );
    const openProduct = (ws.openQuestions || []).filter(
        (q) => q.status === "open" && q.kind === "product",
    );

    const { profile, learn } = resolveProfile(ws.strategy ?? {});
    const lines = [
        `keel: ${ws.slug} — "${ws.title}"`,
        `  Stage:    ${ws.stage} (forge: ${ws.forge || "local"}, base: ${ws.baseBranch || "main"})`,
        `  Strategy: ${ws.strategy?.selected ? `${ws.strategy.selected} (${ws.strategy.estimatedPrs || "?"} PRs)` : "(not chosen yet)"}`,
        `  Profile:  ${profile} | Learn: ${learn ? "on" : "off"} | Worker cap: ${ws.strategy?.maxConcurrentWorkers ?? "adaptive"}`,
        `  Ledger:   ${ws.empiricalFacts?.length || 0} fact(s), ${ws.decisions?.length || 0} decision(s), ${openProduct.length} open product question(s), ${openEmpirical.length} open empirical question(s)`,
    ];
    if (ws.learnSessionId) {
        lines.push(`  Teach:    Companion session ${ws.learnSessionId}`);
    }

    if (ws.spike?.headSha || ws.spike?.branch) {
        const prPart = ws.spike.prNumber ? ` (PR #${ws.spike.prNumber})` : "";
        lines.push(
            `  Spike:    ${ws.spike.branch || "pinned"} @ ${(ws.spike.headSha || "").slice(0, 8)}${prPart}`,
        );
    }

    if (ws.carveSummary) {
        lines.push(
            `  Carve:    ${ws.carveSummary.totalFiles} file(s), ${ws.carveSummary.totalHunks} hunk(s) [${ws.carveSummary.planned ? `planned -> ${ws.carveSummary.plannedSlices.join(", ")}` : "unplanned"}]`,
        );
    }

    if (ws.strategy?.slices?.length) {
        const waiting = new Map(
            [...(frontier?.blocked ?? []), ...(frontier?.waitingVerification ?? [])]
                .map(item => [item.sliceId, item]),
        );
        lines.push("  Slices:");
        for (const s of ws.strategy.slices) {
            const rec = ws.sliceRecords?.[s.sliceId];
            const item = waiting.get(s.sliceId);
            const reason = item?.reason ?? (rec?.checks?.staleAfterRebase ? "stale" : null);
            const local = frontier?.localCompleted?.some(item => item.sliceId === s.sliceId);
            const state = local ? "local complete, no PR verdict" : reason ? `waiting: ${reason}` : rec?.state || "planned";
            const parents = item?.waitingOn?.length ? ` (needs ${item.waitingOn.join(", ")})` : "";
            const pr = rec?.prUrl || (rec?.prNumber ? `PR #${rec.prNumber}` : "");
            const receipt = rec?.attempt?.releasedAt ? null : rec?.attempt?.delivery?.status;
            lines.push(
                `    [${state}] ${s.sliceId}: ${s.title}${pr ? ` (${pr})` : ""}${parents}${receipt ? ` (delivery: ${receipt})` : ""}`,
            );
        }
    }
    if (report?.findings.length) lines.push(formatReconcileReport(report));

    return lines.join("\n");
}

export function formatReconcileReport({ workstream, findings, applied, skipped }) {
    const mode = applied ? `${applied.length} applied, ${skipped.length} skipped` : "report only";
    const lines = [`keel reconcile: ${workstream} (${mode})`];
    if (!findings.length) lines.push("  No findings.");
    for (const finding of findings) {
        lines.push(`  ${finding.sliceId ?? finding.observed.path} [${finding.code}] ${finding.nextAction}`);
    }
    return lines.join("\n");
}

export function formatWorkstreamList(listing) {
    if (!listing.workstreams?.length) {
        return "keel: no workstreams recorded in this repository yet.";
    }
    const lines = [`keel: ${listing.workstreams.length} workstream(s):`];
    for (const item of listing.workstreams) {
        const marker = item.active ? "*" : " ";
        const strat = item.strategy ? ` | ${item.strategy}` : "";
        lines.push(`  ${marker} ${item.slug} [${item.stage}${strat}] — ${item.title}`);
    }
    return lines.join("\n");
}

export function formatWorktreeList(result) {
    const lines = [
        `keel worktrees for ${result.repoName} (sibling root: ${result.worktreesDir || "n/a"}):`,
    ];
    for (const wt of result.worktrees) {
        const cur = wt.isCurrent ? "*" : " ";
        const role = wt.isMain ? "[main]" : wt.compliantPath ? "[sibling]" : "[NON-COMPLIANT]";
        const stateParts = [];
        if (wt.dirtyCount > 0) stateParts.push(`${wt.dirtyCount} dirty`);
        if (wt.unpushedCommits > 0) stateParts.push(`${wt.unpushedCommits} unpushed`);
        const health = stateParts.length > 0 ? stateParts.join(", ") : "clean";
        lines.push(
            `  ${cur} ${role} ${(wt.branch || "(detached)").padEnd(26)} ${wt.path} (${health})`,
        );
    }
    if (result.findings?.length) {
        lines.push("  Findings:");
        for (const f of result.findings) {
            lines.push(`    - [${f.severity}] ${f.path}: ${f.issue}`);
        }
    }
    return lines.join("\n");
}

export function formatCarveStatus(status) {
    if (!status) {
        return "keel carve: no active workstream.";
    }
    if (!status.hasInventory) {
        return `keel carve (${status.workstream}): no spike diff inventory captured yet. Run \`/carve <branch-or-pr>\`.`;
    }
    const lines = [
        `keel carve (${status.workstream}):`,
        `  Snapshot: ${status.snapshotRef} (${status.baseSha.slice(0, 8)}..${status.spikeSha.slice(0, 8)})`,
        `  Diff:     ${status.fileCount} file(s), ${status.hunkCount} hunk(s)`,
    ];
    if (!status.hasPlan) {
        lines.push("  Plan:     not locked yet");
    } else {
        lines.push(
            `  Ledger:   ${status.counts.slice} slice, ${status.counts.rewrite} rewrite, ${status.counts.drop} drop (${status.counts.splitHunks} multi-slice split hunk(s))`,
        );
        lines.push(
            `  Slices:   ${status.slices.map((s) => s.sliceId).join(" -> ")}`,
        );
    }
    return lines.join("\n");
}

export function formatDoctorReport(report) {
    const lines = ["keel doctor:"];
    lines.push(`  Copilot home: ${report.copilotHome}`);
    lines.push(`  gh CLI:       ${report.ghAvailable ? "available" : "missing"}`);
    lines.push("  Companion plugins:");
    for (const p of report.plugins) {
        let status = "unknown";
        if (p.installed === false) status = "NOT INSTALLED";
        else if (p.installed && p.enabled != null) {
            status = p.enabled ? "enabled" : "disabled";
            if (p.version) status += ` (v${p.version})`;
        }
        lines.push(`    - ${p.name.padEnd(20)} ${status}`);
    }
    for (const warning of report.warnings ?? []) lines.push(`  Inventory warning: ${warning}`);
    const sheet = report.pstackSheet;
    const presence = sheet.exists == null ? "unknown" : sheet.exists ? "present" : "missing";
    lines.push(
        `  pstack model sheet: ${presence} (session hook: ${sheet.sessionHook ?? "unknown"})`,
    );
    lines.push(`    Note: ${sheet.advice}`);
    if (report.repo?.isGitRepo) {
        lines.push(
            `  Repository:   ${report.repo.repoName} (default: ${report.repo.defaultBranch})`,
        );
        lines.push(`  Worktrees:    ${report.repo.worktreesDir} (${report.repo.worktreeCount} total)`);
        lines.push(
            `  Repo docs:    GLOSSARY.md=${report.repo.docs.glossary ? "yes" : "no"}, docs/adr=${report.repo.docs.adrDir ? "yes" : "no"}, AGENTS.md=${report.repo.docs.agentsMd ? "yes" : "no"}`,
        );
        if (report.repo.findings?.length) {
            for (const f of report.repo.findings) {
                lines.push(`    ! [${f.severity}] ${f.path}: ${f.issue}`);
            }
        }
    } else {
        lines.push("  Repository:   (not inside a git repository)");
    }
    return lines.join("\n");
}

export function formatAdvisorReport(report) {
    if (report.direct && !report.workstream) {
        return "Work directly and verify the edit. This small change needs no new workstream or extra workers.";
    }
    const headerParts = [];
    if (report.workstream) headerParts.push(`workstream: ${report.workstream}`);
    headerParts.push(`forge: ${report.forge} | suggested PR strategy: ${report.suggestedStrategy}`);
    const lines = [
        `keel skill advisor (${headerParts.join(", ")})`,
        `  Profile: ${report.profile} | Workers: ${report.workerMode} | Learn: ${report.teachMode}`,
        `  Gates: ${report.gates.join(", ")}`,
        `  Signals: ${report.detectedSignals.join(", ") || "none"}`,
        `  Forge note: ${report.forgeNotes}`,
    ];
    if (report.unavailable.length) lines.push(`  Unavailable: ${report.unavailable.join(", ")}`);
    for (const warning of report.warnings ?? []) lines.push(`  Inventory warning: ${warning}`);
    for (const step of report.leanAutopilotChecklist) lines.push(`  - ${step}`);
    if (report.specPhase?.length) {
        lines.push("  Spec-Creation Skills:");
        for (const item of report.specPhase) {
            lines.push(`    - ${item.skill} [${item.source}]: ${item.why}`);
        }
    }
    if (report.ticketPhase?.length) {
        lines.push("  Per-Ticket Execution Skills (stamp into child kickoffs):");
        for (const item of report.ticketPhase) {
            lines.push(`    - ${item.skill} [${item.source}]: ${item.why}`);
        }
    }
    if (report.optInHeavyGates?.length) {
        lines.push("  Selective High-Rigor Gates (opt-in only where signal applies):");
        for (const g of report.optInHeavyGates) {
            lines.push(`    - ${g.skill} (${g.when}): ${g.why} Cost: ${g.cost}`);
        }
    }
    if (report.skippedMethods?.length) {
        lines.push("  Skipped methods:");
        for (const item of report.skippedMethods) lines.push(`    - ${item.skill}: ${item.why}`);
    }
    return lines.join("\n");
}
