// Interactive Visual Learning, Architecture Diagram & Active-Recall Canvas (`keel-learn`)
// Combines `pstack:teach` (plain progressive subsystem mental models + layered diagrams)
// with `mattpocock-skills:teach` (Tufte reference cards + desirable-difficulty retrieval quizzes)
// and Porthole editor pointers.

export function createDefaultLesson(topicId = "default") {
    return {
        topicId,
        title: "Companion Architecture & Learning Studio",
        mission: "Understand the subsystem, domain vocabulary, and active ticket slices while Autopilot builds.",
        activeTab: "diagram",
        summary:
            "Your Companion Teach session populates this canvas with progressive architecture diagrams, glossary cards, code stops, and quick active-recall checks.",
        diagramNodes: [
            {
                id: "entry",
                col: 0,
                row: 0.8,
                badge: "ENTRY",
                title: "Caller / Surface",
                detail: "Where requests, CLI commands, or UI events enter the subsystem.",
                codeRef: "",
            },
            {
                id: "domain",
                col: 1,
                row: 0.8,
                badge: "CORE",
                title: "Domain Seam",
                detail: "Pure state transitions and invariants tested at the module boundary.",
                codeRef: "",
            },
            {
                id: "adapter",
                col: 2,
                row: 0.8,
                badge: "IO",
                title: "Storage / Forge Adapter",
                detail: "Persistence, external RPC, or git/forge side effects.",
                codeRef: "",
            },
        ],
        diagramEdges: [
            { from: "entry", to: "domain", label: "validated input" },
            { from: "domain", to: "adapter", label: "effect" },
        ],
        concepts: [
            {
                term: "Module Seam",
                definition: "The narrow public interface where behavior tests lock invariants without coupling to internals.",
                whyItMatters: "Lets Autopilot ticket workers refactor internals freely while keeping tests green.",
                codeRef: "GLOSSARY.md",
            },
        ],
        quizzes: [
            {
                question: "Ask your Companion Teacher to generate retrieval questions once the first subsystem tour lands!",
                options: [
                    "Ready to explore the architecture",
                    "Show me the critical module seams",
                    "Walk me through the code in VS Code",
                ],
                correctIndex: 0,
                explanation: "Use the chat alongside this canvas to zoom into any module, ask 'why is it shaped this way?', or trigger a Porthole tour.",
            },
        ],
        updatedAt: new Date().toISOString(),
    };
}

export const LEARN_CSS = `
:root {
    --status-bar-color: var(--background-color-default, #ffffff);
    --bg: var(--background-color-default, #ffffff);
    --subtle: color-mix(in srgb, var(--text-color-default, #1f2328) 4.5%, var(--background-color-default, #ffffff));
    --border: var(--border-color-default, #d0d7de);
    --fg: var(--text-color-default, #1f2328);
    --muted: var(--text-color-muted, #656d76);
    --blue: var(--true-color-blue, #0969da);
    --blue-soft: var(--true-color-blue-muted, rgba(9, 105, 218, 0.12));
    --red: var(--true-color-red, #cf222e);
    --red-soft: var(--true-color-red-muted, rgba(207, 34, 46, 0.12));
    --green: #16a34a;
}
[data-color-mode="dark"] {
    --green: #4ade80;
}
* { box-sizing: border-box; }
html, body {
    margin: 0; padding: 0; height: 100%;
    background: var(--bg); color: var(--fg);
    font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    font-size: var(--text-body-medium, 13.5px);
    line-height: var(--leading-body-medium, 20px);
}
code {
    font-family: var(--font-mono, Consolas, monospace);
    font-size: var(--text-code-inline, 12px);
    background: var(--subtle);
    padding: 1px 5px;
    border-radius: 4px;
}
.shell { display: flex; flex-direction: column; height: 100vh; }
.hdr {
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
    display: flex; flex-wrap: wrap; gap: 10px;
    align-items: center; justify-content: space-between;
}
.mission { font-size: 12px; color: var(--muted); margin-top: 2px; }
.tabs {
    display: flex; gap: 4px; background: var(--subtle);
    padding: 3px; border-radius: 8px; border: 1px solid var(--border);
}
.tab {
    border: none; background: transparent; color: var(--muted);
    padding: 5px 11px; border-radius: 6px; cursor: pointer; font-size: 12px; font-weight: 500;
}
.tab.active {
    background: var(--bg); color: var(--fg); font-weight: 600;
    box-shadow: 0 1px 2px rgba(0,0,0,0.08);
}
.summary-bar {
    padding: 9px 16px; background: var(--subtle);
    border-bottom: 1px solid var(--border); font-size: 12.5px;
}
.main { flex: 1; overflow-y: auto; padding: 16px; }
.diag-layout { display: grid; grid-template-columns: 1fr 310px; gap: 14px; min-height: 360px; }
@media (max-width: 780px) { .diag-layout { grid-template-columns: 1fr; } }
.canvas-box {
    position: relative; overflow: auto; border: 1px solid var(--border);
    border-radius: 10px; background: var(--bg); min-height: 340px; padding: 14px;
}
.d-node {
    position: absolute; width: 205px; padding: 9px 11px; border-radius: 9px;
    border: 1.5px solid var(--border); background: var(--bg); cursor: pointer; text-align: left;
}
.d-node.selected, .d-node:hover { border-color: var(--blue); box-shadow: 0 0 0 3px var(--blue-soft); }
.badge {
    display: inline-block; font-size: 10px; font-weight: 700; letter-spacing: 0.04em;
    padding: 1px 6px; border-radius: 4px; background: var(--blue-soft); color: var(--blue);
}
.detail-card {
    border: 1px solid var(--border); border-radius: 10px; padding: 14px; background: var(--subtle);
}
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
.concept-card, .quiz-card {
    border: 1px solid var(--border); border-radius: 10px; padding: 14px; background: var(--bg);
}
.opt-btn {
    display: block; width: 100%; text-align: left; margin-top: 7px;
    padding: 8px 10px; border-radius: 7px; border: 1px solid var(--border);
    background: var(--subtle); cursor: pointer;
}
.opt-btn:hover { border-color: var(--blue); }
.opt-btn.correct { border-color: var(--green); background: color-mix(in srgb, var(--green) 14%, var(--bg)); font-weight: 600; }
.opt-btn.wrong { border-color: var(--red); background: var(--red-soft); }
.explain { margin-top: 9px; font-size: 12px; color: var(--muted); }
`;

