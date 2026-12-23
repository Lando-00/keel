import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, resolve } from "node:path";

const WINDOWS_RESERVED_NAMES = new Set([
    "CON",
    "PRN",
    "AUX",
    "NUL",
    "COM1",
    "COM2",
    "COM3",
    "COM4",
    "COM5",
    "COM6",
    "COM7",
    "COM8",
    "COM9",
    "LPT1",
    "LPT2",
    "LPT3",
    "LPT4",
    "LPT5",
    "LPT6",
    "LPT7",
    "LPT8",
    "LPT9",
]);

/**
 * Strips Windows extended-length path prefixes (`\\?\`) when handing paths to
 * external tools like Git for Windows that reject `\\?\C:\...` in `-C`, unless
 * the path exceeds Win32 MAX_PATH (248 chars for directories).
 */
export function toToolPath(rawPath) {
    const value = String(rawPath || "");
    if (value.startsWith("\\\\?\\UNC\\")) {
        const unc = "\\\\" + value.slice("\\\\?\\UNC\\".length);
        return unc.length < 248 ? normalize(unc) : value;
    }
    if (value.startsWith("\\\\?\\")) {
        const plain = value.slice("\\\\?\\".length);
        return plain.length < 248 ? normalize(plain) : value;
    }
    return normalize(value);
}

