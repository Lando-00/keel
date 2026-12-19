import { posix } from "node:path";
import { isValidGitOid, runCommand } from "./command.mjs";

const wildcard = Symbol("wildcard");

function compilePath(path, kind) {
    const gitPath = kind === "git";
    if (typeof path !== "string" || !path || path.includes("\0") || (!gitPath && !path.trim())) {
        throw new Error(`Invalid fence path '${path}'.`);
    }
    let normalized = gitPath && process.platform !== "win32" ? path : path.replaceAll("\\", "/");
    if (process.platform === "win32") normalized = normalized.toLowerCase();
    const segments = normalized.split("/").filter((part) => part !== ".");
    if (!segments.length || segments.includes("") || segments.includes("..") || /^[a-z]:/i.test(segments[0])) {
        throw new Error(`Invalid repository-relative path '${path}'.`);
    }
    if (kind !== "glob") return segments.map((part) => [...part]);
    if (/^!|[?{}\[\]]|[!@+*]\(/.test(segments.join("/"))) {
        throw new Error(`Unsupported fence pattern '${path}'.`);
    }
    return segments.map((part) => {
        if (part === "**") return wildcard;
        if (part.includes("**")) throw new Error(`Unsupported fence pattern '${path}'.`);
        return [...part].map((char) => char === "*" ? wildcard : char);
    });
}

function compileFence({ files = [], ownedGlobs = [], sliceId }) {
    if (!Array.isArray(files) || !Array.isArray(ownedGlobs) || (!files.length && !ownedGlobs.length)) {
        throw new Error(`Slice '${sliceId}' requires a nonempty file fence.`);
    }
    return [
        ...files.map((path) => ({ path, parts: compilePath(path, "file") })),
        ...ownedGlobs.map((path) => ({ path, parts: compilePath(path, "glob") })),
    ];
}

function intersect(left, right, compatible) {
    const pending = [[0, 0, false]];
    const seen = new Set();
    while (pending.length) {
        const [i, j, consumed] = pending.pop();
        const key = `${i}:${j}:${consumed}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (i === left.length && j === right.length && consumed) return true;

        const a = left[i];
        const b = right[j];
        if (a === wildcard) pending.push([i + 1, j, consumed]);
        if (b === wildcard) pending.push([i, j + 1, consumed]);
        if (a === undefined || b === undefined) continue;
        if (a === wildcard || b === wildcard || compatible(a, b)) {
            pending.push([a === wildcard ? i : i + 1, b === wildcard ? j : j + 1, true]);
        }
    }
    return false;
}

function overlaps(left, right) {
    return intersect(left, right, (a, b) => intersect(a, b, (x, y) => x === y));
}

export function overlapsReservedFiles(slice, reserved) {
    if (!reserved.length) return false;
    const fence = compileFence(slice);
    return reserved.some(other => compileFence(other).some(right =>
        fence.some(left => overlaps(left.parts, right.parts))));
}

export function validateParallelFileFencing(slices) {
    const byId = new Map(slices.map((slice) => [slice.sliceId, slice]));
    const fences = slices.map(compileFence);
    const dependencies = slices.map((slice) => {
        const ids = new Set(slice.dependsOn);
        for (const id of ids) {
            for (const parent of byId.get(id)?.dependsOn ?? []) ids.add(parent);
        }
        return ids;
    });
    for (const [i, a] of slices.entries()) {
        for (let j = i + 1; j < slices.length; j++) {
            const b = slices[j];
            if (dependencies[i].has(b.sliceId) || dependencies[j].has(a.sliceId)) continue;
            for (const left of fences[i]) {
                const right = fences[j].find((entry) => overlaps(left.parts, entry.parts));
                if (right) {
                    throw new Error(
                        `Parallel slices '${a.sliceId}' and '${b.sliceId}' both claim overlapping paths ` +
                        `('${left.path}' and '${right.path}'). Add a dependsOn edge or narrow their fences.`,
                    );
                }
            }
        }
    }
}

export function pathsOutsideFence(slice, paths) {
    const fence = compileFence(slice);
    return paths.filter((path) => {
        const literal = compilePath(path, "git");
        return !fence.some(({ parts }) => overlaps(parts, literal));
    });
}

export function exactPaths(paths) {
    if (!Array.isArray(paths)) throw new Error("Expected an array of exact file paths.");
    const unique = new Map();
    for (const path of paths) {
        const key = compilePath(path, "file").map(part => part.join("")).join("/");
        const normalized = path.replaceAll("\\", "/").split("/").filter(part => part !== ".").join("/");
        if (/[*?{}\[\]:\x00-\x1f]|[. ](?:\/|$)|(?:^|\/)\.git(?:\/|$)/i.test(normalized) ||
            /(?:^|\/)(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|\/|$)/i.test(normalized)) {
            throw new Error(`Expected an exact repository file path, not '${path}'.`);
        }
        unique.set(key, normalized);
    }
    return [...unique.values()];
}

export function validateDispatchPolicy(slice) {
    for (const key of ["noPush", "newProject"]) {
        if (slice[key] !== undefined && typeof slice[key] !== "boolean") throw new Error(`Invalid ${key}.`);
    }
    if (slice.requiredInputs !== undefined) slice.requiredInputs = exactPaths(slice.requiredInputs);
    for (const key of ["amendmentGlobs", "protectedGlobs"]) {
        if (slice[key] === undefined) continue;
        if (!Array.isArray(slice[key])) throw new Error(`Invalid ${key}.`);
        for (const pattern of slice[key]) compilePath(pattern, "glob");
    }
}

export function ownershipDelta(slices, slice, record, files, {
    widen = false, coordinator, reason, expectedRevision, protectedGlobs = [],
} = {}) {
    const requested = exactPaths(files);
    if (!requested.length) throw new Error("Ownership requires at least one file.");
    if (widen !== false) {
        if (widen !== true || coordinator !== true || typeof reason !== "string" || !reason.trim()) {
            throw new Error("Widening requires a coordinator and an in-goal reason.");
        }
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision !== record.revision) {
            throw new Error("Missing or stale expectedRevision.");
        }
    }
    const added = pathsOutsideFence(slice, requested);
    if (!added.length) return [];
    for (const exclusions of [slice.protectedGlobs, protectedGlobs]) {
        if (exclusions === undefined) continue;
        if (!Array.isArray(exclusions)) throw new Error("Invalid protectedGlobs.");
        if (exclusions.length && pathsOutsideFence({ ownedGlobs: exclusions }, added).length !== added.length) {
            throw new Error("Cannot amend protected paths.");
        }
    }
    const prior = (record.ownershipAmendments ?? []).flatMap(entry => entry.files);
    const scope = slice.amendmentGlobs ?? [
        ...(slice.files ?? []).filter(path => !prior.includes(path)).map(path =>
            posix.join(posix.dirname(path.replaceAll("\\", "/")), "*")),
        "test/**", "tests/**",
    ];
    if (!widen && (!scope.length || pathsOutsideFence({ ownedGlobs: scope }, added).length)) {
        throw new Error("Outside agreed amendment scope. Escalate to coordinator.");
    }
    for (const other of slices) {
        if (other !== slice && pathsOutsideFence(other, added).length !== added.length) {
            throw new Error(`Ownership conflict with '${other.sliceId}'. Escalate to coordinator.`);
        }
    }
    return added;
}

async function gitOutput(cwd, ...args) {
    const result = await runCommand("git", args, { cwd });
    if (!result.ok) throw new Error(`git ${args[0]} failed: ${result.error || result.stderr}`);
    if (result.stdoutTruncated || result.stderrTruncated) throw new Error(`Truncated git ${args[0]} output.`);
    if (result.stdout.includes("\uFFFD") || (result.stdout && !result.stdout.endsWith("\0"))) {
        throw new Error(`Invalid git ${args[0]} path output.`);
    }
    return result.stdout;
}

export async function auditFence({ cwd, slice, baseSha, headSha }) {
    for (const oid of [baseSha, headSha]) {
        if (!isValidGitOid(oid) || oid !== oid.trim()) throw new Error(`Invalid Git OID '${oid}'.`);
    }
    if (await gitOutput(cwd, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none")) {
        throw new Error("Fence audit requires a clean worker tree.");
    }
    const diff = await gitOutput(cwd, "diff", "--name-only", "-z", "--no-renames", `${baseSha}...${headSha}`, "--");
    const paths = diff ? diff.slice(0, -1).split("\0") : [];
    return { paths, outside: pathsOutsideFence(slice, paths) };
}
