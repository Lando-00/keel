import {
    CARVE_DEEP_DIVE_STEPS,
    NODES,
    PIPELINE_EDGES,
    PIPELINE_LANES,
    PLUGINS,
    SCENARIOS,
    STRATEGY_CARDS,
} from "./atlas-data.mjs";

export const STYLES_CSS = `
:root {
    --status-bar-color: var(--background-color-default, #ffffff);
    --surface-bg: var(--background-color-default, #ffffff);
    --surface-subtle: color-mix(in srgb, var(--text-color-default, #1f2328) 4%, var(--background-color-default, #ffffff));
    --surface-elevated: color-mix(in srgb, var(--text-color-default, #1f2328) 7%, var(--background-color-default, #ffffff));
    --border-std: var(--border-color-default, #d0d7de);
    --text-main: var(--text-color-default, #1f2328);
    --text-dim: var(--text-color-muted, #656d76);
    --focus-ring: var(--color-focus-outline, #0969da);
    --accent-blue: var(--true-color-blue, #0969da);
    --accent-blue-soft: var(--true-color-blue-muted, rgba(9, 105, 218, 0.12));
    --accent-red: var(--true-color-red, #cf222e);
    --accent-red-soft: var(--true-color-red-muted, rgba(207, 34, 46, 0.12));

    --tone-teal: #0d9488;
    --tone-amber: #d97706;
    --tone-purple: #7c3aed;
    --tone-blue: #2563eb;
    --tone-green: #16a34a;
}

[data-color-mode="dark"] {
    --tone-teal: #2dd4bf;
    --tone-amber: #fbbf24;
    --tone-purple: #a78bfa;
    --tone-blue: #60a5fa;
    --tone-green: #4ade80;
}

* {
    box-sizing: border-box;
}

html, body {
    margin: 0;
    padding: 0;
    height: 100%;
    overflow: hidden;
    background: var(--surface-bg);
    color: var(--text-main);
    font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    font-size: var(--text-body-medium, 13px);
    line-height: var(--leading-body-medium, 19px);
}

button, input {
    font-family: inherit;
    font-size: inherit;
    color: inherit;
}

code, pre {
    font-family: var(--font-mono, "SFMono-Regular", Consolas, "Liberation Mono", monospace);
    font-size: var(--text-code-inline, 12px);
}

.app-shell {
    display: flex;
    flex-direction: column;
    height: 100vh;
    width: 100vw;
}

/* Top Header & Tabs */
.top-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 14px;
    border-bottom: 1px solid var(--border-std);
    background: var(--surface-bg);
    z-index: 10;
}

.brand {
    display: flex;
    align-items: center;
    gap: 10px;
}

.brand-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--tone-teal);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--tone-teal) 22%, transparent);
}

.brand-title {
    font-weight: var(--font-weight-semibold, 600);
    font-size: 14px;
    letter-spacing: -0.01em;
}

.brand-sub {
    color: var(--text-dim);
    font-size: 12px;
}

.view-tabs {
    display: flex;
    gap: 4px;
    background: var(--surface-subtle);
    padding: 3px;
    border-radius: 8px;
    border: 1px solid var(--border-std);
}

.tab-btn {
    border: none;
    background: transparent;
    padding: 5px 10px;
    border-radius: 6px;
    cursor: pointer;
    font-size: 12px;
    font-weight: 500;
    color: var(--text-dim);
    transition: background 0.12s ease, color 0.12s ease;
}

.tab-btn:hover {
    color: var(--text-main);
}

.tab-btn.active {
    background: var(--surface-bg);
    color: var(--text-main);
    font-weight: var(--font-weight-semibold, 600);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

/* Toolbar: Scenarios & Plugin Legend */
.control-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 14px;
    background: var(--surface-subtle);
    border-bottom: 1px solid var(--border-std);
}

.scenario-pills, .plugin-filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
}

.bar-label {
    font-size: 11px;
    font-weight: var(--font-weight-semibold, 600);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-dim);
    margin-right: 4px;
}

.pill-btn {
    border: 1px solid var(--border-std);
    background: var(--surface-bg);
    padding: 3px 9px;
    border-radius: 999px;
    font-size: 11.5px;
    cursor: pointer;
    color: var(--text-dim);
    display: inline-flex;
    align-items: center;
    gap: 5px;
}

.pill-btn:hover {
    border-color: var(--accent-blue);
    color: var(--text-main);
}

.pill-btn.active {
    background: var(--accent-blue-soft);
    border-color: var(--accent-blue);
    color: var(--text-main);
    font-weight: var(--font-weight-semibold, 600);
}

.legend-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    display: inline-block;
}
.tone-teal .legend-dot, .dot-teal { background: var(--tone-teal); }
.tone-amber .legend-dot, .dot-amber { background: var(--tone-amber); }
.tone-purple .legend-dot, .dot-purple { background: var(--tone-purple); }
.tone-blue .legend-dot, .dot-blue { background: var(--tone-blue); }
.tone-green .legend-dot, .dot-green { background: var(--tone-green); }

/* Scenario Stepper Banner */
.stepper-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 7px 14px;
    border-bottom: 1px solid var(--border-std);
    background: color-mix(in srgb, var(--accent-blue) 6%, var(--surface-bg));
    font-size: 12px;
}

.stepper-banner.hidden {
    display: none;
}

.stepper-summary {
    flex: 1;
    min-width: 180px;
}

.stepper-controls {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
}

.mini-btn {
    border: 1px solid var(--border-std);
    background: var(--surface-bg);
    padding: 3px 8px;
    border-radius: 5px;
    font-size: 11.5px;
    cursor: pointer;
}

.mini-btn:hover:not(:disabled) {
    border-color: var(--accent-blue);
}

.mini-btn:disabled {
    opacity: 0.45;
    cursor: default;
}

/* Main Split Workspace */
.workspace {
    flex: 1;
    display: flex;
    min-height: 0;
    overflow: hidden;
}

.stage-pane {
    flex: 1;
    position: relative;
    overflow: auto;
    background-color: var(--surface-bg);
    background-image: radial-gradient(color-mix(in srgb, var(--text-main) 10%, transparent) 1px, transparent 1px);
    background-size: 20px 20px;
}

.zoom-Hud {
    position: sticky;
    top: 10px;
    left: 10px;
    z-index: 6;
    display: inline-flex;
    gap: 4px;
    margin: 10px 0 0 10px;
    padding: 4px;
    border-radius: 7px;
    background: color-mix(in srgb, var(--surface-bg) 90%, transparent);
    border: 1px solid var(--border-std);
    backdrop-filter: blur(6px);
}

/* Graph Canvas */
.graph-canvas-wrap {
    position: relative;
    transform-origin: 0 0;
    margin: 8px 18px 28px 18px;
}

.lane-header-card {
    position: absolute;
    top: 0;
    border-radius: 8px;
    padding: 7px 10px;
    background: var(--surface-subtle);
    border: 1px solid var(--border-std);
}

.lane-title {
    font-weight: var(--font-weight-semibold, 600);
    font-size: 12px;
}

.lane-sub {
    font-size: 11px;
    color: var(--text-dim);
}

.edges-svg {
    position: absolute;
    top: 0;
    left: 0;
    pointer-events: none;
    overflow: visible;
}

.edge-path {
    fill: none;
    stroke: color-mix(in srgb, var(--text-dim) 42%, transparent);
    stroke-width: 1.6;
    transition: opacity 0.15s ease, stroke 0.15s ease, stroke-width 0.15s ease;
}

.edge-path.highlighted {
    stroke: var(--accent-blue);
    stroke-width: 2.6;
}

.edge-path.dimmed {
    opacity: 0.14;
}

.edge-label {
    font-size: 10px;
    fill: var(--text-dim);
    paint-order: stroke;
    stroke: var(--surface-bg);
    stroke-width: 3px;
    stroke-linecap: round;
    stroke-linejoin: round;
}

.edge-label.dimmed {
    opacity: 0.15;
}

.graph-node {
    position: absolute;
    width: 230px;
    border-radius: 10px;
    padding: 9px 11px;
    background: var(--surface-bg);
    border: 1.5px solid var(--border-std);
    cursor: pointer;
    text-align: left;
    transition: transform 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease, opacity 0.15s ease;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.05);
}

.graph-node:hover {
    transform: translateY(-1px);
    border-color: var(--accent-blue);
}

.graph-node:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 2px;
}

.graph-node.selected {
    border-color: var(--accent-blue);
    box-shadow: 0 0 0 3px var(--accent-blue-soft), 0 4px 12px rgba(0, 0, 0, 0.1);
}

.graph-node.dimmed {
    opacity: 0.26;
}

.node-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    margin-bottom: 4px;
}

.plugin-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 10px;
    font-weight: var(--font-weight-semibold, 600);
    padding: 1px 6px;
    border-radius: 4px;
    letter-spacing: 0.03em;
    background: var(--surface-subtle);
    border: 1px solid var(--border-std);
}

.chip-teal { border-color: color-mix(in srgb, var(--tone-teal) 55%, var(--border-std)); color: var(--tone-teal); }
.chip-amber { border-color: color-mix(in srgb, var(--tone-amber) 55%, var(--border-std)); color: var(--tone-amber); }
.chip-purple { border-color: color-mix(in srgb, var(--tone-purple) 55%, var(--border-std)); color: var(--tone-purple); }
.chip-blue { border-color: color-mix(in srgb, var(--tone-blue) 55%, var(--border-std)); color: var(--tone-blue); }
.chip-green { border-color: color-mix(in srgb, var(--tone-green) 55%, var(--border-std)); color: var(--tone-green); }

.step-order-badge {
    background: var(--accent-blue);
    color: var(--color-white, #ffffff);
    font-size: 10px;
    font-weight: 700;
    padding: 1px 6px;
    border-radius: 999px;
}

.node-title {
    font-weight: var(--font-weight-semibold, 600);
    font-size: 12.5px;
    line-height: 1.28;
    margin-bottom: 3px;
}

.node-short {
    font-size: 11px;
    line-height: 1.35;
    color: var(--text-dim);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
}

/* Inspector Drawer */
.inspector-pane {
    width: 370px;
    min-width: 310px;
    max-width: 44vw;
    border-left: 1px solid var(--border-std);
    background: var(--surface-bg);
    overflow-y: auto;
    padding: 14px 16px 24px 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
}

@media (max-width: 860px) {
    .workspace {
        flex-direction: column;
    }
    .inspector-pane {
        width: 100%;
        max-width: 100%;
        height: 44%;
        border-left: none;
        border-top: 1px solid var(--border-std);
    }
}

.insp-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
}

.insp-title {
    margin: 4px 0 0 0;
    font-size: 16px;
    line-height: 1.3;
    font-weight: var(--font-weight-semibold, 600);
}

.insp-meta {
    font-size: 11.5px;
    color: var(--text-dim);
}

.cmd-box {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    background: var(--surface-subtle);
    border: 1px solid var(--border-std);
    border-radius: 7px;
    padding: 7px 10px;
}

.cmd-box code {
    word-break: break-word;
    flex: 1;
}

.insp-section {
    border-top: 1px solid var(--border-std);
    padding-top: 10px;
}

.insp-section h4 {
    margin: 0 0 4px 0;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-dim);
}

.insp-section p {
    margin: 0;
    font-size: 12.5px;
    line-height: 1.48;
}

.gotcha-callout {
    padding: 8px 10px;
    border-radius: 7px;
    background: var(--accent-red-soft);
    border: 1px solid color-mix(in srgb, var(--accent-red) 35%, var(--border-std));
    font-size: 12px;
    line-height: 1.42;
}

.artifact-list {
    margin: 4px 0 0 0;
    padding-left: 18px;
    font-size: 12px;
}

.neighbor-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    margin-top: 5px;
}

/* Non-graph structured views (Carve, Strategies, Catalog) */
.structured-view {
    padding: 18px;
    max-width: 980px;
    margin: 0 auto;
}

.section-heading {
    margin: 0 0 6px 0;
    font-size: 18px;
    font-weight: var(--font-weight-semibold, 600);
}

.section-lead {
    margin: 0 0 16px 0;
    color: var(--text-dim);
}

.carve-stepper {
    display: grid;
    gap: 10px;
}

.carve-step-card {
    background: var(--surface-bg);
    border: 1.5px solid var(--border-std);
    border-radius: 10px;
    padding: 12px 14px;
    cursor: pointer;
    transition: border-color 0.12s ease;
}

.carve-step-card:hover {
    border-color: var(--accent-blue);
}

.ledger-legend {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 10px;
    margin-bottom: 16px;
}

.ledger-box {
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--surface-subtle);
    border: 1px solid var(--border-std);
}

.strategy-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(275px, 1fr));
    gap: 12px;
}

.strategy-card {
    background: var(--surface-bg);
    border: 1.5px solid var(--border-std);
    border-radius: 10px;
    padding: 13px 14px;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.strategy-card:hover, .strategy-card.active {
    border-color: var(--accent-blue);
    box-shadow: 0 0 0 2px var(--accent-blue-soft);
}

.catalog-search-row {
    display: flex;
    gap: 8px;
    margin-bottom: 12px;
}

.search-input {
    flex: 1;
    padding: 7px 10px;
    border-radius: 7px;
    border: 1px solid var(--border-std);
    background: var(--surface-bg);
}

.collision-banner {
    margin-bottom: 14px;
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--surface-subtle);
    border-left: 3px solid var(--tone-amber);
    font-size: 12px;
}

.catalog-list {
    display: grid;
    gap: 8px;
}

.catalog-row {
    background: var(--surface-bg);
    border: 1px solid var(--border-std);
    border-radius: 8px;
    padding: 10px 12px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
}

.catalog-row:hover, .catalog-row.selected {
    border-color: var(--accent-blue);
}
`;

