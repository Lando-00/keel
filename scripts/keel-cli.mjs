#!/usr/bin/env node
// Command line for workers, scripts and automated checks.

import { parseArgs } from "node:util";
import { checkWork, describeCheck, finishWork, ownFiles, proveWork, startTest, verifyTogether } from "../extensions/keel/lib/flow.mjs";
import { loadedAdapter } from "../extensions/keel/lib/provenance.mjs";
import {
    dispatchAdviseTool, dispatchCarveTool, dispatchWorkstreamTool, dispatchWorktreeTool,
} from "../extensions/keel/lib/tools.mjs";

const USAGE = `Keel commands
  begin [workstream] [--slice <ticket>] [--host]   Reserve the next ticket and prepare its checkout
  start <attempt> [--session <id>]                 Link the checkout you are in to a ticket
  check -- <command>                               Run a check here and record the result
  test <item> [--run <link or ID>]                 Get instructions for something an agent must test, or save a job it started
  prove <item> --result pass|fail|unclear --how <text> --actual <text> [--expected] [--evidence <file or link>]
  own <file>... --reason <text>                    Add files to the ticket in this checkout
  done --summary <text> --review <text> [-- <command>]   Finish the ticket in this checkout
  verify [workstream]                              Run every ticket's checks on the combined work in this checkout
  workitem <action> [workstream] [--json <object>]  Any other workstream action
  worktree | carve | advise | doctor`;

const options = {
    cwd: { type: "string" }, json: { type: "string" }, action: { type: "string", multiple: true },
    slug: { type: "string" }, ref: { type: "string" }, title: { type: "string" }, branch: { type: "string" },
    base: { type: "string" }, spike: { type: "string" }, slice: { type: "string" }, mode: { type: "string" },
    "launch-mode": { type: "string" }, head: { type: "string" }, force: { type: "boolean", default: false },
    host: { type: "boolean", default: false }, attempt: { type: "string" }, revision: { type: "string" },
    session: { type: "string" }, summary: { type: "string" }, review: { type: "string" }, limits: { type: "string" }, reason: { type: "string" },
    result: { type: "string" }, how: { type: "string" }, expected: { type: "string" }, actual: { type: "string" }, where: { type: "string" },
    build: { type: "string" }, run: { type: "string" }, tester: { type: "string" }, evidence: { type: "string", multiple: true },
    timeout: { type: "string" }, help: { type: "boolean", short: "h", default: false },
};

function readArguments() {
    const raw = process.argv.slice(2);
    const split = raw.indexOf("--");
    const command = split < 0 ? undefined : raw.slice(split + 1);
    let parsed;
    try {
        parsed = parseArgs({ args: split < 0 ? raw : raw.slice(0, split), allowPositionals: true, options });
    } catch (error) {
        const flag = /'(-[^' ]+)/.exec(error.message)?.[1];
        throw new Error(flag ? `Unknown or incomplete option '${flag}'. Pass other fields with --json '{"field":"value"}'.` : error.message);
    }
    let payload = {};
    if (parsed.values.json) {
        try {
            payload = JSON.parse(parsed.values.json);
        } catch (error) {
            throw new Error(`--json is not valid JSON (${error.message}). Example: --json '{"sliceId":"login"}'`);
        }
    }
    return { ...parsed, payload, command };
}

async function main() {
    const { values, positionals, payload, command } = readArguments();
    const cwd = values.cwd || process.cwd();
    const domain = positionals[0] || (values.help ? "help" : "doctor");
    const timeoutMs = values.timeout ? Number(values.timeout) * 1000 : undefined;
    if (timeoutMs !== undefined && !(timeoutMs > 0)) throw new Error("--timeout expects seconds, for example --timeout 600.");
    if (values.help || domain === "help") return USAGE;

    if (domain === "check") {
        const check = await checkWork({ cwd, argv: command, timeoutMs });
        if (!check.passed) process.exitCode = 1;
        return describeCheck(check);
    }
    if (domain === "verify") {
        const result = await verifyTogether({ cwd, slug: positionals[1], timeoutMs });
        if (!result.passed) process.exitCode = 1;
        return result.message;
    }
    if (domain === "test") return startTest({ cwd, testId: positionals[1], run: values.run });
    if (domain === "prove") {
        const { result, how, expected, actual, where, build, tester, evidence } = values;
        return (await proveWork({ cwd, testId: positionals[1], result, how, expected, actual, where, build, tester, evidence })).message;
    }
    if (domain === "own") {
        const files = [...positionals.slice(1), ...(command ?? [])];
        await ownFiles({ cwd, files, reason: values.reason });
        return `This ticket now also owns: ${files.join(", ")}`;
    }
    if (domain === "done") {
        const result = await finishWork({ cwd, summary: values.summary, review: values.review, limits: values.limits, argv: command, timeoutMs });
        if (!result.finished) process.exitCode = 1;
        return result.message;
    }

    const fields = { slug: "slug", ref: "ref", title: "title", branch: "branch", spike: "spikeRef", slice: "sliceId",
        mode: "mode", "launch-mode": "launchMode", head: "headRef", attempt: "attemptId", session: "sessionId" };
    for (const [flag, field] of Object.entries(fields)) if (values[flag] !== undefined) payload[field] = values[flag];
    if (values.revision !== undefined) payload.expectedRevision = Number(values.revision);
    if (values.force) payload.force = true;
    const adapter = loadedAdapter("cli", dispatchWorkstreamTool);

    if (domain === "begin") {
        if (positionals[1]) payload.slug = positionals[1];
        return dispatchWorkstreamTool({ ...payload, action: "begin", ...(values.host ? { checkout: "host" } : {}) }, cwd, adapter);
    }
    if (domain === "start") {
        return dispatchWorkstreamTool({ ...payload, action: "start", attemptId: positionals[1] ?? payload.attemptId }, cwd, adapter);
    }
    if (domain === "doctor") return dispatchWorkstreamTool({ action: "doctor" }, cwd);
    if (domain === "workstream" || domain === "workitem") {
        if (values.base) payload.baseBranch = values.base;
        const actions = new Set([...(values.action ?? []), payload.action, positionals[1]].filter(value => value !== undefined));
        if (actions.size > 1) throw new Error("Conflicting actions in arguments or JSON.");
        if (actions.size) payload.action = [...actions][0];
        if (positionals[2]) {
            if (positionals.length > 3 || (payload.slug && payload.slug !== positionals[2])) {
                throw new Error("Expected workitem <action> [slug] with one workstream slug.");
            }
            payload.slug = positionals[2];
        }
        return dispatchWorkstreamTool(payload, cwd, adapter);
    }
    if (values.base) payload.baseRef = values.base;
    if (domain === "worktree" || domain === "wt") return dispatchWorktreeTool(payload, cwd);
    if (domain === "carve") return dispatchCarveTool(payload, cwd);
    if (domain === "advise") {
        return dispatchAdviseTool({ format: "text", ...payload, description: positionals.slice(1).join(" ").trim() || payload.description || undefined }, cwd);
    }
    throw new Error(`Unknown command '${domain}'.\n${USAGE}`);
}

try {
    process.stdout.write(`${await main()}\n`);
} catch (err) {
    process.stderr.write(`keel-cli error: ${err.message}\n`);
    process.exitCode = 1;
}