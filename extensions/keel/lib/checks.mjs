import { existsSync } from "node:fs";
import { delimiter, extname, isAbsolute, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { toToolPath } from "./command.mjs";

const OPERATORS = new Set(["|", "||", "&", ";", ">", ">>", "<", "2>", "2>&1"]);

/** Splits one command into arguments. Quotes group words. Returns one entry per `&&` step. */
export function splitCommand(text) {
    const steps = [[]];
    let word = null;
    let quote = null;
    const push = quoted => {
        if (word === null) return;
        if (!quoted && word === "&&") steps.push([]);
        else if (!quoted && OPERATORS.has(word)) {
            throw new Error(`Check '${text}' uses '${word}'. List each command separately in verificationCmds or put the pipeline in a script.`);
        } else steps.at(-1).push(word);
        word = null;
    };
    let wasQuoted = false;
    for (const char of String(text)) {
        if (quote) {
            if (char === quote) quote = null;
            else word += char;
        } else if (char === '"' || char === "'") {
            quote = char;
            wasQuoted = true;
            word ??= "";
        } else if (/\s/.test(char)) {
            push(wasQuoted);
            wasQuoted = false;
        } else word = (word ?? "") + char;
    }
    if (quote) throw new Error(`Check '${text}' has an unclosed quote.`);
    push(wasQuoted);
    if (steps.some(step => !step.length)) throw new Error(`Check '${text}' has an empty step.`);
    return steps;
}

export const showCommand = argv => argv.map(arg => /^[^\s"']+$/.test(arg) ? arg : `"${arg}"`).join(" ");

/** The commands a ticket must pass, one per entry. */
export function plannedChecks(slice) {
    return (slice.verificationCmds ?? []).flatMap(splitCommand);
}

const sameCommand = (a, b) => a.length === b.length && a.every((arg, i) => arg === b[i]);

export function isPlanned(slice, argv) {
    return plannedChecks(slice).some(check => sameCommand(check, argv));
}

/** Planned checks with no passing run recorded against this exact source. */
export function missingChecks(slice, runs = [], digest) {
    // Only the newest run of a command counts. An earlier pass cannot hide a later failure.
    const passed = argv => {
        const run = runs.findLast(item => sameCommand(item.argv, argv));
        return run?.exitCode === 0 && run.digest === digest;
    };
    return plannedChecks(slice).filter(argv => !passed(argv));
}

function findProgram(name, cwd) {
    if (process.platform !== "win32") return name;
    const extensions = extname(name) ? [""] : (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";");
    const folders = isAbsolute(name) || /[\\/]/.test(name) ? [null] : (process.env.PATH || "").split(delimiter).filter(Boolean);
    for (const folder of folders) {
        for (const extension of extensions) {
            const path = folder === null ? resolve(cwd, name + extension) : join(folder, name + extension);
            if (existsSync(path)) return path;
        }
    }
    return name;
}

const MANAGERS = /^(npm|pnpm|yarn|bun|npx|pnpx|bunx|corepack)$/;
const SCRIPT_VERBS = new Set(["run", "run-script", "test", "t", "build", "lint", "typecheck", "check"]);

/** Host hooks see only the outer Keel command, so a check must not hide an install or a shell. */
export function assertCheckOnly(argv) {
    const base = value => String(value).split(/[\\/]/).at(-1).toLowerCase().replace(/\.(exe|cmd|bat|ps1|sh)$/, "");
    const name = base(argv[0]);
    const rest = argv.slice(1).join(" ");
    if (MANAGERS.test(name)) {
        const lifecycle = argv.some(arg => /^(preinstall|install|postinstall|prepare)$/.test(arg));
        if (/^(npm|pnpm|yarn|bun)$/.test(name) && SCRIPT_VERBS.has(argv[1]) && !lifecycle) return;
        throw new Error(`A check cannot install or fetch packages ('${showCommand(argv)}'). Run that separately, then check the result.`);
    }
    if (name === "node" && /(^|[\\/])(npm|pnpm|yarn|npx)(-cli)?\.(c?js|mjs)$/.test(argv[1] ?? "")) {
        throw new Error("Call the package manager directly so the check is readable.");
    }
    if (/^(cmd|bash|sh|zsh|sudo|start-process)$/.test(name) || (/^(pwsh|powershell)$/.test(name) &&
        !/(^|\s)-f(ile)?\s/i.test(` ${rest}`))) {
        throw new Error("A check must be a program or a script file, not an inline shell command.");
    }
}

/** Runs one check, shows its output live and keeps the end of it. */
export function runCheck(argv, { cwd, timeoutMs = 30 * 60_000, keepBytes = 64 * 1024, echo = true } = {}) {
    assertCheckOnly(argv);
    let program = findProgram(argv[0], cwd);
    let args = argv.slice(1);
    const options = { cwd: toToolPath(cwd), shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] };
    if (process.platform === "win32" && /\.(cmd|bat)$/i.test(program)) {
        // Windows runs script shims through cmd.exe, which would interpret special characters.
        const unsafe = args.find(arg => !/^[\w@+=:,./\\*-]+$/.test(arg));
        if (unsafe !== undefined) throw new Error(`Cannot pass '${unsafe}' safely to ${argv[0]}. Put the command in a script.`);
        args = ["/d", "/s", "/c", `""${program}" ${args.join(" ")}"`];
        program = process.env.ComSpec || "cmd.exe";
        options.windowsVerbatimArguments = true;
    }
    return new Promise((done, fail) => {
        const started = Date.now();
        let kept = Buffer.alloc(0);
        let timedOut = false;
        const child = spawn(program, args, options);
        const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
        for (const stream of [child.stdout, child.stderr]) {
            stream.on("data", chunk => {
                if (echo) process.stderr.write(chunk);
                kept = Buffer.concat([kept, chunk]).subarray(-keepBytes);
            });
        }
        child.on("error", error => {
            clearTimeout(timer);
            fail(new Error(error.code === "ENOENT" ? `Cannot find '${argv[0]}'.` : error.message));
        });
        child.on("close", code => {
            clearTimeout(timer);
            done({ exitCode: timedOut ? null : code, timedOut, durationMs: Date.now() - started, output: kept.toString("utf8") });
        });
    });
}
