// Some results need judgement: a deployed service, a screen, the quality of an answer. An agent tests those and
// hands in evidence. Keel checks that the evidence exists and matches the code. It cannot check the judgement.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { missingChecks, plannedChecks, showCommand } from "./checks.mjs";
import { isValidSlug } from "./command.mjs";
import { redact } from "./request.mjs";

const MAX_EVIDENCE = 20 * 1024 * 1024;
const RESULTS = ["pass", "fail", "unclear"];
const hash = data => createHash("sha256").update(data).digest("hex");
const text = value => typeof value === "string" && value.trim() !== "";

export function normalizeTests(raw, sliceId) {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw new Error(`'prove' on '${sliceId}' must be a list.`);
    const seen = new Set();
    return raw.map(item => {
        const { id, what, by = "agent", deployed = false } = item ?? {};
        if (!isValidSlug(id) || seen.has(id)) throw new Error(`Each 'prove' item on '${sliceId}' needs its own short id, for example "search-works".`);
        if (!text(what)) throw new Error(`Say what '${id}' must prove.`);
        if (!["agent", "independent"].includes(by)) throw new Error(`'${id}' can be proven by "agent" or "independent". List commands in verificationCmds.`);
        if (typeof deployed !== "boolean") throw new Error(`'deployed' on '${id}' must be true or false.`);
        seen.add(id);
        return { id, what: what.trim(), by, ...(deployed ? { deployed } : {}) };
    });
}

// A result answers the question that was asked. If the question changed, it is not an answer any more.
const newest = (record, item, digest) => record?.tests?.findLast(test => test.id === item.id && test.what === item.what && test.digest === digest);

const kept = (storeDir, last) => [last.receipt, ...last.evidence].every(item => {
    if (item.url) return true;
    try { return hash(readFileSync(join(storeDir, item.path))) === item.sha256; } catch { return false; }
});

/** Required tests with no passing result on this exact source. The newest result counts. Pass storeDir to check the evidence too, and headSha to match deployed tests to a commit. */
export function missingTests(slice, record, digest, { storeDir, headSha } = {}) {
    return (slice.prove ?? []).map(item => ({ ...item, last: newest(record, item, digest) }))
        .map(item => ({ ...item, lost: Boolean(storeDir && item.last && !kept(storeDir, item.last)),
            moved: Boolean(headSha && item.deployed && item.last?.deployed && item.last.headSha !== headSha) }))
        .filter(({ last, by, deployed, lost, moved }) => lost || moved || last?.result !== "pass" || (by === "independent" && last.by !== "independent") || (deployed && !last.deployed));
}

export function passedTests(slice, record, digest) {
    const missing = new Set(missingTests(slice, record, digest).map(item => item.id));
    return (slice.prove ?? []).filter(item => !missing.has(item.id)).map(item => ({ ...item, last: newest(record, item, digest) }));
}

const why = ({ last, lost, moved }) => moved && last.result === "pass" ? "the tested build is not this commit" : lost ? "its evidence is missing or changed" : !last ? "not tested on the current files" : last.result === "fail" ? `failed: ${last.actual}`
    : last.result === "unclear" ? `could not tell: ${last.actual}` : "needs a different kind of test";

export const describeMissing = item => `${item.id} (${item.what}): ${why(item)}`;

/** Everything the plan still needs for this source. Agent tests stay required even when commands are only reported. */
export function unproven({ storeDir, slice, record, digest, headSha, commands = true }) {
    return [...(commands ? missingChecks(slice, record.runs, digest).map(showCommand) : []),
        ...missingTests(slice, record, digest, { storeDir, headSha }).map(describeMissing)];
}

/** Links to every job saved for a started test, oldest first. */
export const savedJobs = started => [...started?.earlier ?? [], ...(started?.run ? [started.run] : [])];
export const withJobs = jobs => ({ ...(jobs.length ? { run: jobs.at(-1) } : {}), ...(jobs.length > 1 ? { earlier: jobs.slice(0, -1) } : {}) });

/** A started test still stands only for the same code and the same question. */
export function stillOpen(started, item, { digest, headSha }) {
    return Boolean(started && item) && started.digest === digest && started.what === item.what && started.by === item.by &&
        Boolean(started.deployed) === Boolean(item.deployed) && (!item.deployed || started.headSha === headSha);
}

