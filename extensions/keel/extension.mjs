// Extension: keel (Dormant / Request-Driven via extension.json)
// Stays dormant (0 background processes) until any declared command, tool, or canvas is invoked.

import { CanvasError, createCanvas, joinSession } from "@microsoft/copilot-sdk/extension";

import manifest from "./extension.json" with { type: "json" };
import { bindKeelCanvases } from "./lib/canvases.mjs";
import { humanMessages } from "./lib/request.mjs";
import { runWorkflowCommand } from "./lib/workflow-commands.mjs";
import {
    createKeelTools,
    dispatchCarveTool,
    dispatchWorkstreamTool,
    dispatchWorktreeTool,
    runAdviseCommand,
    runTeachCommand,
} from "./lib/tools.mjs";

async function handleWorkitemCommand(session, ctx) {
    const raw = (ctx.args || "").trim();
    const [sub, ...rest] = raw.split(/\s+/).filter(Boolean);
    const tail = rest.join(" ").trim();

    try {
        if (!sub || sub === "status") {
            await session.log(
                await dispatchWorkstreamTool({ action: "status", slug: tail || undefined }),
            );
            return;
        }
        if (sub === "list") {
            await session.log(await dispatchWorkstreamTool({ action: "list" }));
            return;
        }
        if (["frontier", "reconcile", "audit", "resume"].includes(sub)) {
            await session.log(
                await dispatchWorkstreamTool({ action: sub, slug: tail || undefined, format: "text" }),
            );
            return;
        }
        if (sub === "use" || sub === "switch") {
            if (!tail) {
                await session.log("keel: usage - /workitem use <slug>");
                return;
            }
            await session.log(await dispatchWorkstreamTool({ action: "switch", slug: tail }));
            return;
        }
        if (sub === "open") {
            if (!tail) {
                await session.log("keel: usage - /workitem open <issue-or-AB#id-or-title>");
                return;
            }
            await session.log(
                await dispatchWorkstreamTool({ action: "open", ref: tail, title: tail }),
            );
            return;
        }
        if (sub === "packet") {
            const [targetOrSlice, ...more] = rest;
            const validTargets = ["overview", "spike", "slice", "ticket", "teach"];
            const packetTarget = validTargets.includes(targetOrSlice)
                ? targetOrSlice
                : targetOrSlice
                  ? "ticket"
                  : "overview";
            const remainder = validTargets.includes(targetOrSlice) ? more : rest;
            const sliceId = packetTarget === "teach" ? undefined : remainder[0];
            const question =
                packetTarget === "teach" ? remainder.join(" ").trim() || undefined : undefined;
            await session.log(
                await dispatchWorkstreamTool({ action: "packet", packetTarget, sliceId, question }),
            );
            return;
        }
        if (sub === "init-ado" || sub === "init-docs") {
            const trackerMode = sub === "init-ado" ? "azdo" : tail || "auto";
            await session.log(
                await dispatchWorkstreamTool({ action: "init_tracker_docs", trackerMode }),
            );
            return;
        }
        if (sub === "doctor") {
            await session.log(await dispatchWorkstreamTool({ action: "doctor" }));
            return;
        }
        await session.log(
            "keel: usage - /workitem [status | list | open <ref> | use <slug> | frontier | reconcile [slug] | packet [teach|ticket <id>|spike] | init-ado | doctor]",
        );
    } catch (err) {
        await session.log(`keel error: ${err.message}`);
    }
}

async function handleWtCommand(session, ctx) {
    const raw = (ctx.args || "").trim();
    const [sub, ...rest] = raw.split(/\s+/).filter(Boolean);

    try {
        if (!sub || sub === "list") {
            await session.log(await dispatchWorktreeTool({ action: "list" }));
            return;
        }
        if (sub === "audit") {
            await session.log(await dispatchWorktreeTool({ action: "audit" }));
            return;
        }
        if (sub === "ensure" || sub === "new") {
            const [slug, baseRef, branch] = rest;
            if (!slug) {
                await session.log("keel: usage - /wt ensure <slug> [baseRef] [branch]");
                return;
            }
            await session.log(
                await dispatchWorktreeTool({ action: "ensure", slug, baseRef, branch }),
            );
            return;
        }
        if (sub === "clean" || sub === "rm" || sub === "remove") {
            const force = rest.includes("--force");
            const slug = rest.find((token) => token !== "--force");
            if (!slug) {
                await session.log("keel: usage - /wt rm <slug> [--force]");
                return;
            }
            await session.log(await dispatchWorktreeTool({ action: "remove", slug, force }));
            return;
        }
        await session.log(
            "keel: usage - /wt [list | audit | ensure <slug> [baseRef] [branch] | rm <slug> [--force]]",
        );
    } catch (err) {
        await session.log(`keel wt error: ${err.message}`);
    }
}

async function handleAdviseCommand(session, ctx) {
    try {
        await runAdviseCommand(session, ctx.args);
    } catch (err) {
        await session.log(`keel advise error: ${err.message}`, { level: "error" });
    }
}

async function handleCarveStatusCommand(session, ctx) {
    const slug = (ctx.args || "").trim() || undefined;
    try {
        await session.log(await dispatchCarveTool({ action: "status", slug }));
    } catch (err) {
        await session.log(`keel carve error: ${err.message}`);
    }
}

async function handleTeachCommand(session, ctx) {
    try {
        await runTeachCommand(session, ctx.args);
    } catch (err) {
        await session.log(`keel teach error: ${err.message}`, { level: "error" });
    }
}

let session;
const workflow = (name) => (ctx) => runWorkflowCommand(session, name, ctx.args);
const commandHandlers = {
    "keel-help": workflow("help"),
    "keel-setup": workflow("setup"),
    "keel-grill": workflow("grill"),
    "keel-carve": workflow("carve"),
    "keel-resume": workflow("resume"),
    "keel-workstream": (ctx) => handleWorkitemCommand(session, ctx),
    "keel-wt": (ctx) => handleWtCommand(session, ctx),
    "keel-advice": (ctx) => handleAdviseCommand(session, ctx),
    "keel-carve-status": (ctx) => handleCarveStatusCommand(session, ctx),
    workitem: (ctx) => handleWorkitemCommand(session, ctx),
    wt: (ctx) => handleWtCommand(session, ctx),
    advise: (ctx) => handleAdviseCommand(session, ctx),
    advice: (ctx) => handleAdviseCommand(session, ctx),
    "carve-status": (ctx) => handleCarveStatusCommand(session, ctx),
    "keel-teach": (ctx) => handleTeachCommand(session, ctx),
};

session = await joinSession({
    interaction: {
        commands: manifest.commands.map((cmd) => ({
            ...cmd,
            handler: commandHandlers[cmd.name],
        })),
    },
    tools: {
        definitions: createKeelTools(() => process.cwd(), {
            userMessages: async () => humanMessages(await session.getEvents()),
        }),
    },
    canvases: {
        definitions: bindKeelCanvases(manifest.canvases, { createCanvas, CanvasError }),
    },
});
