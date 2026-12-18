#!/usr/bin/env node
// Headless CLI adapter over extensions/keel/lib/tools.mjs for subagents,
// non-SDK scripts, and automated verification.

import { parseArgs } from "node:util";
import { loadedAdapter } from "../extensions/keel/lib/provenance.mjs";

import {
    dispatchAdviseTool,
    dispatchCarveTool,
    dispatchWorkstreamTool,
    dispatchWorktreeTool,
} from "../extensions/keel/lib/tools.mjs";

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
        cwd: { type: "string" },
        json: { type: "string" },
        action: { type: "string", multiple: true },
        slug: { type: "string" },
        ref: { type: "string" },
        title: { type: "string" },
        branch: { type: "string" },
        base: { type: "string" },
        spike: { type: "string" },
        slice: { type: "string" },
        mode: { type: "string" },
        "launch-mode": { type: "string" },
        head: { type: "string" },
        force: { type: "boolean", default: false },
    },
});

const domain = positionals[0] || "doctor";
const cwd = values.cwd || process.cwd();
const payload = values.json ? JSON.parse(values.json) : {};

if (values.slug) payload.slug = values.slug;
if (values.ref) payload.ref = values.ref;
if (values.title) payload.title = values.title;
if (values.branch) payload.branch = values.branch;
if (values.base) payload.baseRef = values.base;
if (values.spike) payload.spikeRef = values.spike;
if (values.slice) payload.sliceId = values.slice;
if (values.mode) payload.mode = values.mode;
if (values["launch-mode"] !== undefined) payload.launchMode = values["launch-mode"];
if (values.head) payload.headRef = values.head;
if (values.force) payload.force = true;

try {
    let output;
    const workitem = domain === "workstream" || domain === "workitem";
    const actions = new Set(values.action);
    if (payload.action !== undefined) actions.add(payload.action);
    if (workitem && positionals[1]) actions.add(positionals[1]);
    if (actions.size > 1) throw new Error("Conflicting actions in arguments or JSON.");
    if (actions.size) payload.action = [...actions][0];
    if (workitem && positionals[2]) {
        if (positionals.length > 3 || (payload.slug && payload.slug !== positionals[2])) {
            throw new Error("Expected workitem <action> [slug] with one workstream slug.");
        }
        payload.slug = positionals[2];
    }
    if (domain === "doctor") {
        output = await dispatchWorkstreamTool({ action: "doctor" }, cwd);
    } else if (workitem) {
        output = await dispatchWorkstreamTool(payload, cwd, loadedAdapter("cli", dispatchWorkstreamTool));
    } else if (domain === "worktree" || domain === "wt") {
        output = await dispatchWorktreeTool(payload, cwd);
    } else if (domain === "advise") {
        const cliDescription = positionals.slice(1).join(" ").trim();
        output = await dispatchAdviseTool(
            {
                format: "text",
                ...payload,
                description: cliDescription || payload.description || undefined,
            },
            cwd,
        );
    } else if (domain === "carve") {
        output = await dispatchCarveTool(payload, cwd);
    } else {
        throw new Error(
            `Unknown command '${domain}'. Expected: doctor | workstream | worktree | advise | carve.`,
        );
    }
    process.stdout.write(`${output}\n`);
} catch (err) {
    process.stderr.write(`keel-cli error: ${err.message}\n`);
    process.exitCode = 1;
}
