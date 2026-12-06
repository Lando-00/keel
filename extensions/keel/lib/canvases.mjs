import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { getAtlasNodeById, NODES, SCENARIOS } from "./atlas-data.mjs";
import { CLIENT_JS as ATLAS_JS, renderIndexHtml as renderAtlasHtml, STYLES_CSS as ATLAS_CSS } from "./atlas-renderer.mjs";
import { createDefaultLesson, LEARN_CSS, LEARN_JS, renderLearnHtml } from "./learn-canvas.mjs";

function sanitizeKey(raw, fallback = "default") {
    const val = typeof raw === "string" && raw.trim() ? raw.trim() : fallback;
    return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(val) ? val : fallback;
}

function artifactsBaseDir(sub) {
    const home = process.env.COPILOT_HOME || join(homedir(), ".copilot");
    const dir = join(home, "keel", sub);
    mkdirSync(dir, { recursive: true });
    return dir;
}

function atomicWriteJson(filePath, obj) {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", "utf8");
    renameSync(tmp, filePath);
}

// --- Atlas State ---
const DEFAULT_ATLAS_STATE = {
    atlasId: "default",
    view: "keel-pipeline",
    scenario: "all",
    selectedNodeId: "keel-entry",
    updatedAt: null,
};

export function loadAtlasState(atlasId = "default") {
    const clean = sanitizeKey(atlasId);
    const file = join(artifactsBaseDir("atlas"), `${clean}.json`);
    if (!existsSync(file)) return { ...DEFAULT_ATLAS_STATE, atlasId: clean };
    try {
        return { ...DEFAULT_ATLAS_STATE, ...JSON.parse(readFileSync(file, "utf8")), atlasId: clean };
    } catch {
        return { ...DEFAULT_ATLAS_STATE, atlasId: clean };
    }
}

export function saveAtlasState(atlasId, patch = {}) {
    const clean = sanitizeKey(atlasId);
    const next = {
        ...loadAtlasState(clean),
        ...patch,
        atlasId: clean,
        updatedAt: new Date().toISOString(),
    };
    atomicWriteJson(join(artifactsBaseDir("atlas"), `${clean}.json`), next);
    return next;
}

// --- Learn Lesson State ---
export function loadLearnState(topicId = "default") {
    const clean = sanitizeKey(topicId);
    const file = join(artifactsBaseDir("learn"), `${clean}.json`);
    if (!existsSync(file)) return createDefaultLesson(clean);
    try {
        return { ...createDefaultLesson(clean), ...JSON.parse(readFileSync(file, "utf8")), topicId: clean };
    } catch {
        return createDefaultLesson(clean);
    }
}

export function saveLearnState(topicId, patch = {}) {
    const clean = sanitizeKey(topicId);
    const next = {
        ...loadLearnState(clean),
        ...patch,
        topicId: clean,
        updatedAt: new Date().toISOString(),
    };
    atomicWriteJson(join(artifactsBaseDir("learn"), `${clean}.json`), next);
    return next;
}

// --- Loopback HTTP Servers (keyed by transient instanceId; data keyed by domain ID) ---
const servers = new Map(); // instanceId -> { kind, key, server, url, sseClients: Set }

function broadcast(kind, key, messageObj) {
    const payload = `data: ${JSON.stringify(messageObj)}\n\n`;
    for (const entry of servers.values()) {
        if (entry.kind !== kind || entry.key !== key) continue;
        for (const res of entry.sseClients) {
            try {
                res.write(payload);
            } catch {
                entry.sseClients.delete(res);
            }
        }
    }
}

function readJsonBody(req, maxBytes = 128 * 1024) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        req.on("data", (chunk) => {
            total += chunk.length;
            if (total > maxBytes) {
                reject(new Error("Payload too large"));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            try {
                const text = Buffer.concat(chunks).toString("utf8");
                resolve(text ? JSON.parse(text) : {});
            } catch (err) {
                reject(err);
            }
        });
        req.on("error", reject);
    });
}

