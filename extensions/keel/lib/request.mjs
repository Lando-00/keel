// Keeps what the user actually asked for. An agent's summary drops details that a later worker cannot recover.

const MAX_MESSAGE = 6000;
const MAX_TOTAL = 16000;

export function redact(text) {
    return String(text)
        .replace(/\b(?:bearer\s+|(?:password|passwd|token|secret|api[_-]?key)\s*[:=]\s*)\S+/gi, "[redacted]")
        .replace(/\b(?:gh[pousr]_|github_pat_|sk-|xox[abps]-|AKIA)[\w-]{8,}/g, "[redacted]");
}

/** Picks messages a person typed. Hosts, skills, other agents and autopilot also produce user messages. */
export function humanMessages(events = []) {
    return events.filter(({ type, agentId, data }) => type === "user.message" && !agentId && typeof data?.content === "string" &&
        !data.source && !data.isAutopilotContinuation && !data.causalDependencies?.length && data.content.trim() &&
        !/^\s*<(system_|cross_session|context)/.test(data.content))
        .map(({ id, timestamp, data }) => ({ id: data.messageId ?? id, at: timestamp ?? null, text: data.content }));
}

/** Adds new messages without repeating any. The first message and the newest ones always survive. */
export function mergeRequest(saved = [], incoming = []) {
    const seen = new Set(saved.map(item => item.id ?? item.text));
    const added = incoming.filter(item => item?.text?.trim() && !seen.has(item.id ?? item.text)).map(item => {
        const text = redact(item.text.trim());
        return { ...item, text: text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}\n[shortened]` : text };
    });
    if (!added.length) return saved;
    const all = [...saved, ...added];
    while (all.length > 2 && all.reduce((sum, item) => sum + item.text.length, 0) > MAX_TOTAL) all.splice(1, 1);
    return all;
}

export function renderRequest(messages = []) {
    if (!messages.length) return [];
    return ["", "## What the user asked, in their words", "This outranks the summary above if they differ.",
        ...messages.flatMap(item => ["", ...item.text.split("\n").map(line => `> ${line}`.trimEnd())])];
}