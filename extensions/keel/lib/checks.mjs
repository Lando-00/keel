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

const literal = arg => `'${arg.replaceAll("'", process.platform === "win32" ? "''" : "'\\''")}'`;

/** Shows a command so it can be pasted into this platform's shell unchanged. */
export const showCommand = argv => argv.map(arg => /^[\w+=:./\\-]+$/.test(arg) ? arg
    : /[$`"]/.test(arg) ? literal(arg) : `"${arg}"`).join(" ");

/** The commands a ticket must pass, one per entry. */
export function plannedChecks(slice) {
    return (slice.verificationCmds ?? []).flatMap(splitCommand);
}

const sameCommand = (a, b) => a.length === b.length && a.every((arg, i) => arg === b[i]);

export function isPlanned(slice, argv) {
    return plannedChecks(slice).some(check => sameCommand(check, argv));
}

/** Keeps recent runs, and always the newest run of each planned check. */
export function trimRuns(slice, runs, limit = 50) {
    const newest = new Set(plannedChecks(slice).map(argv => runs.findLast(run => sameCommand(run.argv, argv))));
    return runs.filter((run, i) => i >= runs.length - limit || newest.has(run));
}

/** Planned checks with no passing run recorded against this exact source. */
export function missingChecks(slice, runs = [], digest) {
    // Only the newest run on these files counts. An earlier pass cannot hide a later failure.
    const passed = argv => runs.findLast(item => sameCommand(item.argv, argv) && item.digest === digest)?.exitCode === 0;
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

const INSTALLERS = /^(pip[\d.]*|pipx|uv|poetry|conda|mamba|cargo|go|gem|bundle|composer|dotnet|choco|winget|scoop|brew|apt|apt-get|dnf|apk)$/;
const FETCH_VERBS = new Set(["install", "add", "get", "download", "sync", "update", "upgrade", "restore", "i"]);

// PowerShell treats anything after -File as script arguments, and everything else as code.
function runsScriptFile(args, positionalFile) {
    for (let i = 0; i < args.length; i++) {
        const flag = args[i].toLowerCase().replace(/^(--|\/)/, "-");
        if (/^-f(i(l(e)?)?)?$/.test(flag)) return i + 1 < args.length;
        if (/^-(nop|noprofile|nol|nologo|noni|noninteractive|sta|mta)$/.test(flag)) continue;
        if (/^-(ex|ep|exec|executionpolicy)$/.test(flag)) i++;
        else return positionalFile && /\.ps1$/i.test(flag);
    }
    return false;
}

/** What a package manager is asked to do, past any options that pick a package first. */
function managerVerb(argv) {
    for (let i = 1; i < argv.length; i++) {
        if (/^(--prefix|-C|--filter|-F|--workspace|-w|--cwd|--dir|workspace)$/.test(argv[i])) i++;
        else if (!argv[i].startsWith("-")) return argv[i];
    }
}

/** Host hooks see only the outer Keel command, so a check must not hide a common install or an inline shell. */
export function assertCheckOnly(argv) {
    const base = value => String(value).split(/[\\/]/).at(-1).toLowerCase().replace(/\.(exe|cmd|bat|ps1|sh)$/, "");
    const name = base(argv[0]);
    if (MANAGERS.test(name)) {
        const lifecycle = argv.some(arg => /^(preinstall|install|postinstall|prepare)$/.test(arg));
        if (/^(npm|pnpm|yarn|bun)$/.test(name) && SCRIPT_VERBS.has(managerVerb(argv)) && !lifecycle) return;
        throw new Error(`A check cannot install or fetch packages ('${showCommand(argv)}'). Run that separately, then check the result.`);
    }
    if (name === "node" && argv.some(arg => /(^|[\\/])(npm|pnpm|yarn|npx|corepack)(-cli)?\.(c?js|mjs)$/i.test(arg))) {
        throw new Error("Call the package manager directly so the check is readable.");
    }
    const words = argv.slice(1).filter(arg => !arg.startsWith("-"));
    const nested = ["tool", "pip", "workload", "self"].includes(words[0]) ? words[1] : words[0];
    const pythonModule = /^(python[\d.]*|py)$/.test(name) && argv[argv.indexOf("-m") + 1];
    if ((INSTALLERS.test(name) && FETCH_VERBS.has(nested)) || /^(pip|ensurepip)$/.test(pythonModule || "")) {
        throw new Error(`A check cannot install or fetch packages ('${showCommand(argv)}'). Run that separately, then check the result.`);
    }
    if (/^(cmd|bash|sh|zsh|dash|fish|wsl|sudo|env|start-process)$/.test(name) ||
        (/^(pwsh|powershell)$/.test(name) && !runsScriptFile(argv.slice(1), name === "pwsh"))) {
        throw new Error("A check must be a program or a script file, not an inline shell command.");
    }
}

function killTree(child) {
    if (process.platform === "win32") {
        const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
        spawn(taskkill, ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => child.kill());
    } else {
        try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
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
    // Its own process group lets a timeout stop everything the check started.
    options.detached = process.platform !== "win32";
    return new Promise((done, fail) => {
        const started = Date.now();
        let kept = Buffer.alloc(0);
        let timedOut = false;
        let grace;
        const child = spawn(program, args, options);
        const interrupted = signal => { killTree(child); process.exit(signal === "SIGINT" ? 130 : 143); };
        const settle = (finish, value) => {
            clearTimeout(timer);
            clearTimeout(grace);
            process.off("SIGINT", interrupted).off("SIGTERM", interrupted);
            for (const stream of [child.stdout, child.stderr]) stream?.destroy();
            child.unref();
            finish(value);
        };
        const report = code => settle(done, { exitCode: timedOut ? null : code, timedOut, durationMs: Date.now() - started, output: kept.toString("utf8") });
        const timer = setTimeout(() => {
            timedOut = true;
            if (child.pid) killTree(child);
            grace = setTimeout(report, 3000, null);
        }, timeoutMs);
        if (options.detached) process.on("SIGINT", interrupted).on("SIGTERM", interrupted);
        for (const stream of [child.stdout, child.stderr]) {
            stream.on("data", chunk => {
                if (echo) process.stderr.write(chunk);
                kept = Buffer.concat([kept, chunk]).subarray(-keepBytes);
            });
        }
        child.on("error", error => settle(fail, new Error(error.code === "ENOENT" ? `Cannot find '${argv[0]}'.` : error.message)));
        // A background process can hold the output open after the check itself has exited.
        child.on("exit", code => { if (!timedOut) grace = setTimeout(report, 2000, code); });
        child.on("close", report);
    });
}