export const CLIENT_JS = `
(() => {
    const bootEl = document.getElementById("atlas-boot");
    const boot = JSON.parse(bootEl.textContent);
    const { plugins, scenarios, lanes, nodes, edges, carveSteps, strategyCards } = boot.dataset;

    let state = boot.state;
    let pluginFilter = "all";
    let searchQuery = "";
    let zoom = 1;

    const nodeMap = new Map(nodes.map((n) => [n.id, n]));

    function toneForPlugin(pluginId) {
        return (plugins[pluginId] && plugins[pluginId].tone) || "blue";
    }

    function persistState(patch) {
        state = { ...state, ...patch };
        renderAll();
        fetch("/api/state", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(patch),
        }).catch(() => {});
    }

    function copyText(text, btn) {
        if (!navigator.clipboard) return;
        navigator.clipboard.writeText(text).then(() => {
            const orig = btn.textContent;
            btn.textContent = "Copied!";
            setTimeout(() => { btn.textContent = orig; }, 1100);
        }).catch(() => {});
    }

    function renderHeaderTabs() {
        document.querySelectorAll("[data-view-tab]").forEach((btn) => {
            btn.classList.toggle("active", btn.dataset.viewTab === state.view);
        });
    }

    function renderControlBar() {
        const scenWrap = document.getElementById("scenario-pills");
        scenWrap.innerHTML = '<span class="bar-label">Order Path:</span>';
        Object.values(scenarios).forEach((sc) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "pill-btn" + (state.scenario === sc.id ? " active" : "");
            btn.textContent = sc.label;
            btn.onclick = () => {
                const firstNode = sc.steps && sc.steps.length > 0 ? sc.steps[0] : state.selectedNodeId;
                persistState({
                    view: "keel-pipeline",
                    scenario: sc.id,
                    selectedNodeId: firstNode,
                });
            };
            scenWrap.appendChild(btn);
        });

        const plugWrap = document.getElementById("plugin-filters");
        plugWrap.innerHTML = '<span class="bar-label">Source:</span>';
        const allBtn = document.createElement("button");
        allBtn.type = "button";
        allBtn.className = "pill-btn" + (pluginFilter === "all" ? " active" : "");
        allBtn.textContent = "All";
        allBtn.onclick = () => { pluginFilter = "all"; renderAll(); };
        plugWrap.appendChild(allBtn);

        Object.values(plugins).forEach((p) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "pill-btn tone-" + p.tone + (pluginFilter === p.id ? " active" : "");
            btn.innerHTML = '<span class="legend-dot"></span>' + p.label;
            btn.onclick = () => {
                pluginFilter = pluginFilter === p.id ? "all" : p.id;
                renderAll();
            };
            plugWrap.appendChild(btn);
        });
    }

    function renderStepperBanner() {
        const banner = document.getElementById("stepper-banner");
        const sc = scenarios[state.scenario];
        if (!sc || !sc.steps || sc.steps.length === 0 || state.view !== "keel-pipeline") {
            banner.classList.add("hidden");
            return;
        }
        banner.classList.remove("hidden");
        const idx = sc.steps.indexOf(state.selectedNodeId);
        const stepPos = idx === -1 ? 0 : idx;
        const curNode = nodeMap.get(sc.steps[stepPos]);

        document.getElementById("stepper-text").innerHTML =
            "<strong>" + sc.label + "</strong> — " + sc.summary +
            (curNode ? " &nbsp;|&nbsp; <strong>Step " + (stepPos + 1) + "/" + sc.steps.length + ":</strong> " + curNode.title : "");

        const prevBtn = document.getElementById("step-prev");
        const nextBtn = document.getElementById("step-next");
        prevBtn.disabled = stepPos <= 0;
        nextBtn.disabled = stepPos >= sc.steps.length - 1;
        prevBtn.onclick = () => {
            if (stepPos > 0) persistState({ selectedNodeId: sc.steps[stepPos - 1] });
        };
        nextBtn.onclick = () => {
            if (stepPos < sc.steps.length - 1) persistState({ selectedNodeId: sc.steps[stepPos + 1] });
        };
    }

    function renderPipelineGraph(stageEl) {
        const COL_W = 282;
        const NODE_W = 230;
        const NODE_H = 84;
        const TOP_OFFSET = 64;
        const ROW_H = 116;

        const totalW = lanes.length * COL_W + 24;
        const totalH = TOP_OFFSET + 4.55 * ROW_H;

        const hud = document.createElement("div");
        hud.className = "zoom-Hud";
        const zOut = document.createElement("button");
        zOut.className = "mini-btn";
        zOut.textContent = "−";
        zOut.onclick = () => { zoom = Math.max(0.65, +(zoom - 0.1).toFixed(2)); renderStage(); };
        const zReset = document.createElement("button");
        zReset.className = "mini-btn";
        zReset.textContent = Math.round(zoom * 100) + "%";
        zReset.onclick = () => { zoom = 1; renderStage(); };
        const zIn = document.createElement("button");
        zIn.className = "mini-btn";
        zIn.textContent = "+";
        zIn.onclick = () => { zoom = Math.min(1.4, +(zoom + 0.1).toFixed(2)); renderStage(); };
        hud.append(zOut, zReset, zIn);
        stageEl.appendChild(hud);

        const wrap = document.createElement("div");
        wrap.className = "graph-canvas-wrap";
        wrap.style.width = totalW + "px";
        wrap.style.height = totalH + "px";
        wrap.style.transform = "scale(" + zoom + ")";

        const activeScenario = scenarios[state.scenario];
        const scenarioSteps = (activeScenario && activeScenario.steps) || [];
        const stepIndexMap = new Map(scenarioSteps.map((id, i) => [id, i + 1]));
        const scenarioEdgeSet = new Set();
        for (let i = 0; i < scenarioSteps.length - 1; i++) {
            scenarioEdgeSet.add(scenarioSteps[i] + "->" + scenarioSteps[i + 1]);
        }

        const posOf = (node) => ({
            x: node.col * COL_W + 10,
            y: TOP_OFFSET + node.row * ROW_H,
        });

        lanes.forEach((lane) => {
            const lh = document.createElement("div");
            lh.className = "lane-header-card";
            lh.style.left = (lane.col * COL_W + 10) + "px";
            lh.style.width = NODE_W + "px";
            lh.innerHTML =
                '<div class="lane-title">' + lane.title + '</div>' +
                '<div class="lane-sub">' + lane.subtitle + '</div>';
            wrap.appendChild(lh);
        });

        const svgNS = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(svgNS, "svg");
        svg.setAttribute("class", "edges-svg");
        svg.setAttribute("width", String(totalW));
        svg.setAttribute("height", String(totalH));

        const defs = document.createElementNS(svgNS, "defs");
        const mkMarker = (id, color) => {
            const m = document.createElementNS(svgNS, "marker");
            m.setAttribute("id", id);
            m.setAttribute("viewBox", "0 0 10 10");
            m.setAttribute("refX", "8");
            m.setAttribute("refY", "5");
            m.setAttribute("markerWidth", "6");
            m.setAttribute("markerHeight", "6");
            m.setAttribute("orient", "auto-start-reverse");
            const p = document.createElementNS(svgNS, "path");
            p.setAttribute("d", "M 0 1.5 L 8.5 5 L 0 8.5 z");
            p.setAttribute("fill", color);
            m.appendChild(p);
            return m;
        };
        defs.appendChild(mkMarker("arrow-std", "rgba(110,119,129,0.65)"));
        defs.appendChild(mkMarker("arrow-hi", "var(--accent-blue)"));
        svg.appendChild(defs);

        edges.forEach((edge) => {
            const a = nodeMap.get(edge.from);
            const b = nodeMap.get(edge.to);
            if (!a || !b) return;
            const pa = posOf(a);
            const pb = posOf(b);

            let x1, y1, x2, y2, d;
            if (a.col === b.col) {
                const goingDown = pb.y >= pa.y;
                x1 = pa.x + NODE_W / 2;
                y1 = goingDown ? pa.y + NODE_H : pa.y;
                x2 = pb.x + NODE_W / 2;
                y2 = goingDown ? pb.y - 2 : pb.y + NODE_H + 2;
                d = "M " + x1 + " " + y1 + " L " + x2 + " " + y2;
            } else {
                x1 = pa.x + NODE_W;
                y1 = pa.y + NODE_H / 2;
                x2 = pb.x - 3;
                y2 = pb.y + NODE_H / 2;
                const dx = Math.max(38, (x2 - x1) * 0.5);
                d = "M " + x1 + " " + y1 + " C " + (x1 + dx) + " " + y1 + ", " + (x2 - dx) + " " + y2 + ", " + x2 + " " + y2;
            }

            const inScenario =
                scenarioSteps.length > 0 &&
                (scenarioEdgeSet.has(edge.from + "->" + edge.to) ||
                    (stepIndexMap.has(edge.from) &&
                        stepIndexMap.has(edge.to) &&
                        stepIndexMap.get(edge.to) > stepIndexMap.get(edge.from) &&
                        stepIndexMap.get(edge.to) - stepIndexMap.get(edge.from) <= 2));

            const touchesSelected =
                state.selectedNodeId === edge.from || state.selectedNodeId === edge.to;

            const isHighlighted = inScenario || (scenarioSteps.length === 0 && touchesSelected);
            const isDimmed =
                (scenarioSteps.length > 0 && !inScenario) ||
                (pluginFilter !== "all" && a.plugin !== pluginFilter && b.plugin !== pluginFilter);

            const path = document.createElementNS(svgNS, "path");
            path.setAttribute(
                "class",
                "edge-path" + (isHighlighted ? " highlighted" : "") + (isDimmed ? " dimmed" : ""),
            );
            path.setAttribute("d", d);
            path.setAttribute("marker-end", isHighlighted ? "url(#arrow-hi)" : "url(#arrow-std)");
            svg.appendChild(path);

            if (edge.label && (isHighlighted || scenarioSteps.length === 0)) {
                const txt = document.createElementNS(svgNS, "text");
                txt.setAttribute("class", "edge-label" + (isDimmed ? " dimmed" : ""));
                txt.setAttribute("x", String((x1 + x2) / 2));
                txt.setAttribute("y", String((y1 + y2) / 2 - 4));
                txt.setAttribute("text-anchor", "middle");
                txt.textContent = edge.label;
                svg.appendChild(txt);
            }
        });

        wrap.appendChild(svg);

        nodes.forEach((node) => {
            const p = posOf(node);
            const tone = toneForPlugin(node.plugin);
            const plug = plugins[node.plugin];
            const stepNum = stepIndexMap.get(node.id);
            const dimmedByScenario = scenarioSteps.length > 0 && !stepNum;
            const dimmedByPlugin = pluginFilter !== "all" && node.plugin !== pluginFilter;

            const btn = document.createElement("button");
            btn.type = "button";
            btn.className =
                "graph-node" +
                (state.selectedNodeId === node.id ? " selected" : "") +
                (dimmedByScenario || dimmedByPlugin ? " dimmed" : "");
            btn.style.left = p.x + "px";
            btn.style.top = p.y + "px";
            btn.style.height = NODE_H + "px";

            btn.innerHTML =
                '<div class="node-top">' +
                    '<span class="plugin-chip chip-' + tone + '">' + (plug ? plug.badge : node.plugin) + '</span>' +
                    (stepNum ? '<span class="step-order-badge">Step ' + stepNum + '</span>' : '') +
                '</div>' +
                '<div class="node-title"></div>' +
                '<div class="node-short"></div>';

            btn.querySelector(".node-title").textContent = node.title;
            btn.querySelector(".node-short").textContent = node.short;
            btn.onclick = () => persistState({ selectedNodeId: node.id });
            wrap.appendChild(btn);
        });

        stageEl.appendChild(wrap);
    }

    function renderCarveView(stageEl) {
        const container = document.createElement("div");
        container.className = "structured-view";
        container.innerHTML =
            '<h2 class="section-heading">Big Prototype PR &rarr; <code>/carve</code> Multi-PR Breakdown</h2>' +
            '<p class="section-lead">Build one fast end-to-end Spike PR to retire cross-layer uncertainty, then split it into clean reviewable PRs with 100% hunk accounting. Click any step to inspect its underlying skill and gotchas.</p>' +
            '<div class="ledger-legend">' +
                '<div class="ledger-box"><strong><code>slice</code> (+ <code>splitNote</code>)</strong><br/>Prototype hunk carries into 1 slice (or splits cleanly across 2 stacked slices with an explicit note).</div>' +
                '<div class="ledger-box"><strong><code>rewrite</code> (+ test proof)</strong><br/>Prototype shortcut replaced by clean design; requires behavioral test + two-axis <code>code-review</code>.</div>' +
                '<div class="ledger-box"><strong><code>drop</code> (+ reason)</strong><br/>Throwaway debug logs or spike harness deliberately excluded from production PRs.</div>' +
            '</div>' +
            '<div class="carve-stepper" id="carve-list"></div>';

        const list = container.querySelector("#carve-list");
        carveSteps.forEach((cs) => {
            const card = document.createElement("div");
            card.className = "carve-step-card";
            card.innerHTML =
                '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">' +
                    '<strong>Step ' + cs.step + ': ' + cs.phase + '</strong>' +
                    '<span class="step-order-badge">Inspect node &rarr;</span>' +
                '</div>' +
                '<div style="margin-bottom:6px;"><code></code></div>' +
                '<div style="color:var(--text-dim);font-size:12px;"></div>';
            card.querySelector("code").textContent = cs.cmd;
            card.lastElementChild.textContent = cs.detail;
            card.onclick = () => persistState({ selectedNodeId: cs.nodeId });
            list.appendChild(card);
        });
        stageEl.appendChild(container);
    }

    function renderStrategiesView(stageEl) {
        const container = document.createElement("div");
        container.className = "structured-view";
        container.innerHTML =
            '<h2 class="section-heading">Stage 4 Rubric — Choosing PR Count &amp; Decomposition Strategy</h2>' +
            '<p class="section-lead">Pick the simplest strategy that keeps every PR reviewable, green, and honest about blast radius. Click any card to inspect its execution rules.</p>' +
            '<div class="strategy-grid" id="strat-grid"></div>';

        const grid = container.querySelector("#strat-grid");
        strategyCards.forEach((sc) => {
            const card = document.createElement("div");
            card.className = "strategy-card" + (state.selectedNodeId === sc.nodeId ? " active" : "");
            card.innerHTML =
                '<div style="display:flex;justify-content:space-between;align-items:center;">' +
                    '<strong style="font-size:13.5px;">' + sc.name + '</strong>' +
                    '<span class="plugin-chip chip-teal">' + sc.prs + '</span>' +
                '</div>' +
                '<div style="font-size:12px;"><strong>Trigger:</strong> <span class="st-trig"></span></div>' +
                '<div style="font-size:12px;"><strong>Topology:</strong> <code class="st-topo"></code></div>' +
                '<div style="font-size:11.5px;color:var(--text-dim);" class="st-best"></div>';
            card.querySelector(".st-trig").textContent = sc.trigger;
            card.querySelector(".st-topo").textContent = sc.topology;
            card.querySelector(".st-best").textContent = "Best for: " + sc.bestFor;
            card.onclick = () => persistState({ selectedNodeId: sc.nodeId });
            grid.appendChild(card);
        });
        stageEl.appendChild(container);
    }

    function renderCatalogView(stageEl) {
        const container = document.createElement("div");
        container.className = "structured-view";
        container.innerHTML =
            '<h2 class="section-heading">Complete Skill, Command &amp; Collision Index</h2>' +
            '<div class="collision-banner">' +
                '<strong>Critical Invocation &amp; Collision Rules:</strong><br/>' +
                '1. Always qualify colliding names: <code>mattpocock-skills:tdd</code> (module-seam feature TDD) vs <code>pstack:tdd</code> (bug regression test), and <code>pstack:teach</code> vs <code>mattpocock-skills:teach</code>.<br/>' +
                '2. Matt&#39;s user-only orchestrators (<code>/grill-with-docs</code>, <code>/to-spec</code>, <code>/to-tickets</code>, <code>/wayfinder</code>, <code>/retro</code>) set <code>disable-model-invocation: true</code>; Keel composes their model-invocable primitives (<code>grilling</code>, <code>domain-modeling</code>, <code>codebase-design</code>, <code>code-review</code>) directly.' +
            '</div>' +
            '<div class="catalog-search-row">' +
                '<input id="cat-search" class="search-input" type="search" placeholder="Filter skills, slash commands, tools, or stages..." />' +
            '</div>' +
            '<div class="catalog-list" id="cat-list"></div>';

        const input = container.querySelector("#cat-search");
        input.value = searchQuery;
        input.oninput = (e) => {
            searchQuery = e.target.value;
            populateList(container.querySelector("#cat-list"));
        };

        const populateList = (listEl) => {
            listEl.innerHTML = "";
            const q = searchQuery.trim().toLowerCase();
            nodes
                .filter((n) => pluginFilter === "all" || n.plugin === pluginFilter)
                .filter((n) => {
                    if (!q) return true;
                    return (
                        n.title.toLowerCase().includes(q) ||
                        n.command.toLowerCase().includes(q) ||
                        n.short.toLowerCase().includes(q) ||
                        n.whatItDoes.toLowerCase().includes(q)
                    );
                })
                .forEach((n) => {
                    const row = document.createElement("div");
                    const tone = toneForPlugin(n.plugin);
                    const plug = plugins[n.plugin];
                    row.className = "catalog-row" + (state.selectedNodeId === n.id ? " selected" : "");
                    row.innerHTML =
                        '<div>' +
                            '<div style="display:flex;gap:6px;align-items:center;margin-bottom:3px;">' +
                                '<span class="plugin-chip chip-' + tone + '">' + (plug ? plug.label : n.plugin) + '</span>' +
                                '<strong class="r-title"></strong>' +
                            '</div>' +
                            '<div style="font-size:12px;color:var(--text-dim);" class="r-short"></div>' +
                        '</div>' +
                        '<code class="r-cmd" style="text-align:right;max-width:42%;"></code>';
                    row.querySelector(".r-title").textContent = n.title;
                    row.querySelector(".r-short").textContent = n.short;
                    row.querySelector(".r-cmd").textContent = n.command;
                    row.onclick = () => persistState({ selectedNodeId: n.id });
                    listEl.appendChild(row);
                });
        };

        populateList(container.querySelector("#cat-list"));
        stageEl.appendChild(container);
    }

    function renderStage() {
        const stageEl = document.getElementById("stage-pane");
        stageEl.innerHTML = "";
        if (state.view === "carve-flow") {
            renderCarveView(stageEl);
        } else if (state.view === "pr-strategies") {
            renderStrategiesView(stageEl);
        } else if (state.view === "catalog") {
            renderCatalogView(stageEl);
        } else {
            renderPipelineGraph(stageEl);
        }
    }

    function renderInspector() {
        const pane = document.getElementById("inspector-pane");
        const node = nodeMap.get(state.selectedNodeId) || nodes[1] || nodes[0];
        if (!node) return;

        const plug = plugins[node.plugin];
        const tone = toneForPlugin(node.plugin);
        const lane = lanes.find((l) => l.col === node.col);
        const incoming = edges.filter((e) => e.to === node.id).map((e) => nodeMap.get(e.from)).filter(Boolean);
        const outgoing = edges.filter((e) => e.from === node.id).map((e) => nodeMap.get(e.to)).filter(Boolean);

        pane.innerHTML =
            '<div class="insp-header">' +
                '<div>' +
                    '<span class="plugin-chip chip-' + tone + '">' + (plug ? plug.label : node.plugin) + '</span> ' +
                    '<span class="insp-meta">&bull; ' + (lane ? lane.title : "") + '</span>' +
                    '<h3 class="insp-title" id="i-title"></h3>' +
                    '<div class="insp-meta" id="i-inv"></div>' +
                '</div>' +
            '</div>' +
            '<div class="cmd-box">' +
                '<code id="i-cmd"></code>' +
                '<button type="button" class="mini-btn" id="i-copy">Copy</button>' +
            '</div>' +
            '<div class="insp-section">' +
                '<h4>What It Does</h4>' +
                '<p id="i-what"></p>' +
            '</div>' +
            '<div class="insp-section">' +
                '<h4>When To Use</h4>' +
                '<p id="i-when"></p>' +
            '</div>' +
            '<div class="insp-section">' +
                '<h4>When To Skip</h4>' +
                '<p id="i-skip"></p>' +
            '</div>' +
            '<div class="insp-section">' +
                '<h4>Artifacts &amp; State</h4>' +
                '<ul class="artifact-list" id="i-art"></ul>' +
            '</div>' +
            '<div class="insp-section">' +
                '<h4>Important Rule / Gotcha</h4>' +
                '<div class="gotcha-callout" id="i-gotcha"></div>' +
            '</div>' +
            '<div class="insp-section">' +
                '<h4>Flow Connections (Click to Jump)</h4>' +
                '<div style="font-size:11.5px;color:var(--text-dim);margin-top:4px;">Preceded by:</div>' +
                '<div class="neighbor-chips" id="i-prev"></div>' +
                '<div style="font-size:11.5px;color:var(--text-dim);margin-top:8px;">Leads into:</div>' +
                '<div class="neighbor-chips" id="i-next"></div>' +
            '</div>';

        pane.querySelector("#i-title").textContent = node.title;
        pane.querySelector("#i-inv").textContent = node.invocation;
        pane.querySelector("#i-cmd").textContent = node.command;
        pane.querySelector("#i-copy").onclick = (e) => copyText(node.command, e.currentTarget);
        pane.querySelector("#i-what").textContent = node.whatItDoes;
        pane.querySelector("#i-when").textContent = node.whenToUse;
        pane.querySelector("#i-skip").textContent = node.whenToSkip;
        pane.querySelector("#i-gotcha").textContent = node.gotchas;

        const artUl = pane.querySelector("#i-art");
        (node.artifacts || []).forEach((a) => {
            const li = document.createElement("li");
            li.textContent = a;
            artUl.appendChild(li);
        });

        const fillNeighbors = (el, list, emptyLabel) => {
            if (list.length === 0) {
                const span = document.createElement("span");
                span.className = "insp-meta";
                span.textContent = emptyLabel;
                el.appendChild(span);
                return;
            }
            list.forEach((nb) => {
                const b = document.createElement("button");
                b.type = "button";
                b.className = "mini-btn";
                b.textContent = nb.title;
                b.onclick = () => persistState({ selectedNodeId: nb.id });
                el.appendChild(b);
            });
        };
        fillNeighbors(pane.querySelector("#i-prev"), incoming, "Entry point");
        fillNeighbors(pane.querySelector("#i-next"), outgoing, "Terminal stage");
    }

    function renderAll() {
        renderHeaderTabs();
        renderControlBar();
        renderStepperBanner();
        renderStage();
        renderInspector();
    }

    document.querySelectorAll("[data-view-tab]").forEach((btn) => {
        btn.onclick = () => persistState({ view: btn.dataset.viewTab });
    });

    window.addEventListener("keydown", (ev) => {
        if (ev.target && (ev.target.tagName === "INPUT" || ev.target.tagName === "TEXTAREA")) return;
        const sc = scenarios[state.scenario];
        if (!sc || !sc.steps || sc.steps.length === 0) return;
        const idx = sc.steps.indexOf(state.selectedNodeId);
        if (ev.key === "ArrowRight" && idx < sc.steps.length - 1) {
            persistState({ selectedNodeId: sc.steps[idx + 1] });
        } else if (ev.key === "ArrowLeft" && idx > 0) {
            persistState({ selectedNodeId: sc.steps[idx - 1] });
        }
    });

    const es = new EventSource("/events");
    es.onmessage = (ev) => {
        try {
            const msg = JSON.parse(ev.data);
            if (msg && msg.type === "state" && msg.state) {
                state = msg.state;
                renderAll();
            }
        } catch {}
    };

    renderAll();
})();
`;

