// A check that also passes without the change proves nothing. Run the new tests against the old source to find out.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { runCheck, showCommand } from "./checks.mjs";
import { runCommand } from "./command.mjs";
import { changedObjects } from "./evidence.mjs";

const TEST_FILE = /(^|\/)(tests?|specs?|__tests__|e2e)\/|[._-](test|spec)\.[^/]+$|(^|\/)test_[^/]+\.py$/i;
const RUNNERS = /^(jest|vitest|mocha|ava|pytest|rspec|phpunit)$/;
const MAX_FILES = 5000;
const MAX_MS = 60_000;

/** Only commands that are clearly local tests. Anything else might deploy or change something when run again. */
export function isLocalTest(argv) {
    const name = argv[0].split(/[\\/]/).at(-1).toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
    if (RUNNERS.test(name)) return true;
    if (["npm", "pnpm", "yarn", "bun"].includes(name)) return ["test", "t"].includes(argv[1]) || (argv[1] === "run" && argv[2] === "test");
    if (["cargo", "go", "dotnet"].includes(name)) return argv[1] === "test";
    if (/^(python[\d.]*|py)$/.test(name)) return argv[1] === "-m" && ["pytest", "unittest"].includes(argv[2]);
    if (name !== "node") return false;
    // Look only at what Node runs. A later argument may just be data for some other script.
    const script = argv.findIndex((arg, i) => i > 0 && !arg.startsWith("-"));
    return argv.slice(1, script < 0 ? undefined : script).includes("--test") || (script === 1 && TEST_FILE.test(argv[1].replaceAll("\\", "/")));
}

/** Links each installed package into the old copy. The folder itself is new, so a cache written there stays out of the real one. */
function linkPackages(checkout, old) {
    const from = join(checkout, "node_modules");
    const links = [];
    if (!existsSync(from) || existsSync(join(old, "node_modules"))) return links;
    const link = (source, target) => {
        const real = realpathSync.native(source);
        const inside = relative(realpathSync.native(checkout), real);
        // A workspace package lives in the project, so use its old version too.
        const own = inside && !inside.startsWith("..") && !isAbsolute(inside) && !/(^|[\\/])node_modules([\\/]|$)/.test(inside);
        const goal = own ? join(old, inside) : real;
        if (!existsSync(goal)) return;
        symlinkSync(goal, target, "junction");
        links.push(target);
    };
    const folder = (source, target, nested) => {
        mkdirSync(target);
        const entries = readdirSync(source, { withFileTypes: true }).filter(entry => !entry.isFile() && (!entry.name.startsWith(".") || entry.name === ".bin"));
        if (entries.length > MAX_FILES) throw new Error("Too many packages to compare quickly.");
        for (const { name } of entries) {
            if (!nested && name.startsWith("@")) folder(join(source, name), join(target, name), true);
            else link(join(source, name), join(target, name));
        }
    };
    try {
        folder(from, join(old, "node_modules"), false);
    } catch (error) {
        error.links = links;
        throw error;
    }
    return links;
}

/** Returns true when the check passes without the change, false when it fails, null when Keel did not compare. */
export async function passesWithoutChange({ argv, checkout, slice, manifest, baseSha, durationMs }) {
    if (!isLocalTest(argv) || durationMs > MAX_MS || manifest.length > MAX_FILES) return null;
    let root = null;
    let links = [];
    // This is only advice, so nothing that goes wrong here may affect the real check.
    try {
        const changed = await changedObjects({ cwd: checkout, slice, manifest, baseSha });
        if (!changed.some(([path]) => !TEST_FILE.test(path))) return null;
        const listed = await runCommand("git", ["ls-tree", "-r", "--name-only", baseSha], { cwd: checkout });
        if (!listed.ok || listed.stdoutTruncated || listed.stdout.split("\n").length > MAX_FILES) return null;
        root = mkdtempSync(join(tmpdir(), "keel-old-"));
        const old = join(root, "code");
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
        links = linkPackages(checkout, old);
        const result = await runCheck(argv, { cwd: old, timeoutMs: durationMs * 2 + 10_000, echo: false });
        return result.timedOut ? null : result.exitCode === 0;
    } catch (error) {
        links = error.links ?? links;
        return null;
    } finally {
        try {
            // Remove links first so clean-up can never reach the real packages.
            for (const link of links) rmSync(link, { force: true });
            if (root && !links.some(link => existsSync(link))) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
        } catch {}
    }
}
export const weakNote = argv => `Note: \`${showCommand(argv)}\` also passes without your change, so it may not prove it. That is normal for a refactor. Otherwise add a test that fails without the change.`;