import assert from "node:assert/strict";
import test from "node:test";
import { formatDoctorReport } from "../extensions/keel/lib/format.mjs";

test("doctor distinguishes unavailable discovery from known missing and disabled plugins", () => {
    const text = formatDoctorReport({
        copilotHome: "$COPILOT_HOME",
        ghAvailable: true,
        plugins: [
            { name: "pstack", installed: null, enabled: null },
            { name: "mattpocock-skills", installed: true, enabled: null },
            { name: "absent", installed: false, enabled: false },
            { name: "off", installed: true, enabled: false, version: "1" },
        ],
        warnings: ["Discovery unavailable"],
        pstackSheet: { exists: null, sessionHook: null, advice: "Check discovery." },
    });
    assert.match(text, /pstack +unknown/);
    assert.match(text, /mattpocock-skills +unknown/);
    assert.match(text, /absent +NOT INSTALLED/);
    assert.match(text, /off +disabled \(v1\)/);
    assert.match(text, /Discovery unavailable/);
    assert.match(text, /model sheet: unknown/);
});