export function renderIndexHtml(state) {
    const bootJson = JSON.stringify({
        state,
        dataset: {
            plugins: PLUGINS,
            scenarios: SCENARIOS,
            lanes: PIPELINE_LANES,
            nodes: NODES,
            edges: PIPELINE_EDGES,
            carveSteps: CARVE_DEEP_DIVE_STEPS,
            strategyCards: STRATEGY_CARDS,
        },
    }).replace(/</g, "\\u003c");

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Skill Flow Atlas</title>
  <link rel="stylesheet" href="/styles.css" />
</head>
<body>
  <div class="app-shell">
    <header class="top-header">
      <div class="brand">
        <span class="brand-dot"></span>
        <div>
          <div class="brand-title">10x Engineering Skill Flow Atlas</div>
          <div class="brand-sub">Keel + Matt Pocock Skills + pstack + Porthole &bull; Click any node to inspect</div>
        </div>
      </div>
      <nav class="view-tabs" aria-label="Atlas Views">
        <button type="button" class="tab-btn" data-view-tab="keel-pipeline">1. Flow Diagram</button>
        <button type="button" class="tab-btn" data-view-tab="carve-flow">2. Prototype &rarr; /carve</button>
        <button type="button" class="tab-btn" data-view-tab="pr-strategies">3. 6 PR Strategies</button>
        <button type="button" class="tab-btn" data-view-tab="catalog">4. All Skills &amp; Rules</button>
      </nav>
    </header>

    <div class="control-bar">
      <div class="scenario-pills" id="scenario-pills"></div>
      <div class="plugin-filters" id="plugin-filters"></div>
    </div>

    <div class="stepper-banner hidden" id="stepper-banner">
      <div class="stepper-summary" id="stepper-text"></div>
      <div class="stepper-controls">
        <button type="button" class="mini-btn" id="step-prev">&larr; Prev Step</button>
        <button type="button" class="mini-btn" id="step-next">Next Step &rarr;</button>
      </div>
    </div>

    <main class="workspace">
      <section class="stage-pane" id="stage-pane" aria-label="Interactive Diagram"></section>
      <aside class="inspector-pane" id="inspector-pane" aria-label="Skill Explanation Inspector"></aside>
    </main>
  </div>

  <script id="atlas-boot" type="application/json">${bootJson}</script>
  <script src="/app.js"></script>
</body>
</html>`;
}
