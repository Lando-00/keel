// Keeps what the user actually asked for. An agent's summary drops details that a later worker cannot recover.

const MAX_MESSAGE = 40_000;
const MAX_TOTAL = 60_000;

export function redact(text) {
    return String(text)
        .replace(/\bbearer\s+[^\s"']+/gi, "[redacted]")
        .replace(/(\/\/[^\s/:@]+:)[^\s/@]+@/g, "$1[redacted]@")
        .replace(/([?&](?:sig|signature|code|key|auth|x-amz-[a-z-]+)=)[^&#\s"']+/gi, "$1[redacted]")
        .replace(/((?:password|passwd|pwd|token|secret|credential|api[_-]?key|access[_-]?key|authorization)["']?\s*[:=]\s*)("[^"\n]*"|'[^'\n]*'|[^\s"'&,;}\]]+)/gi, "$1[redacted]")
        .replace(/\b(?:gh[pousr]_|github_pat_|sk-|xox[abps]-|AKIA)[\w-]{8,}/g, "[redacted]");
}
/** Picks messages a person typed. Hosts, skills, other agents and autopilot also produce user messages. */
export function humanMessages(events = []) {
    return events.filter(({ type, agentId, data }) => type === "user.message" && !agentId && typeof data?.content === "string" &&
        !data.source && !data.isAutopilotContinuation && !data.causalDependencies?.length && data.content.trim() &&
        !/^\s*<(system_|cross_session|context)/.test(data.content))
        .map(({ id, timestamp, data }) => ({ id: data.messageId ?? id, at: timestamp ?? null, text: data.content }));
}

/** Adds messages newer than the last saved one. The first saved message and the newest ones always survive. */
export function mergeRequest(saved = [], incoming = [], elsewhere = new Set()) {
    const seen = new Set(saved.map(item => item.id ?? item.text));
    const last = incoming.findLastIndex(item => seen.has(item?.id ?? item?.text));
    const added = incoming.slice(last + 1).filter(item => item?.text?.trim() && !elsewhere.has(item.id)).map(item => {
        const text = redact(item.text.trim());
        return { ...item, text: text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}\n[The rest of this message was too long to save. Ask the user for it.]` : text };
    });
    if (!added.length) return saved;
    const all = [...saved, ...added];
    // In a long chat the oldest messages are least likely to be about a goal that starts now.
    while (all.length > 2 && all.reduce((sum, item) => sum + item.text.length, 0) > MAX_TOTAL) all.splice(saved.length ? 1 : 0, 1);
    return all;
}

export function renderRequest(messages = []) {
    if (!messages.length) return [];
    return ["", "## What the user asked, in their words", "Oldest first. Later messages override earlier ones, and some may be about other work. Where they cover this ticket, they outrank the summary above.",
        ...messages.flatMap(item => ["", ...item.text.split("\n").map(line => `> ${line}`.trimEnd())])];
}