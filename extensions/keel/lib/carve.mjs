import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { assertValidGitRef, assertValidSlug, isValidGitOid, runCommand } from "./command.mjs";
import { getWorkstream, resolveStoreRoot, validateAcyclicSlices } from "./store.mjs";

function atomicWriteJson(filePath, value) {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
    renameSync(tmp, filePath);
}

function readJsonOrNull(filePath) {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, "utf8"));
}

function normalizePosixPath(p) {
    return String(p || "").replace(/\\/g, "/").replace(/^\.\//, "");
}

function normalizeDiffLine(line) {
    return line.slice(1).trim();
}

function computeHunkSignature(plusLines, minusLines) {
    const payload = [
        ...minusLines.map((l) => `-${normalizeDiffLine(l)}`),
        ...plusLines.map((l) => `+${normalizeDiffLine(l)}`),
    ].join("\n");
    return createHash("sha256").update(payload).digest("hex").slice(0, 16);
}

/**
 * Parses unified `git diff --find-renames -U3` output into file records and
 * deterministic splittable hunk units (`H001..Hnnn`).
 *
 * File-level changes with zero text hunks (binary files, pure renames, empty
 * new/deleted files, mode-only edits) still receive a synthetic `Hnnn` unit so
 * nothing in the prototype diff can vanish untracked.
 */
export function parseUnifiedDiff(diffText) {
    const rawLines = String(diffText || "").split(/\r?\n/);
    const rawFiles = [];
    let curFile = null;
    let curHunk = null;

    const flushHunk = () => {
        if (!curHunk || !curFile) return;
        curFile.rawHunks.push(curHunk);
        curHunk = null;
    };

    const flushFile = () => {
        flushHunk();
        if (!curFile) return;
        rawFiles.push(curFile);
        curFile = null;
    };

    for (const line of rawLines) {
        if (line.startsWith("diff --git ")) {
            flushFile();
            const match = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
            curFile = {
                oldPath: match ? normalizePosixPath(match[1]) : "",
                path: match ? normalizePosixPath(match[2]) : "",
                status: "M",
                binary: false,
                modeChanged: false,
                rawHunks: [],
            };
            continue;
        }
        if (!curFile) continue;

        if (!curHunk) {
            if (line.startsWith("new file mode ")) {
                curFile.status = "A";
                continue;
            }
            if (line.startsWith("deleted file mode ")) {
                curFile.status = "D";
                continue;
            }
            if (line.startsWith("old mode ") || line.startsWith("new mode ")) {
                curFile.modeChanged = true;
                continue;
            }
            if (line.startsWith("rename from ")) {
                curFile.status = "R";
                curFile.oldPath = normalizePosixPath(line.slice("rename from ".length));
                continue;
            }
            if (line.startsWith("rename to ")) {
                curFile.status = "R";
                curFile.path = normalizePosixPath(line.slice("rename to ".length));
                continue;
            }
            if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) {
                curFile.binary = true;
                continue;
            }
            if (line.startsWith("--- ")) {
                if (line === "--- /dev/null") curFile.status = "A";
                continue;
            }
            if (line.startsWith("+++ ")) {
                if (line === "+++ /dev/null") curFile.status = "D";
                else if (line.startsWith("+++ b/")) {
                    curFile.path = normalizePosixPath(line.slice("+++ b/".length));
                }
                continue;
            }
        }

        if (line.startsWith("@@ ")) {
            flushHunk();
            const headerMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
            if (headerMatch) {
                curHunk = {
                    oldStart: Number.parseInt(headerMatch[1], 10),
                    oldCount: headerMatch[2] !== undefined ? Number.parseInt(headerMatch[2], 10) : 1,
                    newStart: Number.parseInt(headerMatch[3], 10),
                    newCount: headerMatch[4] !== undefined ? Number.parseInt(headerMatch[4], 10) : 1,
                    contextHeader: headerMatch[5].trim(),
                    plusLines: [],
                    minusLines: [],
                };
            }
            continue;
        }

        if (curHunk) {
            if (line.startsWith("+") && !line.startsWith("+++")) {
                curHunk.plusLines.push(line);
            } else if (line.startsWith("-") && !line.startsWith("---")) {
                curHunk.minusLines.push(line);
            }
        }
    }
    flushFile();

    rawFiles.sort((a, b) => a.path.localeCompare(b.path));

    const files = [];
    const hunks = [];
    let counter = 0;
    const nextHunkId = () => `H${String(++counter).padStart(3, "0")}`;

    for (const f of rawFiles) {
        const fileHunkIds = [];
        if (f.rawHunks.length === 0) {
            const hunkId = nextHunkId();
            fileHunkIds.push(hunkId);
            const syntheticTag = f.binary
                ? "binary-change"
                : f.status === "R"
                  ? `rename:${f.oldPath}->${f.path}`
                  : f.modeChanged
                    ? "mode-change"
                    : `file-${f.status}`;
            hunks.push({
                hunkId,
                path: f.path,
                oldPath: f.oldPath !== f.path ? f.oldPath : undefined,
                kind: "file-meta",
                oldRange: [0, 0],
                newRange: [0, 0],
                contextHeader: syntheticTag,
                addedLines: 0,
                removedLines: 0,
                signature: createHash("sha256")
                    .update(`${f.path}:${syntheticTag}`)
                    .digest("hex")
                    .slice(0, 16),
                sampleAddedLines: [],
                preview: `[${syntheticTag}]`,
            });
        } else {
            for (const h of f.rawHunks) {
                const hunkId = nextHunkId();
                fileHunkIds.push(hunkId);
                const previewLines = [
                    ...h.minusLines.slice(0, 3),
                    ...h.plusLines.slice(0, 4),
                ].slice(0, 6);
                const meaningfulAdded = h.plusLines
                    .map(normalizeDiffLine)
                    .filter((t) => t.length >= 4 && !/^[{});,\]]+$/.test(t));

                hunks.push({
                    hunkId,
                    path: f.path,
                    oldPath: f.oldPath !== f.path ? f.oldPath : undefined,
                    kind: "text",
                    oldRange: [h.oldStart, h.oldCount],
                    newRange: [h.newStart, h.newCount],
                    contextHeader: h.contextHeader,
                    addedLines: h.plusLines.length,
                    removedLines: h.minusLines.length,
                    signature: computeHunkSignature(h.plusLines, h.minusLines),
                    sampleAddedLines: meaningfulAdded.slice(0, 8),
                    preview: previewLines.join("\n"),
                });
            }
        }

        files.push({
            path: f.path,
            oldPath: f.oldPath !== f.path ? f.oldPath : undefined,
            status: f.status,
            binary: f.binary,
            hunkIds: fileHunkIds,
        });
    }

    return { files, hunks };
}