/** Canonicalizes separators, casing, and real filesystem ancestors for path comparisons. */
export function canonicalComparePath(rawPath) {
    const raw = String(rawPath || "");
    if (!raw) return "";
    const cleaned = toToolPath(raw);
    let resolved = cleaned;
    if (isAbsolute(cleaned) || existsSync(cleaned)) {
        let cur = resolve(cleaned);
        const tail = [];
        while (!existsSync(cur)) {
            const parent = dirname(cur);
            if (parent === cur) break;
            tail.push(basename(cur));
            cur = parent;
        }
        if (existsSync(cur)) {
            try {
                cur = toToolPath(realpathSync.native(cur));
            } catch {}
        }
        if (tail.length > 0) {
            tail.reverse();
            resolved = join(cur, ...tail);
        } else {
            resolved = cur;
        }
    }
    const normalized = resolved.replace(/\//g, "\\").replace(/\\+$/, "");
    return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function isValidGitOid(value) {
    return typeof value === "string" && /^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(value.trim());
}

export function isValidSlug(value) {
    if (typeof value !== "string") return false;
    const trimmed = value.trim();
    if (!trimmed || trimmed !== value) return false;
    if (!/^[a-z0-9][a-z0-9._-]{0,62}$/i.test(trimmed)) return false;
    if (trimmed.endsWith(".") || trimmed.includes("..")) return false;
    const stem = trimmed.split(".")[0].toUpperCase();
    if (WINDOWS_RESERVED_NAMES.has(stem)) return false;
    return true;
}

export function assertValidSlug(value, label = "slug") {
    if (!isValidSlug(value)) {
        throw new Error(
            `Invalid ${label} '${value}'. Expected 1-63 ASCII letters, digits, '.', '_', or '-', starting with a letter/digit and avoiding Windows reserved names.`,
        );
    }
    return value;
}

export function isValidGitRef(value) {
    if (typeof value !== "string" || !value.trim() || value !== value.trim()) return false;
    if (value.startsWith("-")) return false;
    if (/[\0-\x20~^:?*\[\\]/.test(value)) return false;
    if (value.includes("..") || value.includes("@{") || value.includes("//")) return false;
    if (value.startsWith("/") || value.endsWith("/") || value.endsWith(".") || value.endsWith(".lock")) {
        return false;
    }
    return true;
}

export function assertValidGitRef(value, label = "git ref") {
    if (!isValidGitRef(value)) {
        throw new Error(`Invalid ${label} '${value}'.`);
    }
    return value;
}

/**
 * Shell-free subprocess runner with timeout and independent stdout/stderr caps.
 */
export function runCommand(
    binary,
    args,
    {
        cwd = process.cwd(),
        timeoutMs = 15_000,
        maxStdoutBytes = 8 * 1024 * 1024,
        maxStderrBytes = 512 * 1024,
        input = null,
    } = {},
) {
    const safeCwd = cwd ? toToolPath(cwd) : process.cwd();
    return new Promise((resolvePromise) => {
        let settled = false;
        let timedOut = false;
        let stdoutTruncated = false;
        let stderrTruncated = false;
        let stdoutBytes = 0;
        let stderrBytes = 0;
        const stdoutChunks = [];
        const stderrChunks = [];

        let child;
        try {
            child = spawn(binary, args, {
                cwd: safeCwd,
                shell: false,
                windowsHide: true,
                stdio: [input !== null ? "pipe" : "ignore", "pipe", "pipe"],
            });
        } catch (err) {
            resolvePromise({
                ok: false,
                code: null,
                timedOut: false,
                stdout: "",
                stderr: "",
                error: err.message,
            });
            return;
        }

        const finish = (result) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolvePromise(result);
        };

        const timer = setTimeout(() => {
            timedOut = true;
            try {
                child.kill("SIGKILL");
            } catch {
                // Ignore race when process already exited.
            }
        }, timeoutMs);

        child.stdout.on("data", (chunk) => {
            if (stdoutBytes < maxStdoutBytes) {
                const slice =
                    stdoutBytes + chunk.length <= maxStdoutBytes
                        ? chunk
                        : chunk.subarray(0, maxStdoutBytes - stdoutBytes);
                stdoutChunks.push(slice);
            } else {
                stdoutTruncated = true;
            }
            stdoutBytes += chunk.length;
            if (stdoutBytes > maxStdoutBytes) stdoutTruncated = true;
        });

        child.stderr.on("data", (chunk) => {
            if (stderrBytes < maxStderrBytes) {
                const slice =
                    stderrBytes + chunk.length <= maxStderrBytes
                        ? chunk
                        : chunk.subarray(0, maxStderrBytes - stderrBytes);
                stderrChunks.push(slice);
            } else {
                stderrTruncated = true;
            }
            stderrBytes += chunk.length;
            if (stderrBytes > maxStderrBytes) stderrTruncated = true;
        });

        child.on("error", (err) => {
            finish({
                ok: false,
                code: null,
                timedOut,
                stdout: Buffer.concat(stdoutChunks).toString("utf8"),
                stderr: Buffer.concat(stderrChunks).toString("utf8"),
                stdoutTruncated,
                stderrTruncated,
                error: err.message,
            });
        });

        child.on("close", (code) => {
            const stdout = Buffer.concat(stdoutChunks).toString("utf8");
            const stderr = Buffer.concat(stderrChunks).toString("utf8");
            finish({
                ok: !timedOut && code === 0,
                code,
                timedOut,
                stdout,
                stderr,
                stdoutTruncated,
                stderrTruncated,
                error: timedOut ? `Command '${binary}' timed out after ${timeoutMs}ms` : undefined,
            });
        });

        if (input !== null) {
            child.stdin.end(input);
        }
    });
}

const fixed = new Map();

/** Runs a Git read whose answer can never change, because every revision in it is a full commit ID. Asked once. */
export function gitFixed(cwd, args) {
    const revisions = args.flatMap(arg => arg.split("^{")[0].split(/\.{2,3}/)).filter(arg => /^[0-9a-f]{40,64}$/i.test(arg));
    if (!revisions.length) throw new Error("Only reads of full commit IDs can be reused.");
    const key = JSON.stringify([toToolPath(cwd), args]);
    if (!fixed.has(key)) {
        if (fixed.size >= 32) fixed.delete(fixed.keys().next().value);
        const answer = runCommand("git", ["--no-optional-locks", ...args], { cwd });
        fixed.set(key, answer);
        // A "no" can change: fetching older history can reveal that one commit does descend from another.
        answer.then(({ ok, stdoutTruncated }) => { if (!ok || stdoutTruncated) fixed.delete(key); });
    }
    return fixed.get(key);
}