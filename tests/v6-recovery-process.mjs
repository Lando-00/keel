import assert from "node:assert/strict";
import { once } from "node:events";
import { context } from "./v5-fixtures.mjs";

const [role, root, checkout] = process.argv.slice(2);
const { git, repo, cli, run } = context(root, checkout);
const [request] = await once(process, "message");

if (role === "coordinator") {
    const { slug, claim } = request;
    const commands = [];
    function invoke(action, payload) {
        const argv = ["workitem", action, slug, "--cwd", repo, "--json", JSON.stringify(payload)];
        commands.push(argv);
        const result = run(repo, process.execPath, [cli, ...argv]);
        assert.equal(result.status, 0, result.stderr);
        return result.stdout;
    }
    const record = JSON.parse(invoke("claim", claim));
    assert.equal(record.acquired, true);
    const packet = invoke("packet", { packetTarget: "ticket", sliceId: claim.sliceId });
    process.send({ commands, launch: { slug, claim, deliveryKey: record.attempt.delivery.key, packet } });
    const [receipt] = await once(process, "message");
    process.send({ ready: receipt.sessionId });
    // The observer interrupts this process at the last barrier before registration.
    await once(process, "message");
    invoke("update_slice", { sliceId: claim.sliceId, attemptId: claim.attemptId,
        expectedRevision: record.revision, childSessionId: receipt.sessionId });
} else {
    assert.equal(role, "worker");
    const { slug, claim, deliveryKey, packet } = request;
    const worktreePath = process.cwd();
    const headSha = git(worktreePath, "rev-parse", "HEAD");
    assert.equal(headSha, claim.baseSha);
    const worker = {
        sessionId: `local-${process.pid}`, status: "running", slug, repoRoot: repo, worktreePath,
        branch: git(worktreePath, "branch", "--show-current"), headSha, baseSha: claim.baseSha,
        attemptId: claim.attemptId, sliceId: claim.sliceId, deliveryKey,
    };
    process.on("message", () => process.send(worker));
    process.on("disconnect", () => process.exit(0));
    process.send({ worker, packet });
}