/**
 * Pins a spike PR or branch ref and generates `carve-inventory.json`.
 */
export async function buildCarveInventory({
    cwd = process.cwd(),
    slug,
    spikeRef,
    prNumber,
    baseRef,
} = {}) {
    const { root, topology } = await resolveStoreRoot(cwd);
    if (!topology.isGitRepo) {
        throw new Error("keel_carve requires a git repository.");
    }
    const ws = await getWorkstream({ cwd, slug });
    if (!ws) {
        throw new Error("No active workstream. Open one first with keel_workstream(action:'open').");
    }

    const repoDir = topology.currentCheckoutRoot || topology.mainRepoRoot;
    const snapshotRef = `refs/keel/spikes/${ws.slug}`;
    let targetRef = spikeRef;

    if (prNumber !== undefined && prNumber !== null) {
        const prInt = Number(prNumber);
        if (!Number.isInteger(prInt) || prInt <= 0) {
            throw new Error(`Invalid prNumber '${prNumber}'.`);
        }
        // GitHub exposes refs/pull/<n>/head; Azure DevOps exposes refs/pull/<n>/head or sourceRefName via `az repos pr show`
        let fetched = await runCommand(
            "git",
            ["fetch", "--", "origin", `+refs/pull/${prInt}/head:${snapshotRef}`],
            { cwd: repoDir, timeoutMs: 30_000 },
        );
        if (!fetched.ok && ws.forge === "azdo") {
            const azPr = await runCommand(
                "az",
                ["repos", "pr", "show", "--id", String(prInt), "--output", "json"],
                { cwd: repoDir, timeoutMs: 12_000 },
            );
            if (azPr.ok) {
                try {
                    const prJson = JSON.parse(azPr.stdout);
                    const sourceRef = String(prJson.sourceRefName || "").replace(/^refs\/heads\//, "");
                    if (sourceRef && assertValidGitRef(sourceRef, "ADO sourceRef")) {
                        fetched = await runCommand(
                            "git",
                            ["fetch", "--", "origin", `+refs/heads/${sourceRef}:${snapshotRef}`],
                            { cwd: repoDir, timeoutMs: 30_000 },
                        );
                    }
                } catch {
                    // Fall through to error message below
                }
            }
        }
        if (!fetched.ok) {
            throw new Error(
                `Failed to fetch PR #${prInt} into '${snapshotRef}': ${(fetched.stderr || "").trim()}. You can also pass spikeRef='<branch-name>' directly.`,
            );
        }
        targetRef = snapshotRef;
    } else {
        targetRef = assertValidGitRef(targetRef || ws.spike?.branch || "HEAD", "spikeRef");
    }

    const resolvedSpike = await runCommand(
        "git",
        ["rev-parse", "--verify", `${targetRef}^{commit}`],
        { cwd: repoDir },
    );
    if (!resolvedSpike.ok) {
        throw new Error(`Could not resolve spikeRef '${targetRef}' to a commit.`);
    }
    const spikeSha = resolvedSpike.stdout.trim();

    if (targetRef !== snapshotRef) {
        await runCommand("git", ["update-ref", snapshotRef, spikeSha], { cwd: repoDir });
    }

    const effectiveBaseRef = assertValidGitRef(baseRef || ws.baseBranch || topology.defaultBranch || "main", "baseRef");
    const mergeBase = await runCommand(
        "git",
        ["merge-base", effectiveBaseRef, spikeSha],
        { cwd: repoDir },
    );
    if (!mergeBase.ok) {
        throw new Error(
            `Could not compute merge-base between '${effectiveBaseRef}' and '${spikeSha}'.`,
        );
    }
    const baseSha = mergeBase.stdout.trim();

    const diff = await runCommand(
        "git",
        [
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--find-renames",
            "-U3",
            `${baseSha}..${spikeSha}`,
            "--",
        ],
        { cwd: repoDir, maxStdoutBytes: 32 * 1024 * 1024, timeoutMs: 30_000 },
    );
    if (!diff.ok) {
        throw new Error(`git diff failed: ${(diff.stderr || "").trim()}`);
    }
    if (diff.stdoutTruncated) {
        throw new Error("Spike diff exceeded 32 MiB safety buffer; narrow or exclude generated artifacts first.");
    }

    const parsed = parseUnifiedDiff(diff.stdout);
    const inventory = {
        schemaVersion: 1,
        workstream: ws.slug,
        baseRef: effectiveBaseRef,
        baseSha,
        spikeRef: targetRef,
        spikeSha,
        snapshotRef,
        createdAt: new Date().toISOString(),
        files: parsed.files,
        hunks: parsed.hunks,
    };

    const wsDir = join(root, "workstreams", ws.slug);
    atomicWriteJson(join(wsDir, "carve-inventory.json"), inventory);
    return inventory;
}

/**
 * Validates and persists `carve-plan.json` (total hunk ledger + slice DAG).
 *
 * Supports:
 * - `{ disposition: "slice", slices: ["01-seam"] }` (or multiple slices with `splitNote`)
 * - `{ disposition: "rewrite", slices: ["02-feature"], reason: "...", verification: "..." }`
 * - `{ disposition: "drop", reason: "..." }`
 */
export async function saveCarvePlan({
    cwd = process.cwd(),
    slug,
    slices,
    ledger,
} = {}) {
    const { root } = await resolveStoreRoot(cwd);
    const ws = await getWorkstream({ cwd, slug });
    if (!ws) throw new Error("No active workstream.");

    const wsDir = join(root, "workstreams", ws.slug);
    const inventory = readJsonOrNull(join(wsDir, "carve-inventory.json"));
    if (!inventory) {
        throw new Error("No carve-inventory.json found. Run keel_carve(action:'inventory') first.");
    }
    if (!Array.isArray(slices) || slices.length === 0) {
        throw new Error("At least one slice is required in 'slices'.");
    }
    validateAcyclicSlices(slices);

    const validSliceIds = new Set(slices.map((s) => s.sliceId));
    const knownHunkIds = new Set(inventory.hunks.map((h) => h.hunkId));
    const providedEntries = ledger && typeof ledger === "object" ? ledger : {};

    const missingHunks = [];
    const errors = [];

    for (const h of inventory.hunks) {
        const entry = providedEntries[h.hunkId];
        if (!entry) {
            missingHunks.push(`${h.hunkId} (${h.path})`);
            continue;
        }
        if (!["slice", "rewrite", "drop"].includes(entry.disposition)) {
            errors.push(`${h.hunkId}: invalid disposition '${entry.disposition}'`);
            continue;
        }
        if (entry.disposition === "drop") {
            if (!entry.reason || String(entry.reason).trim().length < 5) {
                errors.push(`${h.hunkId}: 'drop' requires a concise reason (>= 5 chars)`);
            }
            continue;
        }
        const targetSlices = Array.isArray(entry.slices) ? entry.slices : [];
        if (targetSlices.length === 0) {
            errors.push(`${h.hunkId}: '${entry.disposition}' requires at least one target sliceId in 'slices'`);
            continue;
        }
        for (const sid of targetSlices) {
            if (!validSliceIds.has(sid)) {
                errors.push(`${h.hunkId}: references unknown sliceId '${sid}'`);
            }
        }
        if (entry.disposition === "slice" && targetSlices.length > 1 && !String(entry.splitNote || "").trim()) {
            errors.push(
                `${h.hunkId}: assigned across multiple slices (${targetSlices.join(", ")}) without a 'splitNote' explaining how the hunk splits`,
            );
        }
        if (entry.disposition === "rewrite") {
            if (!String(entry.reason || "").trim() || !String(entry.verification || "").trim()) {
                errors.push(
                    `${h.hunkId}: 'rewrite' requires both 'reason' and 'verification' (test/review proof)`,
                );
            }
        }
    }

    for (const key of Object.keys(providedEntries)) {
        if (!knownHunkIds.has(key)) {
            errors.push(`Unknown hunkId '${key}' is not in carve-inventory.json`);
        }
    }

    if (missingHunks.length > 0 || errors.length > 0) {
        const parts = [];
        if (missingHunks.length > 0) {
            parts.push(`Unassigned spike hunks (${missingHunks.length}): ${missingHunks.join(", ")}`);
        }
        if (errors.length > 0) {
            parts.push(`Ledger validation errors: ${errors.join("; ")}`);
        }
        throw new Error(parts.join(" | "));
    }

    const plan = {
        schemaVersion: 1,
        workstream: ws.slug,
        inventoryBaseSha: inventory.baseSha,
        inventorySpikeSha: inventory.spikeSha,
        createdAt: new Date().toISOString(),
        slices: slices.map((s) => ({
            sliceId: assertValidSlug(s.sliceId, "sliceId"),
            title: String(s.title || s.sliceId).trim(),
            summary: String(s.summary || "").trim(),
            dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn : [],
            tddMode: s.tddMode || "mattpocock-seam",
            verificationCmds: Array.isArray(s.verificationCmds) ? s.verificationCmds : [],
        })),
        ledger: providedEntries,
    };

    atomicWriteJson(join(wsDir, "carve-plan.json"), plan);
    return plan;
}

function rangesOverlap(aStart, aCount, bStart, bCount) {
    const aEnd = aStart + Math.max(aCount, 1) - 1;
    const bEnd = bStart + Math.max(bCount, 1) - 1;
    return aStart <= bEnd && bStart <= aEnd;
}

/**
 * Audits either a single carved slice (`mode: "slice"`) or the top of the
 * carved PR stack against the pinned spike (`mode: "stack-top"`).
 *
 * Explicitly separates mechanical diff coverage from rewrites that require
 * behavioral test + code-review sign-off.
 */
export async function auditCarve({
    cwd = process.cwd(),
    slug,
    mode = "stack-top",
    sliceId,
    headRef = "HEAD",
    baseRef,
} = {}) {
    const { root, topology } = await resolveStoreRoot(cwd);
    if (!topology.isGitRepo) throw new Error("keel_carve audit requires a git repository.");
    const ws = await getWorkstream({ cwd, slug });
    if (!ws) throw new Error("No active workstream.");

    const wsDir = join(root, "workstreams", ws.slug);
    const inventory = readJsonOrNull(join(wsDir, "carve-inventory.json"));
    const plan = readJsonOrNull(join(wsDir, "carve-plan.json"));
    if (!inventory || !plan) {
        throw new Error("Both carve-inventory.json and carve-plan.json must exist before auditing.");
    }
    if (plan.inventorySpikeSha !== inventory.spikeSha) {
        throw new Error("carve-plan.json is out of date with carve-inventory.json; re-save the plan.");
    }

    const repoDir = topology.currentCheckoutRoot || topology.mainRepoRoot;
    const validHead = isValidGitOid(headRef) ? headRef : assertValidGitRef(headRef, "headRef");
    const resolvedHead = await runCommand(
        "git",
        ["rev-parse", "--verify", `${validHead}^{commit}`],
        { cwd: repoDir },
    );
    if (!resolvedHead.ok) {
        throw new Error(`Could not resolve headRef '${headRef}' to a commit.`);
    }
    const headSha = resolvedHead.stdout.trim();

    if (mode === "slice") {
        const validSlice = assertValidSlug(sliceId, "sliceId");
        const effectiveBase = baseRef
            ? isValidGitOid(baseRef)
                ? baseRef
                : assertValidGitRef(baseRef, "baseRef")
            : inventory.baseSha;
        const sliceDiffRes = await runCommand(
            "git",
            [
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--find-renames",
                "-U3",
                `${effectiveBase}..${headSha}`,
                "--",
            ],
            { cwd: repoDir, maxStdoutBytes: 16 * 1024 * 1024 },
        );
        if (!sliceDiffRes.ok) {
            throw new Error(`Failed to diff slice '${validSlice}': ${(sliceDiffRes.stderr || "").trim()}`);
        }
        const sliceDiff = parseUnifiedDiff(sliceDiffRes.stdout);
        const touchedPaths = new Set(sliceDiff.files.map((f) => f.path));
        const sliceSignatures = new Set(sliceDiff.hunks.map((h) => h.signature));

        const assignedSliceHunks = inventory.hunks.filter((h) => {
            const entry = plan.ledger[h.hunkId];
            return entry?.disposition === "slice" && entry.slices?.includes(validSlice);
        });
        const assignedRewriteHunks = inventory.hunks.filter((h) => {
            const entry = plan.ledger[h.hunkId];
            return entry?.disposition === "rewrite" && entry.slices?.includes(validSlice);
        });

        const allowedSpikePaths = new Set(
            [...assignedSliceHunks, ...assignedRewriteHunks].map((h) => h.path),
        );
        const allSpikePaths = new Set(inventory.files.map((f) => f.path));

        const missingAssignedFiles = [];
        const partialOrModifiedHunks = [];
        const matchedHunks = [];

        for (const h of assignedSliceHunks) {
            const entry = plan.ledger[h.hunkId];
            const isSplitHunk = (entry.slices?.length || 0) > 1;
            if (!touchedPaths.has(h.path)) {
                missingAssignedFiles.push(`${h.hunkId} (${h.path})`);
                continue;
            }
            if (sliceSignatures.has(h.signature)) {
                matchedHunks.push(h.hunkId);
                continue;
            }
            const fileAtHead = await runCommand("git", ["show", `${headSha}:${h.path}`], {
                cwd: repoDir,
            });
            const normalizedHeadText = fileAtHead.ok
                ? new Set(
                      fileAtHead.stdout
                          .split(/\r?\n/)
                          .map((l) => l.trim())
                          .filter(Boolean),
                  )
                : new Set();
            const allSamplePresent =
                h.sampleAddedLines.length > 0 &&
                h.sampleAddedLines.every((sample) => normalizedHeadText.has(sample));

            if (allSamplePresent) {
                matchedHunks.push(h.hunkId);
            } else {
                partialOrModifiedHunks.push({
                    hunkId: h.hunkId,
                    path: h.path,
                    splitAcrossSlices: isSplitHunk,
                    splitNote: entry.splitNote || undefined,
                });
            }
        }

        const unexpectedOverlapFiles = [];
        const addedCleanFiles = [];
        for (const p of touchedPaths) {
            if (allowedSpikePaths.has(p)) continue;
            if (allSpikePaths.has(p)) {
                unexpectedOverlapFiles.push(p);
            } else {
                addedCleanFiles.push(p);
            }
        }

        const unsplitPartials = partialOrModifiedHunks.filter((item) => !item.splitAcrossSlices);
        const ok =
            missingAssignedFiles.length === 0 &&
            unexpectedOverlapFiles.length === 0 &&
            unsplitPartials.length === 0;

        return {
            ok,
            mode: "slice",
            sliceId: validSlice,
            baseRef: effectiveBase,
            headSha,
            matchedHunks,
            partialOrModifiedHunks,
            missingAssignedFiles,
            unexpectedOverlapFiles,
            addedCleanFiles,
            rewriteChecklist: assignedRewriteHunks.map((h) => ({
                hunkId: h.hunkId,
                path: h.path,
                reason: plan.ledger[h.hunkId].reason,
                verificationRequired: plan.ledger[h.hunkId].verification,
            })),
        };
    }

    // mode === "stack-top": direct residual comparison between spikeSha and headSha
    const residualRes = await runCommand(
        "git",
        [
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--find-renames",
            "-U1",
            `${inventory.spikeSha}..${headSha}`,
            "--",
        ],
        { cwd: repoDir, maxStdoutBytes: 16 * 1024 * 1024 },
    );
    if (!residualRes.ok) {
        throw new Error(
            `Failed to compute stack-top residual diff: ${(residualRes.stderr || "").trim()}`,
        );
    }

    const residual = parseUnifiedDiff(residualRes.stdout);
    const spikeFileSet = new Set(inventory.files.map((f) => f.path));

    const hunksByPath = new Map();
    for (const h of inventory.hunks) {
        if (!hunksByPath.has(h.path)) hunksByPath.set(h.path, []);
        hunksByPath.get(h.path).push(h);
    }

    const accountedDrops = [];
    const accountedRewrites = [];
    const netNewFiles = [];
    const unaccountedDrift = [];

    for (const resHunk of residual.hunks) {
        if (!spikeFileSet.has(resHunk.path)) {
            if (!netNewFiles.includes(resHunk.path)) netNewFiles.push(resHunk.path);
            continue;
        }
        const candidates = hunksByPath.get(resHunk.path) || [];
        const overlapping = candidates.filter((sh) => {
            if (sh.kind === "file-meta" || resHunk.kind === "file-meta") return true;
            return rangesOverlap(
                sh.newRange[0],
                Math.max(sh.newRange[1], 1) + 6,
                resHunk.oldRange[0],
                Math.max(resHunk.oldRange[1], 1) + 6,
            );
        });

        const matchingDrop = overlapping.find((sh) => plan.ledger[sh.hunkId]?.disposition === "drop");
        const matchingRewrite = overlapping.find(
            (sh) => plan.ledger[sh.hunkId]?.disposition === "rewrite",
        );
        const fileHasAnyRewrite = candidates.find(
            (sh) => plan.ledger[sh.hunkId]?.disposition === "rewrite",
        );

        if (matchingDrop) {
            accountedDrops.push({
                spikeHunkId: matchingDrop.hunkId,
                path: resHunk.path,
                reason: plan.ledger[matchingDrop.hunkId].reason,
            });
        } else if (matchingRewrite || fileHasAnyRewrite) {
            const rw = matchingRewrite || fileHasAnyRewrite;
            accountedRewrites.push({
                spikeHunkId: rw.hunkId,
                path: resHunk.path,
                reason: plan.ledger[rw.hunkId].reason,
                verificationRequired: plan.ledger[rw.hunkId].verification,
            });
        } else {
            unaccountedDrift.push({
                path: resHunk.path,
                spikeRange: resHunk.oldRange,
                stackTopRange: resHunk.newRange,
                nearbySpikeHunks: overlapping.map((sh) => sh.hunkId),
                preview: resHunk.preview,
            });
        }
    }

    return {
        ok: unaccountedDrift.length === 0,
        mode: "stack-top",
        spikeSha: inventory.spikeSha,
        stackTopSha: headSha,
        accountedDrops,
        accountedRewrites,
        netNewFiles,
        unaccountedDrift,
        note:
            accountedRewrites.length > 0
                ? "Rewritten spike regions differ from the prototype by design; confirm their behavioral tests and code-review verdicts before closing the spike PR."
                : "All non-dropped spike hunks match stack-top with zero unaccounted drift.",
    };
}

export async function getCarveStatus({ cwd = process.cwd(), slug } = {}) {
    const { root } = await resolveStoreRoot(cwd);
    const ws = await getWorkstream({ cwd, slug });
    if (!ws) return null;
    const wsDir = join(root, "workstreams", ws.slug);
    const inventory = readJsonOrNull(join(wsDir, "carve-inventory.json"));
    const plan = readJsonOrNull(join(wsDir, "carve-plan.json"));
    if (!inventory) {
        return { workstream: ws.slug, hasInventory: false, hasPlan: false };
    }
    const counts = { slice: 0, rewrite: 0, drop: 0, splitHunks: 0 };
    if (plan?.ledger) {
        for (const entry of Object.values(plan.ledger)) {
            if (entry.disposition in counts) counts[entry.disposition]++;
            if (Array.isArray(entry.slices) && entry.slices.length > 1) counts.splitHunks++;
        }
    }
    return {
        workstream: ws.slug,
        hasInventory: true,
        hasPlan: Boolean(plan),
        baseSha: inventory.baseSha,
        spikeSha: inventory.spikeSha,
        snapshotRef: inventory.snapshotRef,
        fileCount: inventory.files.length,
        hunkCount: inventory.hunks.length,
        counts,
        slices: plan?.slices || [],
    };
}