async function ensureLoopbackServer(instanceId, kind, domainKey) {
    const existing = servers.get(instanceId);
    if (existing && existing.kind === kind) {
        existing.key = domainKey;
        return existing;
    }
    if (existing) {
        await closeInstanceServer(instanceId);
    }

    const sseClients = new Set();
    const entry = { kind, key: domainKey, server: null, url: "", sseClients };

    const server = createServer(async (req, res) => {
        const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;

        if (req.method === "GET" && pathname === "/") {
            const html =
                entry.kind === "atlas"
                    ? renderAtlasHtml(loadAtlasState(entry.key))
                    : renderLearnHtml(loadLearnState(entry.key));
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
            res.end(html);
            return;
        }

        if (req.method === "GET" && pathname === "/styles.css") {
            res.writeHead(200, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "no-store" });
            res.end(entry.kind === "atlas" ? ATLAS_CSS : LEARN_CSS);
            return;
        }

        if (req.method === "GET" && pathname === "/app.js") {
            res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store" });
            res.end(entry.kind === "atlas" ? ATLAS_JS : LEARN_JS);
            return;
        }

        if (req.method === "GET" && pathname === "/api/state") {
            const data = entry.kind === "atlas" ? loadAtlasState(entry.key) : loadLearnState(entry.key);
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
            res.end(JSON.stringify(data));
            return;
        }

        if (req.method === "POST" && pathname === "/api/state") {
            try {
                const body = await readJsonBody(req);
                if (entry.kind === "atlas") {
                    const patch = {};
                    if (["keel-pipeline", "carve-flow", "pr-strategies", "catalog"].includes(body.view)) {
                        patch.view = body.view;
                    }
                    if (typeof body.scenario === "string" && body.scenario in SCENARIOS) {
                        patch.scenario = body.scenario;
                    }
                    if (typeof body.selectedNodeId === "string" && getAtlasNodeById(body.selectedNodeId)) {
                        patch.selectedNodeId = body.selectedNodeId;
                    }
                    const next = saveAtlasState(entry.key, patch);
                    broadcast("atlas", entry.key, { type: "state", state: next });
                    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
                    res.end(JSON.stringify(next));
                } else {
                    const patch = {};
                    if (["diagram", "concepts", "quiz"].includes(body.activeTab)) {
                        patch.activeTab = body.activeTab;
                    }
                    const next = saveLearnState(entry.key, patch);
                    broadcast("learn", entry.key, { type: "lesson", lesson: next });
                    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
                    res.end(JSON.stringify(next));
                }
            } catch (err) {
                res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({ error: err.message }));
            }
            return;
        }

        if (req.method === "GET" && pathname === "/events") {
            res.writeHead(200, {
                "Content-Type": "text/event-stream; charset=utf-8",
                "Cache-Control": "no-cache, no-transform",
                Connection: "keep-alive",
            });
            res.write(": connected\n\n");
            sseClients.add(res);
            req.on("close", () => sseClients.delete(res));
            return;
        }

        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not found");
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    entry.server = server;
    entry.url = `http://127.0.0.1:${port}/`;
    servers.set(instanceId, entry);
    return entry;
}

export async function closeInstanceServer(instanceId) {
    const entry = servers.get(instanceId);
    if (!entry) return;
    servers.delete(instanceId);
    for (const res of entry.sseClients) {
        try {
            res.end();
        } catch {}
    }
    entry.sseClients.clear();
    entry.server.closeAllConnections?.();
    await new Promise((resolve) => entry.server.close(() => resolve()));
}

/**
 * Binds runtime open/onClose/action handlers onto the declarative canvas
 * entries loaded from `extension.json` (guaranteeing zero declaration drift!).
 */