/** What a new plan no longer asks of a ticket that has already started. */
export function relaxations(before, after) {
    if (!after) return { tests: ["the whole ticket"], commands: [] };
    const next = new Map((after.prove ?? []).map(item => [item.id, item]));
    const tests = (before.prove ?? []).flatMap(item => {
        const now = next.get(item.id);
        if (!now) return [`${item.id} (${item.what})`];
        if (item.by === "independent" && now.by !== "independent") return [`${item.id}: no longer independent`];
        if (item.deployed && !now.deployed) return [`${item.id}: no longer on the deployed build`];
        return now.what === item.what ? [] : [`${item.id}: was "${item.what}"`];
    });
    const kept = new Set(plannedChecks(after).map(argv => JSON.stringify(argv)));
    return { tests, commands: plannedChecks(before).filter(argv => !kept.has(JSON.stringify(argv))).map(showCommand) };
}

function readEvidence(value, cwd) {
    if (/^https?:/i.test(value)) {
        if (!URL.canParse(value) || !new URL(value).hostname) throw new Error(`Evidence '${value}' is not a complete link.`);
        return { url: redact(value) };
    }
    const path = resolve(cwd, value);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile() || !stat.size) throw new Error(`Evidence '${value}' is not a file with content. Pass a file or a link.`);
    if (stat.size > MAX_EVIDENCE) throw new Error(`Evidence '${value}' is over 20 MB. Save the part that shows the result, or pass a link.`);
    let data = readFileSync(path);
    const words = data.toString("utf8");
    if (!data.includes(0) && !words.includes("\uFFFD")) data = Buffer.from(redact(words));
    return { name: basename(path).replace(/[^\w.-]+/g, "_").slice(-60), data };
}

/** Checks a report before it is stored. A pass needs more than a fail, because a fail costs nobody anything. */
export function checkReport({ item, started, digest, headSha, report, cwd }) {
    const { result, how, expected, actual, where, build, tester, evidence = [] } = report;
    const run = text(report.run) ? redact(report.run) : null;
    if (!RESULTS.includes(result)) throw new Error("Add --result pass, fail or unclear. Use unclear when you could not tell.");
    if (!started || started.what !== item.what || started.by !== item.by || Boolean(started.deployed) !== Boolean(item.deployed)) throw new Error(`Start with: test ${item.id}. It pins the code you are about to test.`);
    if (started.digest !== digest) throw new Error(`The ticket's files changed after this test started, so the result describes older code. Run test ${item.id} and try again.`);
    if (item.deployed && started.headSha !== headSha) throw new Error(`This ticket has a new commit since the test started. Deploy it, run test ${item.id} and test again.`);
    const jobs = savedJobs(started);
    if (run && !jobs.includes(run)) throw new Error(`Job ${run} was not saved for the current code, so its result may describe older code. Saved: ${jobs.join(", ") || "none"}.`);
    if (!run && started.earlier?.length) throw new Error(`More than one job was saved for this test. Add --run with the one this result came from: ${jobs.join(", ")}.`);
    const needed = result === "pass" ? { how, expected, actual } : { how, actual };
    const missing = Object.entries(needed).filter(([, value]) => !text(value)).map(([key]) => `--${key}`);
    if (item.by === "independent" && !text(tester)) missing.push("--tester");
    if (result === "pass" && !evidence.length) missing.push("--evidence");
    if (missing.length) throw new Error(`Add ${missing.join(", ")}.`);
    if (item.deployed && result === "pass") {
        if (!/^[0-9a-f]{7,64}$/i.test(build ?? "")) throw new Error("Add --build with the commit the running service reports. If it cannot report one, the result is unclear.");
        if (!started.headSha.startsWith(build.toLowerCase())) {
            throw new Error(`The running service is build ${build}, but this ticket is at ${started.headSha.slice(0, 7)}. Deploy this commit and test again.`);
        }
    }
    const clean = value => text(value) ? redact(value.trim()).slice(0, 4000) : null;
    return {
        entry: { id: item.id, what: item.what, by: item.by, result, digest, headSha: started.headSha, startedAt: started.at, ...(run ? { run } : {}),
            how: clean(how), expected: clean(expected), actual: clean(actual), where: clean(where) ?? "this checkout",
            ...(text(build) ? { build: clean(build) } : {}), ...(item.deployed ? { deployed: true } : {}), ...(text(tester) ? { tester: clean(tester) } : {}) },
        files: evidence.map(value => readEvidence(value, cwd)),
    };
}

export { hash as hashEvidence };