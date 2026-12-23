// A check that also passes without the change proves nothing. Run the new tests against the old source to find out.
import { existsSync, mkdirSync, mkdtempSync, rmSync, copyFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runCheck, showCommand } from "./checks.mjs";
import { runCommand } from "./command.mjs";
import { changedObjects } from "./evidence.mjs";

const TEST_FILE = /(^|\/)(tests?|specs?|__tests__|e2e)\/|[._-](test|spec)\.[^/]+$|(^|\/)test_[^/]+\.py$/i;
const RUNNERS = /^(jest|vitest|mocha|ava|pytest|rspec|phpunit)$/;
const LIBRARIES = ["node_modules", ".venv", "venv", "vendor"];
const MAX_FILES = 5000;
const MAX_MS = 60_000;

/** Only commands that are clearly local tests. Anything else might deploy or change something when run again. */
export function isLocalTest(argv) {
    const name = argv[0].split(/[\\/]/).at(-1).toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
    if (RUNNERS.test(name)) return true;
    if (["npm", "pnpm", "yarn", "bun"].includes(name)) return ["test", "t"].includes(argv[1]) || (argv[1] === "run" && argv[2] === "test");
    if (["cargo", "go", "dotnet"].includes(name)) return argv[1] === "test";
    if (/^(python[\d.]*|py)$/.test(name)) return argv[1] === "-m" && ["pytest", "unittest"].includes(argv[2]);
    return name === "node" && argv.slice(1).some(arg => arg === "--test" || TEST_FILE.test(arg.replaceAll("\\", "/")));
}

/** Returns true when the check passes without the change, false when it fails, null when Keel did not compare. */
export async function passesWithoutChange({ argv, checkout, slice, manifest, baseSha, durationMs }) {
    if (!isLocalTest(argv) || durationMs > MAX_MS || manifest.length > MAX_FILES) return null;
    const changed = await changedObjects({ cwd: checkout, slice, manifest, baseSha });
    if (!changed.some(([path]) => !TEST_FILE.test(path))) return null;
    const listed = await runCommand("git", ["ls-tree", "-r", "--name-only", baseSha], { cwd: checkout });
    if (!listed.ok || listed.stdoutTruncated || listed.stdout.split("\n").length > MAX_FILES) return null;
    const root = mkdtempSync(join(tmpdir(), "keel-old-"));
    const old = join(root, "code");
    const links = [];
    try {
        mkdirSync(old);
        const archive = join(root, "base.tar");
        if (!(await runCommand("git", ["archive", "--format=tar", "-o", archive, baseSha], { cwd: checkout })).ok) return null;
        if (!(await runCommand("tar", ["-xf", "base.tar", "-C", "code"], { cwd: root })).ok) return null;
        for (const [path, oid] of changed.filter(([path]) => TEST_FILE.test(path))) {
            const target = join(old, path);
            if (oid === null) rmSync(target, { force: true });
            else {
                mkdirSync(dirname(target), { recursive: true });
                copyFileSync(join(checkout, path), target);
            }
        }
        for (const name of LIBRARIES) {
            if (!existsSync(join(checkout, name)) || existsSync(join(old, name))) continue;
            symlinkSync(join(checkout, name), join(old, name), "junction");
            links.push(join(old, name));
        }
        const result = await runCheck(argv, { cwd: old, timeoutMs: durationMs * 2 + 10_000, echo: false });
        return result.timedOut ? null : result.exitCode === 0;
    } catch {
        return null;
    } finally {
        // Remove links first so clean-up can never reach the real libraries.
        for (const link of links) rmSync(link, { force: true });
        if (!links.some(existsSync)) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
}

export const weakNote = argv => `Note: \`${showCommand(argv)}\` also passes without your change, so it may not prove it. That is normal for a refactor. Otherwise add a test that fails without the change.`;