export const LEARN_JS = `
(() => {
    let lesson = JSON.parse(document.getElementById("learn-boot").textContent);
    let selectedNodeId = (lesson.diagramNodes && lesson.diagramNodes[0] && lesson.diagramNodes[0].id) || null;
    const answers = {};

    function savePatch(patch) {
        lesson = { ...lesson, ...patch };
        render();
        fetch("/api/state", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(patch),
        }).catch(() => {});
    }

    function renderDiagram(root) {
        const nodes = lesson.diagramNodes || [];
        const edges = lesson.diagramEdges || [];
        const map = new Map(nodes.map((n) => [n.id, n]));
        if (!selectedNodeId || !map.has(selectedNodeId)) {
            selectedNodeId = nodes[0] ? nodes[0].id : null;
        }

        const wrap = document.createElement("div");
        wrap.className = "diag-layout";

        const box = document.createElement("div");
        box.className = "canvas-box";
        const COL_W = 248, ROW_H = 108, W = 205, H = 76;
        const maxCol = nodes.reduce((m, n) => Math.max(m, n.col || 0), 2);
        const maxRow = nodes.reduce((m, n) => Math.max(m, n.row || 0), 2);
        const totalW = (maxCol + 1) * COL_W + 40;
        const totalH = (maxRow + 1.5) * ROW_H + 40;

        const inner = document.createElement("div");
        inner.style.position = "relative";
        inner.style.width = totalW + "px";
        inner.style.height = totalH + "px";

        const svgNS = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(svgNS, "svg");
        svg.setAttribute("width", String(totalW));
        svg.setAttribute("height", String(totalH));
        svg.style.position = "absolute";
        svg.style.top = "0";
        svg.style.left = "0";
        svg.style.pointerEvents = "none";

        edges.forEach((e) => {
            const a = map.get(e.from), b = map.get(e.to);
            if (!a || !b) return;
            const x1 = (a.col || 0) * COL_W + 14 + W;
            const y1 = (a.row || 0) * ROW_H + 14 + H / 2;
            const x2 = (b.col || 0) * COL_W + 14;
            const y2 = (b.row || 0) * ROW_H + 14 + H / 2;
            const dx = Math.max(32, Math.abs(x2 - x1) * 0.45);
            const p = document.createElementNS(svgNS, "path");
            p.setAttribute("d", "M " + x1 + " " + y1 + " C " + (x1 + dx) + " " + y1 + ", " + (x2 - dx) + " " + y2 + ", " + x2 + " " + y2);
            p.setAttribute("fill", "none");
            p.setAttribute("stroke", "var(--blue)");
            p.setAttribute("stroke-width", "2");
            svg.appendChild(p);
            if (e.label) {
                const t = document.createElementNS(svgNS, "text");
                t.setAttribute("x", String((x1 + x2) / 2));
                t.setAttribute("y", String((y1 + y2) / 2 - 5));
                t.setAttribute("text-anchor", "middle");
                t.setAttribute("font-size", "10.5");
                t.setAttribute("fill", "var(--muted)");
                t.textContent = e.label;
                svg.appendChild(t);
            }
        });
        inner.appendChild(svg);

        nodes.forEach((n) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "d-node" + (selectedNodeId === n.id ? " selected" : "");
            btn.style.left = ((n.col || 0) * COL_W + 14) + "px";
            btn.style.top = ((n.row || 0) * ROW_H + 14) + "px";
            btn.style.height = H + "px";
            btn.innerHTML = '<span class="badge"></span><div style="font-weight:600;margin-top:4px;" class="nt"></div>';
            btn.querySelector(".badge").textContent = n.badge || "NODE";
            btn.querySelector(".nt").textContent = n.title;
            btn.onclick = () => { selectedNodeId = n.id; render(); };
            inner.appendChild(btn);
        });
        box.appendChild(inner);

        const detail = document.createElement("div");
        detail.className = "detail-card";
        const sel = map.get(selectedNodeId);
        if (sel) {
            detail.innerHTML =
                '<span class="badge" id="sb"></span>' +
                '<h3 style="margin:6px 0;" id="st"></h3>' +
                '<p style="margin:0 0 10px 0;" id="sd"></p>' +
                (sel.codeRef ? '<div><strong>Code / File Anchor:</strong> <code id="sc"></code></div>' : '');
            detail.querySelector("#sb").textContent = sel.badge || "COMPONENT";
            detail.querySelector("#st").textContent = sel.title;
            detail.querySelector("#sd").textContent = sel.detail || "";
            if (sel.codeRef) detail.querySelector("#sc").textContent = sel.codeRef;
        }
        wrap.append(box, detail);
        root.appendChild(wrap);
    }

    function renderConcepts(root) {
        const grid = document.createElement("div");
        grid.className = "grid";
        (lesson.concepts || []).forEach((c) => {
            const card = document.createElement("div");
            card.className = "concept-card";
            card.innerHTML =
                '<div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline;">' +
                    '<strong style="font-size:14.5px;" class="ct"></strong>' +
                    (c.codeRef ? '<code class="cr"></code>' : '') +
                '</div>' +
                '<p style="margin:8px 0;" class="cd"></p>' +
                (c.whyItMatters ? '<div style="font-size:12px;color:var(--muted);" class="cw"></div>' : '');
            card.querySelector(".ct").textContent = c.term;
            if (c.codeRef) card.querySelector(".cr").textContent = c.codeRef;
            card.querySelector(".cd").textContent = c.definition;
            if (c.whyItMatters) card.querySelector(".cw").textContent = "Why it matters: " + c.whyItMatters;
            grid.appendChild(card);
        });
        root.appendChild(grid);
    }

    function renderQuizzes(root) {
        const grid = document.createElement("div");
        grid.className = "grid";
        (lesson.quizzes || []).forEach((q, qi) => {
            const card = document.createElement("div");
            card.className = "quiz-card";
            const title = document.createElement("strong");
            title.textContent = "Q" + (qi + 1) + ". " + q.question;
            card.appendChild(title);

            (q.options || []).forEach((opt, oi) => {
                const b = document.createElement("button");
                b.type = "button";
                const picked = answers[qi];
                let cls = "opt-btn";
                if (picked !== undefined) {
                    if (oi === q.correctIndex) cls += " correct";
                    else if (oi === picked) cls += " wrong";
                }
                b.className = cls;
                b.textContent = opt;
                b.onclick = () => { answers[qi] = oi; render(); };
                card.appendChild(b);
            });

            if (answers[qi] !== undefined && q.explanation) {
                const ex = document.createElement("div");
                ex.className = "explain";
                ex.textContent = q.explanation;
                card.appendChild(ex);
            }
            grid.appendChild(card);
        });
        root.appendChild(grid);
    }

    function render() {
        document.getElementById("l-title").textContent = lesson.title || "Learning Studio";
        document.getElementById("l-mission").textContent = lesson.mission || "";
        document.getElementById("l-summary").textContent = lesson.summary || "";
        document.querySelectorAll("[data-tab]").forEach((b) => {
            b.classList.toggle("active", b.dataset.tab === (lesson.activeTab || "diagram"));
        });
        const main = document.getElementById("l-main");
        main.innerHTML = "";
        const tab = lesson.activeTab || "diagram";
        if (tab === "concepts") renderConcepts(main);
        else if (tab === "quiz") renderQuizzes(main);
        else renderDiagram(main);
    }

    document.querySelectorAll("[data-tab]").forEach((b) => {
        b.onclick = () => savePatch({ activeTab: b.dataset.tab });
    });

    const es = new EventSource("/events");
    es.onmessage = (ev) => {
        try {
            const msg = JSON.parse(ev.data);
            if (msg && msg.type === "lesson" && msg.lesson) {
                lesson = msg.lesson;
                render();
            }
        } catch {}
    };

    render();
})();
`;

export function renderLearnHtml(lesson) {
    const safeJson = JSON.stringify(lesson).replace(/</g, "\\u003c");
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Keel Learning Studio</title>
  <link rel="stylesheet" href="/styles.css" />
</head>
<body>
  <div class="shell">
    <header class="hdr">
      <div>
        <div style="font-weight:600;font-size:15px;" id="l-title"></div>
        <div class="mission" id="l-mission"></div>
      </div>
      <nav class="tabs">
        <button type="button" class="tab" data-tab="diagram">1. Architecture Diagram</button>
        <button type="button" class="tab" data-tab="concepts">2. Glossary &amp; Concepts</button>
        <button type="button" class="tab" data-tab="quiz">3. Active-Recall Quiz</button>
      </nav>
    </header>
    <div class="summary-bar" id="l-summary"></div>
    <main class="main" id="l-main"></main>
  </div>
  <script id="learn-boot" type="application/json">${safeJson}</script>
  <script src="/app.js"></script>
</body>
</html>`;
}