export function bindKeelCanvases(canvasDeclarations, { createCanvas, CanvasError }) {
    return canvasDeclarations.map((decl) => {
        if (decl.id === "skill-flow-atlas") {
            const handlers = {
                select_node: async (ctx) => {
                    const node = getAtlasNodeById(ctx.input?.nodeId);
                    if (!node) {
                        throw new CanvasError(
                            "unknown_node",
                            `Unknown nodeId '${ctx.input?.nodeId}'. Valid: ${NODES.map((n) => n.id).join(", ")}`,
                        );
                    }
                    const atlasId = servers.get(ctx.instanceId)?.key || "default";
                    const next = saveAtlasState(atlasId, { selectedNodeId: node.id });
                    broadcast("atlas", atlasId, { type: "state", state: next });
                    return {
                        atlasId,
                        view: next.view,
                        scenario: next.scenario,
                        selectedNode: { id: node.id, title: node.title, command: node.command },
                    };
                },
                set_view: async (ctx) => {
                    const input = ctx.input || {};
                    const patch = {};
                    if (input.view) patch.view = input.view;
                    if (input.scenario) patch.scenario = input.scenario;
                    if (input.selectedNodeId) {
                        const node = getAtlasNodeById(input.selectedNodeId);
                        if (!node) {
                            throw new CanvasError("unknown_node", `Unknown selectedNodeId '${input.selectedNodeId}'.`);
                        }
                        patch.selectedNodeId = node.id;
                    } else if (input.scenario && SCENARIOS[input.scenario]?.steps?.length) {
                        patch.selectedNodeId = SCENARIOS[input.scenario].steps[0];
                    }
                    const atlasId = servers.get(ctx.instanceId)?.key || "default";
                    const next = saveAtlasState(atlasId, patch);
                    broadcast("atlas", atlasId, { type: "state", state: next });
                    return next;
                },
                get_state: async (ctx) => {
                    const atlasId = servers.get(ctx.instanceId)?.key || "default";
                    const cur = loadAtlasState(atlasId);
                    return {
                        ...cur,
                        nodeCount: NODES.length,
                        nodeIds: NODES.map((n) => n.id),
                    };
                },
            };

            return createCanvas({
                ...decl,
                actions: decl.actions.map((a) => ({ ...a, handler: handlers[a.name] })),
                open: async (ctx) => {
                    const input = ctx.input && typeof ctx.input === "object" ? ctx.input : {};
                    const atlasId = sanitizeKey(input.atlasId, "default");
                    const patch = {};
                    if (input.view) patch.view = input.view;
                    if (input.scenario) patch.scenario = input.scenario;
                    if (input.selectedNodeId) {
                        const node = getAtlasNodeById(input.selectedNodeId);
                        if (!node) {
                            throw new CanvasError("unknown_node", `Unknown selectedNodeId '${input.selectedNodeId}'.`);
                        }
                        patch.selectedNodeId = node.id;
                    }
                    const state =
                        Object.keys(patch).length > 0
                            ? saveAtlasState(atlasId, patch)
                            : loadAtlasState(atlasId);
                    const entry = await ensureLoopbackServer(ctx.instanceId, "atlas", atlasId);
                    broadcast("atlas", atlasId, { type: "state", state });
                    return {
                        title: "Skill Flow Atlas",
                        status: SCENARIOS[state.scenario]?.label || state.view,
                        url: entry.url,
                    };
                },
                onClose: async (ctx) => closeInstanceServer(ctx.instanceId),
            });
        }

        if (decl.id === "keel-learn") {
            const handlers = {
                publish_lesson: async (ctx) => {
                    const input = ctx.input || {};
                    const topicId = sanitizeKey(
                        input.topicId || servers.get(ctx.instanceId)?.key,
                        "default",
                    );
                    const patch = {};
                    for (const key of [
                        "title",
                        "mission",
                        "summary",
                        "activeTab",
                        "diagramNodes",
                        "diagramEdges",
                        "concepts",
                        "quizzes",
                    ]) {
                        if (input[key] !== undefined) patch[key] = input[key];
                    }
                    const next = saveLearnState(topicId, patch);
                    const entry = servers.get(ctx.instanceId);
                    if (entry) entry.key = topicId;
                    broadcast("learn", topicId, { type: "lesson", lesson: next });
                    return {
                        topicId,
                        title: next.title,
                        diagramNodeCount: next.diagramNodes?.length || 0,
                        conceptCount: next.concepts?.length || 0,
                        quizCount: next.quizzes?.length || 0,
                    };
                },
                select_section: async (ctx) => {
                    const topicId = servers.get(ctx.instanceId)?.key || "default";
                    const next = saveLearnState(topicId, { activeTab: ctx.input.activeTab });
                    broadcast("learn", topicId, { type: "lesson", lesson: next });
                    return { topicId, activeTab: next.activeTab };
                },
                get_lesson: async (ctx) => {
                    const topicId = servers.get(ctx.instanceId)?.key || "default";
                    return loadLearnState(topicId);
                },
            };

            return createCanvas({
                ...decl,
                actions: decl.actions.map((a) => ({ ...a, handler: handlers[a.name] })),
                open: async (ctx) => {
                    const input = ctx.input && typeof ctx.input === "object" ? ctx.input : {};
                    const topicId = sanitizeKey(input.topicId, "default");
                    const patch = {};
                    if (input.title) patch.title = input.title;
                    if (input.mission) patch.mission = input.mission;
                    if (input.activeTab) patch.activeTab = input.activeTab;
                    const lesson =
                        Object.keys(patch).length > 0
                            ? saveLearnState(topicId, patch)
                            : loadLearnState(topicId);
                    const entry = await ensureLoopbackServer(ctx.instanceId, "learn", topicId);
                    broadcast("learn", topicId, { type: "lesson", lesson });
                    return {
                        title: lesson.title || "Keel Learning Studio",
                        status: `Topic: ${topicId}`,
                        url: entry.url,
                    };
                },
                onClose: async (ctx) => closeInstanceServer(ctx.instanceId),
            });
        }

        throw new Error(`Unhandled canvas declaration '${decl.id}' in extension.json`);
    });
}
