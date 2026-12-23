// Extension: keel (Dormant / Request-Driven via extension.json)
// Stays dormant (0 background processes) until any declared command, tool, or canvas is invoked.

import { CanvasError, createCanvas, joinSession } from "@microsoft/copilot-sdk/extension";

import manifest from "./extension.json" with { type: "json" };
import { bindKeelCanvases } from "./lib/canvases.mjs";
import { humanMessages } from "./lib/request.mjs";
import { runWorkflowCommand } from "./lib/workflow-commands.mjs";
import { createKeelTools } from "./lib/tools.mjs";

let session;
const workflow = (name) => (ctx) => runWorkflowCommand(session, name, ctx.args);
const commandHandlers = {
    "keel-resume": workflow("resume"),
    "keel-status": workflow("status"),
    "keel-grill": workflow("grill"),
    "keel-help": workflow("help"),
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
