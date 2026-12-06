// Extension: keel (Dormant / Request-Driven via extension.json)
// Stays dormant (0 background processes) until any declared command, tool, or canvas is invoked.

import { CanvasError, createCanvas, joinSession } from "@microsoft/copilot-sdk/extension";

import manifest from "./extension.json" with { type: "json" };
import { bindKeelCanvases } from "./lib/canvases.mjs";
import {
    createKeelTools,
    dispatchAdviseTool,
    dispatchCarveTool,
    dispatchWorkstreamTool,
    dispatchWorktreeTool,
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
        if (sub === "frontier") {
            await session.log(
                await dispatchWorkstreamTool({ action: "frontier", slug: tail || undefined }),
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
            const [targetOrSlice, maybeSlice] = rest;
            const validTargets = ["overview", "spike", "slice", "ticket", "teach"];
            const packetTarget = validTargets.includes(targetOrSlice)
                ? targetOrSlice
                : targetOrSlice
                  ? "ticket"
                  : "overview";
            const sliceId = validTargets.includes(targetOrSlice) ? maybeSlice : targetOrSlice;
            await session.log(
                await dispatchWorkstreamTool({ action: "packet", packetTarget, sliceId }),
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
            "keel: usage - /workitem [status | list | open <ref> | use <slug> | frontier | packet [teach|ticket <id>|spike] | init-ado | doctor]",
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
    const description = (ctx.args || "").trim();
    if (!description) {
        await session.log("keel: usage - /advise <feature, spec, or ticket summary>");
        return;
    }
    try {
        await session.log(await dispatchAdviseTool({ description, format: "text" }));
    } catch (err) {
        await session.log(`keel advise error: ${err.message}`);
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

let session;
const commandHandlers = {
    workitem: (ctx) => handleWorkitemCommand(session, ctx),
    wt: (ctx) => handleWtCommand(session, ctx),
    advise: (ctx) => handleAdviseCommand(session, ctx),
    "carve-status": (ctx) => handleCarveStatusCommand(session, ctx),
};

session = await joinSession({
    interaction: {
        commands: manifest.commands.map((cmd) => ({
            ...cmd,
            handler: commandHandlers[cmd.name],
        })),
    },
    tools: {
        definitions: createKeelTools(() => process.cwd()),
    },
    canvases: {
        definitions: bindKeelCanvases(manifest.canvases, { createCanvas, CanvasError }),
    },
});
